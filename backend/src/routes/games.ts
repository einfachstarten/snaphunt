import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { generateCode } from '../utils/codes.js';
import { badRequest, notFound, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getUserFromRequest } from '../middleware/requireUser.js';
import type { CreateGameBody, UpdateGameAreaBody, DbGame, DbPlayer } from '../types/index.js';
import crypto from 'node:crypto';
import { config } from '../config.js';

export async function gameRoutes(app: FastifyInstance) {
  // Create game — master picks name + role
  app.post<{ Body: CreateGameBody & { display_name: string; role: 'hunter' | 'hunted' } }>('/', async (request, reply) => {
    const body = request.body;
    if (!body.display_name || body.display_name.length < 2) throw badRequest('Display name required');

    // Generate fun game name if none provided
    if (!body.name || body.name.trim().length === 0) {
      const adjectives = [
        'Wilde', 'Geheime', 'Epische', 'Legendäre', 'Verrückte', 'Rasante', 'Brutale',
        'Stille', 'Unsichtbare', 'Taktische', 'Nächtliche', 'Schnelle', 'Eiskalte',
        'Heiße', 'Letzte', 'Große', 'Ultimative', 'Verbotene', 'Gefährliche', 'Listige',
      ];
      const nouns = [
        'Jagd', 'Hatz', 'Mission', 'Operation', 'Razzia', 'Flucht', 'Verfolgung',
        'Pirsch', 'Safari', 'Offensive', 'Aktion', 'Runde', 'Schlacht', 'Partie',
        'Treibjagd', 'Schnitzeljagd', 'Fuchsjagd', 'Tour', 'Eskapade', 'Expedition',
      ];
      const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
      const noun = nouns[Math.floor(Math.random() * nouns.length)];
      body.name = `${adj} ${noun}`;
    }
    if (!body.role || !['hunter', 'hunted'].includes(body.role)) throw badRequest('Role must be hunter or hunted');

    // Generate unique join code
    let joinCode = '';
    for (let i = 0; i < 10; i++) {
      joinCode = generateCode(6);
      const existing = await queryOne('SELECT id FROM games WHERE join_code = $1', [joinCode]);
      if (!existing) break;
    }

    // Derive photo_interval_s and ping_count from duration
    const durationS = body.round_duration_s ?? 1800;
    const durationMin = durationS / 60;
    // Photo interval: 120s at 5min → 180s at 45min (linear)
    const photoInterval = Math.round(120 + Math.max(0, (durationMin - 5) / 40) * 60);
    // Ping count: 2 at 5min → 5 at 45min (linear, rounded)
    const pingCount = Math.round(2 + Math.max(0, (durationMin - 5) / 40) * 3);

    const games = await query<DbGame>(
      `INSERT INTO games (name, join_code, round_duration_s, photo_interval_s, photo_window_s,
                          max_hunters, max_hunted, zone_damage_per_s, ping_count, zone_shrink_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        body.name, joinCode,
        durationS,
        body.photo_interval_s ?? photoInterval,
        body.photo_window_s ?? 30,
        body.max_hunters ?? 4,
        body.max_hunted ?? 2,
        body.zone_damage_per_s ?? 1.0,
        body.ping_count ?? pingCount,
        body.zone_shrink_enabled ?? false,
      ],
    );
    const game = games[0];

    // Create master player with chosen role — all players get pings
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const pings = game.ping_count;
    // Link the player to a logged-in account if there is one (NULL for guests).
    const accountUser = await getUserFromRequest(request);
    const players = await query<DbPlayer>(
      `INSERT INTO players (game_id, display_name, role, is_master, session_token, pings_remaining, user_id)
       VALUES ($1, $2, $3, true, $4, $5, $6)
       RETURNING *`,
      [game.id, body.display_name, body.role, sessionToken, pings, accountUser?.id ?? null],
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
          zone_shrink_enabled: game.zone_shrink_enabled,
        },
      },
      player: { id: master.id, role: master.role, is_master: true },
    };
  });

  // Get game by ID (authenticated)
  app.get<{ Params: { id: string } }>('/:id', {
    preHandler: requireAuth,
  }, async (request) => {
    const game = await queryOne<DbGame & { play_area_geojson: any; current_zone_geojson: any }>(
      `SELECT *,
              ST_AsGeoJSON(play_area)::json as play_area_geojson,
              ST_AsGeoJSON(current_zone)::json as current_zone_geojson
       FROM games WHERE id = $1`,
      [request.params.id],
    );
    if (!game) throw notFound('Game');
    if (game.id !== request.session.game_id) throw forbidden('Not in this game');

    const players = await query(
      `SELECT id, display_name, role, is_master, hp, is_captured, is_ready, status, is_online
       FROM players WHERE game_id = $1 AND status != 'left'
       ORDER BY is_master DESC, role, display_name`,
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
        zone_shrink_enabled: game.zone_shrink_enabled,
      },
      play_area: game.play_area_geojson ?? null,
      current_zone: game.current_zone_geojson ?? null,
      area_radius_m: game.area_radius_m ?? null,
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
      "SELECT role, count(*) as cnt FROM players WHERE game_id = $1 AND status != 'left' GROUP BY role",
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
        ping_count = COALESCE($8, ping_count),
        zone_shrink_enabled = COALESCE($9, zone_shrink_enabled)
      WHERE id = $10
      RETURNING *`,
      [
        b.name ?? null, b.round_duration_s ?? null, b.photo_interval_s ?? null,
        b.photo_window_s ?? null, b.max_hunters ?? null, b.max_hunted ?? null,
        b.zone_damage_per_s ?? null, b.ping_count ?? null,
        b.zone_shrink_enabled ?? null, game.id,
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

      // Set polygon + compute effective radius (distance from centroid to first vertex in meters)
      await query(
        `UPDATE games SET
          play_area_type = 'polygon',
          area_center = ST_Centroid(ST_SetSRID(ST_GeomFromText($1), 4326)),
          area_radius_m = ROUND(
            ST_Distance(
              ST_Centroid(ST_SetSRID(ST_GeomFromText($1), 4326))::geography,
              ST_PointN(ST_ExteriorRing(ST_SetSRID(ST_GeomFromText($1), 4326)), 1)::geography
            ) * 0.8
          ),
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
      "SELECT role, count(*) as cnt FROM players WHERE game_id = $1 AND status != 'left' GROUP BY role",
      [game.id],
    );
    const counts: Record<string, number> = {};
    for (const p of playerCounts) counts[p.role] = parseInt(p.cnt, 10);
    if (!counts['hunter'] || !counts['hunted']) {
      throw badRequest('Need at least 1 hunter and 1 hunted');
    }

    // Generate TWO shared start positions (one per role)
    // Constraints:
    //   - Each start ≤ 150m from the average player position (anchor)
    //   - Hunter start ≥ 300m from hunted start
    //   - OSRM snap max 100m drift
    //   - Both inside play area
    const gameId = game.id;
    const allPlayers = await query<DbPlayer & { lat: number | null; lng: number | null }>(
      `SELECT id, role,
              ST_Y(current_position) as lat, ST_X(current_position) as lng
       FROM players WHERE game_id = $1 AND status != 'left'`,
      [game.id],
    );

    const MAX_SNAP_M = 100;
    const MAX_DIST_FROM_ANCHOR_M = 150;
    const MIN_TEAM_DISTANCE_M = 300;

    function haversineDist(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
      const R = 6371000;
      const dLat = (b.lat - a.lat) * Math.PI / 180;
      const dLng = (b.lng - a.lng) * Math.PI / 180;
      const sinLat = Math.sin(dLat / 2);
      const sinLng = Math.sin(dLng / 2);
      const h = sinLat * sinLat + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sinLng * sinLng;
      return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    function projectPoint(lat: number, lng: number, distM: number, bearingDeg: number): { lat: number; lng: number } {
      const R = 6371000;
      const d = distM / R;
      const brng = bearingDeg * Math.PI / 180;
      const lat1 = lat * Math.PI / 180;
      const lng1 = lng * Math.PI / 180;
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
      const lng2 = lng1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
      return { lat: lat2 * 180 / Math.PI, lng: lng2 * 180 / Math.PI };
    }

    async function snapToRoad(lng: number, lat: number): Promise<{ lng: number; lat: number } | null> {
      try {
        const res = await fetch(
          `https://router.project-osrm.org/nearest/v1/foot/${lng},${lat}?number=1`,
          { signal: AbortSignal.timeout(5000) },
        );
        if (!res.ok) return null;
        const data = await res.json() as any;
        if (data.code === 'Ok' && data.waypoints?.[0]) {
          const [sLng, sLat] = data.waypoints[0].location;
          const snapped = { lng: sLng, lat: sLat };
          if (haversineDist({ lat, lng }, snapped) > MAX_SNAP_M) return null;
          return snapped;
        }
      } catch { /* timeout */ }
      return null;
    }

    // Anchor = average of all player positions (where they actually are right now)
    // Fallback to area center if no GPS yet
    const playersWithPos = allPlayers.filter(p => p.lat != null && p.lng != null);
    let anchor: { lat: number; lng: number };

    if (playersWithPos.length > 0) {
      anchor = {
        lat: playersWithPos.reduce((s, p) => s + p.lat!, 0) / playersWithPos.length,
        lng: playersWithPos.reduce((s, p) => s + p.lng!, 0) / playersWithPos.length,
      };
    } else {
      const center = await queryOne<{ lat: number; lng: number }>(
        `SELECT COALESCE(ST_Y(area_center), ST_Y(ST_Centroid(play_area))) as lat,
                COALESCE(ST_X(area_center), ST_X(ST_Centroid(play_area))) as lng
         FROM games WHERE id = $1`,
        [game.id],
      );
      if (!center) throw badRequest('Could not determine area center');
      anchor = center;
    }

    // Strategy: place hunter + hunted on opposite sides of the anchor.
    // Distance from anchor = half of MIN_TEAM_DISTANCE_M (150m each → 300m apart).
    // Try 10 random bearings; pick first pair where both are ≤ 150m from anchor
    // and ≥ 300m from each other (after snap).
    const PLACE_DIST = MIN_TEAM_DISTANCE_M / 2; // 150m from anchor each
    let hunterStart: { lat: number; lng: number } | null = null;
    let huntedStart: { lat: number; lng: number } | null = null;

    for (let attempt = 0; attempt < 10; attempt++) {
      const bearing = Math.random() * 360;
      const rawHunter = projectPoint(anchor.lat, anchor.lng, PLACE_DIST, bearing);
      const rawHunted = projectPoint(anchor.lat, anchor.lng, PLACE_DIST, (bearing + 180) % 360);

      const [snapH, snapHu] = await Promise.all([
        snapToRoad(rawHunter.lng, rawHunter.lat),
        snapToRoad(rawHunted.lng, rawHunted.lat),
      ]);

      // Use snapped position if available, otherwise raw
      const hCandidate = snapH ?? rawHunter;
      const huCandidate = snapHu ?? rawHunted;

      // Validate: both within 150m of anchor
      const hDist = haversineDist(anchor, hCandidate);
      const huDist = haversineDist(anchor, huCandidate);
      if (hDist > MAX_DIST_FROM_ANCHOR_M || huDist > MAX_DIST_FROM_ANCHOR_M) continue;

      // Validate: teams ≥ 300m apart
      if (haversineDist(hCandidate, huCandidate) >= MIN_TEAM_DISTANCE_M) {
        hunterStart = hCandidate;
        huntedStart = huCandidate;
        break;
      }
    }

    // Fallback: use raw projected points without snap (guaranteed geometry)
    if (!hunterStart || !huntedStart) {
      const bearing = Math.random() * 360;
      hunterStart = projectPoint(anchor.lat, anchor.lng, PLACE_DIST, bearing);
      huntedStart = projectPoint(anchor.lat, anchor.lng, PLACE_DIST, (bearing + 180) % 360);
    }

    // Assign shared start positions per role
    for (const p of allPlayers) {
      const pt = p.role === 'hunter' ? hunterStart : huntedStart;
      await query(
        `UPDATE players SET start_position = ST_SetSRID(ST_MakePoint($1, $2), 4326) WHERE id = $3`,
        [pt.lng, pt.lat, p.id],
      );
    }

    // Transition to starting phase
    await query("UPDATE games SET status = 'starting' WHERE id = $1", [game.id]);

    await query(
      `INSERT INTO game_events (game_id, event_type, payload)
       VALUES ($1, $2, $3)`,
      [game.id, 'game_starting', JSON.stringify({ player_count: allPlayers.length })],
    );

    // Notify all players that game is entering starting phase
    const { getIO } = await import('../plugins/socket.js');
    getIO().to(`game:${game.id}`).emit('game:starting', {
      player_count: allPlayers.length,
    });

    return { ok: true, status: 'starting' };
  });

  // Game results (finished games only) — public, no auth required
  app.get<{ Params: { id: string } }>('/:id/results', async (request) => {
    const game = await queryOne<DbGame>(
      'SELECT * FROM games WHERE id = $1',
      [request.params.id],
    );
    if (!game) throw notFound('Game');
    if (game.status !== 'finished') throw badRequest('Game not finished');

    // All players with stats (including left — for full history)
    const players = await query<{
      id: string; display_name: string; role: string;
      is_master: boolean; hp: number; is_captured: boolean; status: string;
    }>(
      `SELECT id, display_name, role, is_master, hp, is_captured, status
       FROM players WHERE game_id = $1
       ORDER BY role, display_name`,
      [game.id],
    );

    // Photo count per player
    const photoCounts = await query<{ player_id: string; cnt: string }>(
      `SELECT p.player_id, count(*) as cnt
       FROM photos p
       JOIN photo_rounds pr ON p.round_id = pr.id
       WHERE pr.game_id = $1
       GROUP BY p.player_id`,
      [game.id],
    );
    const photoCountMap: Record<string, number> = {};
    for (const pc of photoCounts) photoCountMap[pc.player_id] = parseInt(pc.cnt, 10);

    // Total photo rounds
    const roundInfo = await queryOne<{ total_rounds: string }>(
      'SELECT count(*) as total_rounds FROM photo_rounds WHERE game_id = $1',
      [game.id],
    );

    // All photos (for gallery)
    const allPhotos = await query<{
      id: string; file_path: string; thumb_path: string;
      round_number: number; player_name: string; player_id: string; created_at: string;
    }>(
      `SELECT p.id, p.file_path, p.thumb_path, p.created_at,
              pr.round_number,
              pl.display_name as player_name, pl.id as player_id
       FROM photos p
       JOIN photo_rounds pr ON p.round_id = pr.id
       JOIN players pl ON p.player_id = pl.id
       WHERE pr.game_id = $1
       ORDER BY pr.round_number ASC, p.created_at ASC`,
      [game.id],
    );

    // Distance traveled per player (from location_log, in meters)
    const distances = await query<{ player_id: string; distance_m: number }>(
      `SELECT player_id,
              ROUND(ST_Length(
                ST_MakeLine(position ORDER BY recorded_at)::geography
              ))::int as distance_m
       FROM location_log
       WHERE player_id = ANY($1::uuid[])
       GROUP BY player_id
       HAVING count(*) >= 2`,
      [players.map(p => p.id)],
    );
    const distanceMap: Record<string, number> = {};
    for (const d of distances) distanceMap[d.player_id] = d.distance_m;

    // Capture details (who caught whom)
    const captureDetails = await query<{
      hunter_id: string; hunted_id: string;
      hunter_name: string; hunted_name: string; confirmed_at: string;
    }>(
      `SELECT c.hunter_id, c.hunted_id,
              h.display_name as hunter_name, t.display_name as hunted_name,
              c.confirmed_at
       FROM captures c
       JOIN players h ON c.hunter_id = h.id
       JOIN players t ON c.hunted_id = t.id
       WHERE c.game_id = $1 AND c.confirmed_at IS NOT NULL
       ORDER BY c.confirmed_at`,
      [game.id],
    );

    // Player tracks (polylines from location_log)
    const tracks = await query<{ player_id: string; track: any }>(
      `SELECT player_id,
              ST_AsGeoJSON(ST_MakeLine(position ORDER BY recorded_at))::json as track
       FROM location_log
       WHERE player_id = ANY($1::uuid[])
       GROUP BY player_id
       HAVING count(*) >= 2`,
      [players.map(p => p.id)],
    );
    const trackMap: Record<string, any> = {};
    for (const t of tracks) trackMap[t.player_id] = t.track;

    // Play area as GeoJSON
    const playArea = await queryOne<{ area: any; center_lat: number; center_lng: number }>(
      `SELECT ST_AsGeoJSON(play_area)::json as area,
              ST_Y(area_center) as center_lat,
              ST_X(area_center) as center_lng
       FROM games WHERE id = $1`,
      [game.id],
    );

    // Game duration
    const durationS = game.started_at && game.ended_at
      ? Math.round((new Date(game.ended_at as any).getTime() - new Date(game.started_at as any).getTime()) / 1000)
      : null;

    return {
      game: {
        name: game.name,
        winner_role: game.winner_role,
        duration_s: durationS,
        area_radius_m: game.area_radius_m,
        total_rounds: parseInt(roundInfo?.total_rounds || '0', 10),
        started_at: game.started_at,
        ended_at: game.ended_at,
      },
      play_area: playArea?.area ?? null,
      area_center: playArea ? { lat: playArea.center_lat, lng: playArea.center_lng } : null,
      players: players.map(p => ({
        ...p,
        photo_count: photoCountMap[p.id] ?? 0,
        distance_m: distanceMap[p.id] ?? 0,
        track: trackMap[p.id] ?? null,
      })),
      captures: captureDetails,
      photos: allPhotos.map(p => ({
        ...p,
        thumb_url: `/uploads/${p.thumb_path}`,
        full_url: `/uploads/${p.file_path}`,
      })),
    };
  });
}
