import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { generateCode } from '../utils/codes.js';
import { badRequest, notFound, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import type { CreateGameBody, UpdateGameAreaBody, DbGame, DbPlayer } from '../types/index.js';
import crypto from 'node:crypto';
import { config } from '../config.js';

export async function gameRoutes(app: FastifyInstance) {
  // Create game — master picks name + role
  app.post<{ Body: CreateGameBody & { display_name: string; role: 'hunter' | 'hunted' } }>('/', async (request, reply) => {
    const body = request.body;
    if (!body.name || body.name.length < 2) throw badRequest('Name required (min 2 chars)');
    if (!body.display_name || body.display_name.length < 2) throw badRequest('Display name required');
    if (!body.role || !['hunter', 'hunted'].includes(body.role)) throw badRequest('Role must be hunter or hunted');

    // Generate unique join code
    let joinCode = '';
    for (let i = 0; i < 10; i++) {
      joinCode = generateCode(6);
      const existing = await queryOne('SELECT id FROM games WHERE join_code = $1', [joinCode]);
      if (!existing) break;
    }

    const games = await query<DbGame>(
      `INSERT INTO games (name, join_code, round_duration_s, photo_interval_s, photo_window_s,
                          max_hunters, max_hunted, zone_damage_per_s, ping_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        body.name, joinCode,
        body.round_duration_s ?? 1800,
        body.photo_interval_s ?? 120,
        body.photo_window_s ?? 30,
        body.max_hunters ?? 4,
        body.max_hunted ?? 2,
        body.zone_damage_per_s ?? 2.0,
        body.ping_count ?? 1,
      ],
    );
    const game = games[0];

    // Create master player with chosen role
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const pings = body.role === 'hunter' ? (body.ping_count ?? 1) : 0;
    const players = await query<DbPlayer>(
      `INSERT INTO players (game_id, display_name, role, is_master, session_token, pings_remaining)
       VALUES ($1, $2, $3, true, $4, $5)
       RETURNING *`,
      [game.id, body.display_name, body.role, sessionToken, pings],
    );
    const master = players[0];

    await query('UPDATE games SET created_by = $1 WHERE id = $2', [master.id, game.id]);

    await query(
      `INSERT INTO game_events (game_id, player_id, event_type, payload)
       VALUES ($1, $2, $3, $4)`,
      [game.id, master.id, 'game_created', JSON.stringify({ name: body.name })],
    );

    reply.setCookie(config.sessionCookieName, sessionToken, {
      httpOnly: true,
      secure: !config.isDev,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24,
    });

    return {
      game: {
        id: game.id,
        name: game.name,
        join_code: game.join_code,
        status: game.status,
        config: {
          round_duration_s: game.round_duration_s,
          photo_interval_s: game.photo_interval_s,
          photo_window_s: game.photo_window_s,
          max_hunters: game.max_hunters,
          max_hunted: game.max_hunted,
          zone_damage_per_s: game.zone_damage_per_s,
          ping_count: game.ping_count,
        },
      },
      player: { id: master.id, role: master.role, is_master: true },
    };
  });

  // Get game by ID (authenticated)
  app.get<{ Params: { id: string } }>('/:id', {
    preHandler: requireAuth,
  }, async (request) => {
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [request.params.id]);
    if (!game) throw notFound('Game');
    if (game.id !== request.session.game_id) throw forbidden('Not in this game');

    const players = await query(
      `SELECT id, display_name, role, is_master, hp, is_captured, is_ready
       FROM players WHERE game_id = $1 ORDER BY is_master DESC, role, display_name`,
      [game.id],
    );

    return {
      id: game.id,
      name: game.name,
      join_code: game.join_code,
      status: game.status,
      config: {
        round_duration_s: game.round_duration_s,
        photo_interval_s: game.photo_interval_s,
        photo_window_s: game.photo_window_s,
        max_hunters: game.max_hunters,
        max_hunted: game.max_hunted,
        zone_damage_per_s: game.zone_damage_per_s,
        ping_count: game.ping_count,
      },
      play_area: game.play_area ? { type: game.play_area_type, radius_m: game.area_radius_m } : null,
      players,
      started_at: game.started_at,
      created_at: game.created_at,
    };
  });

  // Public: get game info by join code
  app.get<{ Params: { code: string } }>('/join/:code', async (request) => {
    const game = await queryOne<DbGame>(
      'SELECT id, name, join_code, status, max_hunters, max_hunted FROM games WHERE join_code = $1',
      [request.params.code.toUpperCase()],
    );
    if (!game) throw notFound('Game');

    const playerCounts = await query<{ role: string; cnt: string }>(
      'SELECT role, count(*) as cnt FROM players WHERE game_id = $1 GROUP BY role',
      [game.id],
    );

    const counts: Record<string, number> = {};
    for (const p of playerCounts) counts[p.role] = parseInt(p.cnt, 10);

    return {
      id: game.id,
      name: game.name,
      status: game.status,
      slots: {
        hunters: { current: counts['hunter'] ?? 0, max: game.max_hunters },
        hunted: { current: counts['hunted'] ?? 0, max: game.max_hunted },
      },
    };
  });

  // Update game config (master only)
  app.patch<{ Params: { id: string }; Body: Partial<CreateGameBody> }>('/:id', {
    preHandler: requireAuth,
  }, async (request) => {
    if (!request.session.is_master) throw forbidden('Only master can update');
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [request.params.id]);
    if (!game) throw notFound('Game');
    if (game.status !== 'lobby') throw forbidden('Cannot update active game');

    const b = request.body;
    const updated = await query<DbGame>(
      `UPDATE games SET
        name = COALESCE($1, name),
        round_duration_s = COALESCE($2, round_duration_s),
        photo_interval_s = COALESCE($3, photo_interval_s),
        photo_window_s = COALESCE($4, photo_window_s),
        max_hunters = COALESCE($5, max_hunters),
        max_hunted = COALESCE($6, max_hunted),
        zone_damage_per_s = COALESCE($7, zone_damage_per_s),
        ping_count = COALESCE($8, ping_count)
      WHERE id = $9
      RETURNING *`,
      [
        b.name ?? null, b.round_duration_s ?? null, b.photo_interval_s ?? null,
        b.photo_window_s ?? null, b.max_hunters ?? null, b.max_hunted ?? null,
        b.zone_damage_per_s ?? null, b.ping_count ?? null, game.id,
      ],
    );

    return { game: updated[0] };
  });

  // Set play area (master only)
  app.patch<{ Params: { id: string }; Body: UpdateGameAreaBody }>('/:id/area', {
    preHandler: requireAuth,
  }, async (request) => {
    if (!request.session.is_master) throw forbidden('Only master can set area');
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [request.params.id]);
    if (!game) throw notFound('Game');
    if (game.status !== 'lobby') throw forbidden('Cannot update active game');

    const { type, center, radius_m, coordinates } = request.body;

    if (type === 'circle') {
      if (!center || !radius_m) throw badRequest('Circle needs center + radius');
      if (radius_m < 100 || radius_m > 50000) throw badRequest('Radius must be 100-50000m');

      await query(
        `UPDATE games SET
          play_area_type = 'circle',
          area_center = ST_SetSRID(ST_MakePoint($1, $2), 4326),
          area_radius_m = $3::integer,
          play_area = ST_Buffer(
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
            $3::double precision
          )::geometry
        WHERE id = $4`,
        [center.lng, center.lat, radius_m, game.id],
      );
    } else if (type === 'polygon') {
      if (!coordinates || coordinates.length < 3) throw badRequest('Polygon needs 3+ points');

      const ring = [...coordinates, coordinates[0]]
        .map(c => `${c.lng} ${c.lat}`).join(',');
      const wkt = `POLYGON((${ring}))`;

      await query(
        `UPDATE games SET
          play_area_type = 'polygon',
          area_center = NULL,
          area_radius_m = NULL,
          play_area = ST_SetSRID(ST_GeomFromText($1), 4326)
        WHERE id = $2`,
        [wkt, game.id],
      );
    } else {
      throw badRequest('Type must be circle or polygon');
    }

    return { ok: true };
  });

  // Start game (master only)
  app.post<{ Params: { id: string } }>('/:id/start', {
    preHandler: requireAuth,
  }, async (request) => {
    if (!request.session.is_master) throw forbidden('Only master can start');
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [request.params.id]);
    if (!game) throw notFound('Game');
    if (game.status !== 'lobby') throw forbidden('Game not in lobby');
    if (!game.play_area) throw badRequest('Play area not set');

    // Check minimum players — need at least 1 hunter and 1 hunted
    const playerCounts = await query<{ role: string; cnt: string }>(
      'SELECT role, count(*) as cnt FROM players WHERE game_id = $1 GROUP BY role',
      [game.id],
    );
    const counts: Record<string, number> = {};
    for (const p of playerCounts) counts[p.role] = parseInt(p.cnt, 10);
    if (!counts['hunter'] || !counts['hunted']) {
      throw badRequest('Need at least 1 hunter and 1 hunted');
    }

    // Generate start positions for ALL players (master included)
    const allPlayers = await query<DbPlayer>(
      'SELECT id FROM players WHERE game_id = $1',
      [game.id],
    );

    const totalPlayers = allPlayers.length;
    const points = await query<{ geom: string; idx: number }>(
      `SELECT (ST_Dump(ST_GeneratePoints(play_area, $1))).geom,
              generate_series(1, $1) as idx
       FROM games WHERE id = $2`,
      [totalPlayers, game.id],
    );

    for (let i = 0; i < allPlayers.length; i++) {
      await query(
        'UPDATE players SET start_position = $1 WHERE id = $2',
        [points[i].geom, allPlayers[i].id],
      );
    }

    // Transition to starting phase
    await query("UPDATE games SET status = 'starting' WHERE id = $1", [game.id]);

    await query(
      `INSERT INTO game_events (game_id, event_type, payload)
       VALUES ($1, $2, $3)`,
      [game.id, 'game_starting', JSON.stringify({ player_count: totalPlayers })],
    );

    return { ok: true, status: 'starting' };
  });
}
