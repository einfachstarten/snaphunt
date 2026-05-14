import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import { endGame } from '../services/gameTimer.js';
import { hashPin } from '../utils/pin.js';

const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || config.sessionSecret;
const ADMIN_COOKIE = 'snaphunt_admin';

async function getAdminPassword(): Promise<string> {
  const row = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = 'admin_password'");
  return row?.value || DEFAULT_ADMIN_PASSWORD;
}

function requireAdmin(request: any, reply: any, done: any) {
  const cookies = request.cookies || {};
  // Cookie value is checked against current password in the route handlers
  // For the preHandler hook, we just check the cookie exists and do an async check
  getAdminPassword().then(pw => {
    if (cookies[ADMIN_COOKIE] !== pw) {
      reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Admin access required' });
    } else {
      done();
    }
  }).catch(() => {
    reply.status(500).send({ error: 'INTERNAL' });
  });
}

export async function adminRoutes(app: FastifyInstance) {
  // Login
  app.post<{ Body: { password: string } }>('/login', async (request, reply) => {
    const currentPw = await getAdminPassword();
    if (request.body.password !== currentPw) {
      reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Wrong password' });
      return;
    }
    reply.setCookie(ADMIN_COOKIE, currentPw, {
      httpOnly: true,
      secure: !config.isDev,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return { ok: true };
  });

  // Change admin password
  app.post<{ Body: { current_password: string; new_password: string } }>(
    '/change-password',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { current_password, new_password } = request.body;
      const currentPw = await getAdminPassword();

      if (current_password !== currentPw) {
        return reply.status(401).send({ error: 'WRONG_PASSWORD', message: 'Aktuelles Passwort ist falsch' });
      }
      if (!new_password || new_password.length < 4) {
        return reply.status(400).send({ error: 'TOO_SHORT', message: 'Mindestens 4 Zeichen' });
      }

      await query(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ('admin_password', $1, now())
         ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`,
        [new_password],
      );

      // Update cookie to new password
      reply.setCookie(ADMIN_COOKIE, new_password, {
        httpOnly: true,
        secure: !config.isDev,
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
      });
      return { ok: true };
    },
  );

  // List active games (lobby, starting, active)
  app.get('/games', { preHandler: requireAdmin }, async () => {
    const games = await query<any>(
      `SELECT g.id, g.name, g.join_code, g.status, g.started_at, g.created_at,
              g.round_duration_s, g.area_radius_m,
              ST_Y(g.area_center) as center_lat, ST_X(g.area_center) as center_lng,
              ST_AsGeoJSON(g.play_area)::json as play_area,
              (SELECT count(*) FROM players p WHERE p.game_id = g.id AND p.status != 'left') as player_count,
              (SELECT count(*) FROM players p WHERE p.game_id = g.id AND p.is_online = true) as online_count
       FROM games g
       WHERE g.status IN ('lobby', 'starting', 'active')
       ORDER BY g.created_at DESC`,
    );
    return { games };
  });

  // List finished games with summary
  app.get<{ Querystring: { limit?: string; offset?: string } }>('/games/history', { preHandler: requireAdmin }, async (request) => {
    const limit = Math.min(parseInt(request.query.limit || '20', 10), 100);
    const offset = parseInt(request.query.offset || '0', 10);

    const games = await query<any>(
      `SELECT g.id, g.name, g.join_code, g.status, g.winner_role,
              g.started_at, g.ended_at, g.created_at,
              g.round_duration_s, g.area_radius_m,
              EXTRACT(EPOCH FROM (g.ended_at - g.started_at))::int as duration_s,
              (SELECT count(*) FROM players p WHERE p.game_id = g.id AND p.status != 'left') as player_count,
              (SELECT count(*) FROM captures c WHERE c.game_id = g.id AND c.confirmed_at IS NOT NULL) as capture_count,
              (SELECT count(*) FROM photos ph JOIN photo_rounds pr ON ph.round_id = pr.id WHERE pr.game_id = g.id) as photo_count
       FROM games g
       WHERE g.status = 'finished'
       ORDER BY g.ended_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );

    const total = await queryOne<{ cnt: string }>(
      "SELECT count(*) as cnt FROM games WHERE status = 'finished'",
    );

    return { games, total: parseInt(total?.cnt || '0', 10) };
  });

  // Full game state with ALL player positions (both roles) + config + stats
  app.get<{ Params: { id: string } }>('/games/:id', { preHandler: requireAdmin }, async (request) => {
    const game = await queryOne<any>(
      `SELECT g.*,
              ST_Y(g.area_center) as center_lat, ST_X(g.area_center) as center_lng,
              ST_AsGeoJSON(g.play_area)::json as play_area
       FROM games g WHERE g.id = $1`,
      [request.params.id],
    );
    if (!game) return { error: 'NOT_FOUND' };

    const players = await query<any>(
      `SELECT id, display_name, role, is_master, hp, is_captured, is_ready,
              status, is_online, pings_remaining,
              ST_Y(current_position) as lat, ST_X(current_position) as lng,
              ST_Y(start_position) as start_lat, ST_X(start_position) as start_lng,
              position_updated_at, last_seen_at
       FROM players WHERE game_id = $1 AND status != 'left'
       ORDER BY role, display_name`,
      [game.id],
    );

    // Location history: full tracks for finished games, last 10 min for active
    const isFinished = game.status === 'finished';
    const tracks = await query<any>(
      `SELECT player_id,
              json_agg(json_build_object(
                'lat', ST_Y(position),
                'lng', ST_X(position),
                'at', recorded_at
              ) ORDER BY recorded_at) as points
       FROM location_log
       WHERE player_id = ANY($1::uuid[])
         ${isFinished ? '' : "AND recorded_at > now() - interval '10 minutes'"}
       GROUP BY player_id`,
      [players.map((p: any) => p.id)],
    );
    const trackMap: Record<string, any[]> = {};
    for (const t of tracks) trackMap[t.player_id] = t.points;

    // Photo counts per player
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

    // Miss counts per player
    const missCounts = await query<{ player_id: string; cnt: string }>(
      `SELECT pm.player_id, count(*) as cnt
       FROM photo_misses pm
       JOIN photo_rounds pr ON pm.round_id = pr.id
       WHERE pr.game_id = $1
       GROUP BY pm.player_id`,
      [game.id],
    );
    const missCountMap: Record<string, number> = {};
    for (const mc of missCounts) missCountMap[mc.player_id] = parseInt(mc.cnt, 10);

    // Distance per player
    const distances = await query<{ player_id: string; distance_m: number }>(
      `SELECT player_id,
              ROUND(ST_Length(
                ST_MakeLine(position ORDER BY recorded_at)::geography
              ))::int as distance_m
       FROM location_log
       WHERE player_id = ANY($1::uuid[])
       GROUP BY player_id
       HAVING count(*) >= 2`,
      [players.map((p: any) => p.id)],
    );
    const distanceMap: Record<string, number> = {};
    for (const d of distances) distanceMap[d.player_id] = d.distance_m;

    // Current photo round info
    const currentRound = await queryOne<{ round_number: number; deadline: string }>(
      `SELECT round_number, deadline FROM photo_rounds
       WHERE game_id = $1
       ORDER BY round_number DESC LIMIT 1`,
      [game.id],
    );

    // Recent events (more of them)
    const events = await query<any>(
      `SELECT ge.event_type, ge.player_id, ge.payload, ge.created_at,
              p.display_name as player_name
       FROM game_events ge
       LEFT JOIN players p ON ge.player_id = p.id
       WHERE ge.game_id = $1
       ORDER BY ge.created_at DESC
       LIMIT 50`,
      [game.id],
    );

    // Captures
    const captures = await query<any>(
      `SELECT c.*, h.display_name as hunter_name, t.display_name as hunted_name
       FROM captures c
       JOIN players h ON c.hunter_id = h.id
       JOIN players t ON c.hunted_id = t.id
       WHERE c.game_id = $1
       ORDER BY c.created_at DESC`,
      [game.id],
    );

    // All photos (for finished game analysis / gallery)
    const photos = await query<any>(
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

    // Ping events (for replay)
    const pingEvents = await query<any>(
      `SELECT pe.created_at, pe.positions,
              p.display_name as hunter_name
       FROM ping_events pe
       JOIN players p ON pe.hunter_id = p.id
       WHERE pe.game_id = $1
       ORDER BY pe.created_at ASC`,
      [game.id],
    );

    // Game stats
    const totalPhotos = await queryOne<{ cnt: string }>(
      `SELECT count(*) as cnt FROM photos p
       JOIN photo_rounds pr ON p.round_id = pr.id
       WHERE pr.game_id = $1`,
      [game.id],
    );
    const totalRounds = await queryOne<{ cnt: string }>(
      'SELECT count(*) as cnt FROM photo_rounds WHERE game_id = $1',
      [game.id],
    );
    const totalCaptures = await queryOne<{ cnt: string }>(
      'SELECT count(*) as cnt FROM captures WHERE game_id = $1 AND confirmed_at IS NOT NULL',
      [game.id],
    );

    return {
      game: {
        id: game.id,
        name: game.name,
        join_code: game.join_code,
        status: game.status,
        started_at: game.started_at,
        ended_at: game.ended_at,
        winner_role: game.winner_role,
        round_duration_s: game.round_duration_s,
        area_radius_m: game.area_radius_m,
        photo_interval_s: game.photo_interval_s,
        photo_window_s: game.photo_window_s,
        zone_damage_per_s: game.zone_damage_per_s,
        ping_count: game.ping_count,
        max_hunters: game.max_hunters,
        max_hunted: game.max_hunted,
        center: game.center_lat ? { lat: game.center_lat, lng: game.center_lng } : null,
        play_area: game.play_area,
        current_round_number: currentRound?.round_number ?? null,
        round_deadline: currentRound?.deadline ?? null,
      },
      players: players.map((p: any) => ({
        ...p,
        track: trackMap[p.id] || [],
        photo_count: photoCountMap[p.id] ?? 0,
        miss_count: missCountMap[p.id] ?? 0,
        distance_m: distanceMap[p.id] ?? 0,
      })),
      events,
      captures,
      stats: {
        total_photos: parseInt(totalPhotos?.cnt || '0', 10),
        total_rounds: parseInt(totalRounds?.cnt || '0', 10),
        total_captures: parseInt(totalCaptures?.cnt || '0', 10),
      },
      photos: photos.map((p: any) => ({
        ...p,
        thumb_url: `/uploads/${p.thumb_path}`,
        full_url: `/uploads/${p.file_path}`,
      })),
      ping_events: pingEvents,
    };
  });

  // Photo rounds with upload status per player
  app.get<{ Params: { id: string } }>('/games/:id/photo-rounds', { preHandler: requireAdmin }, async (request) => {
    const rounds = await query<any>(
      `SELECT pr.id, pr.round_number, pr.opens_at, pr.deadline
       FROM photo_rounds pr
       WHERE pr.game_id = $1
       ORDER BY pr.round_number DESC`,
      [request.params.id],
    );

    const result = [];
    for (const round of rounds) {
      // Uploads for this round
      const uploads = await query<any>(
        `SELECT ph.player_id, p.display_name as player_name, ph.created_at as uploaded_at,
                ph.thumb_path as thumb_url
         FROM photos ph
         JOIN players p ON ph.player_id = p.id
         WHERE ph.round_id = $1`,
        [round.id],
      );

      // Misses for this round
      const misses = await query<any>(
        `SELECT pm.player_id, p.display_name as player_name
         FROM photo_misses pm
         JOIN players p ON pm.player_id = p.id
         WHERE pm.round_id = $1`,
        [round.id],
      );

      result.push({
        round_number: round.round_number,
        opens_at: round.opens_at,
        deadline: round.deadline,
        uploads,
        misses,
      });
    }

    return { rounds: result };
  });

  // Extended event log with filtering and resolved player names
  app.get<{ Params: { id: string }; Querystring: { limit?: string; type?: string } }>(
    '/games/:id/events',
    { preHandler: requireAdmin },
    async (request) => {
      const limit = Math.min(parseInt(request.query.limit || '50', 10), 200);
      const typeFilter = request.query.type?.split(',').filter(Boolean) || [];

      let sql = `
        SELECT ge.id, ge.event_type, ge.player_id, ge.payload, ge.created_at,
               p.display_name as player_name
        FROM game_events ge
        LEFT JOIN players p ON ge.player_id = p.id
        WHERE ge.game_id = $1
      `;
      const params: any[] = [request.params.id];

      if (typeFilter.length > 0) {
        sql += ` AND ge.event_type = ANY($2::text[])`;
        params.push(typeFilter);
      }

      sql += ` ORDER BY ge.created_at DESC LIMIT $${params.length + 1}`;
      params.push(limit);

      const events = await query<any>(sql, params);
      return { events };
    },
  );

  // Game management actions
  app.post<{ Params: { id: string }; Body: { action: string; player_id?: string; winner_role?: string } }>(
    '/games/:id/action',
    { preHandler: requireAdmin },
    async (request) => {
      const { action, player_id, winner_role } = request.body;
      const gameId = request.params.id;

      const game = await queryOne<any>('SELECT id, status, started_at FROM games WHERE id = $1', [gameId]);
      if (!game) return { error: 'NOT_FOUND' };

      switch (action) {
        case 'end_game': {
          // Guard: set started_at if game was never started (prevents NULL started_at on finished games)
          if (!game.started_at) {
            await query('UPDATE games SET started_at = now() WHERE id = $1', [gameId]);
          }
          const role = (winner_role === 'hunter' || winner_role === 'hunted') ? winner_role : 'hunted';
          await endGame(gameId, role);
          await query(
            `INSERT INTO game_events (game_id, event_type, payload)
             VALUES ($1, 'admin_end_game', $2)`,
            [gameId, JSON.stringify({ winner_role: role, ended_by: 'admin' })],
          );
          return { ok: true, action: 'end_game', winner_role: role };
        }

        case 'kick_player': {
          if (!player_id) return { error: 'MISSING_PLAYER_ID' };
          await query(
            "UPDATE players SET status = 'left', left_at = now(), is_online = false WHERE id = $1 AND game_id = $2",
            [player_id, gameId],
          );
          const kicked = await queryOne<{ display_name: string }>(
            'SELECT display_name FROM players WHERE id = $1',
            [player_id],
          );
          await query(
            `INSERT INTO game_events (game_id, player_id, event_type, payload)
             VALUES ($1, $2, 'admin_kick', $3)`,
            [gameId, player_id, JSON.stringify({ display_name: kicked?.display_name })],
          );
          // Emit to game room so clients update
          const { getIO } = await import('../plugins/socket.js');
          const io = getIO();
          io.to(`game:${gameId}`).emit('player:kicked', { player_id });
          return { ok: true, action: 'kick_player', player_id };
        }

        default:
          return { error: 'UNKNOWN_ACTION', message: `Unknown action: ${action}` };
      }
    },
  );

  // Reset a player account's PIN — the recovery path (no email).
  app.post<{ Body: { username: string; new_pin: string } }>(
    '/users/reset-pin',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { username, new_pin } = request.body;
      if (!username || !/^\d{6}$/.test(new_pin || '')) {
        return reply.status(400).send({ error: 'BAD_REQUEST', message: 'Username und 6-stelliger PIN noetig' });
      }
      const user = await queryOne<{ id: string; username: string }>(
        'SELECT id, username FROM users WHERE lower(username) = lower($1)',
        [username.trim()],
      );
      if (!user) {
        return reply.status(404).send({ error: 'NOT_FOUND', message: 'Account nicht gefunden' });
      }
      // Set the new PIN and invalidate the old session so a re-login is required.
      await query(
        'UPDATE users SET pin_hash = $1, session_token = NULL WHERE id = $2',
        [hashPin(new_pin), user.id],
      );
      return { ok: true, username: user.username };
    },
  );

  // App settings (game password etc.)
  app.get('/settings', { preHandler: requireAdmin }, async () => {
    const rows = await query<{ key: string; value: string }>('SELECT key, value FROM app_settings');
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.key] = r.value;
    return settings;
  });

  app.patch<{ Body: Record<string, string> }>('/settings', { preHandler: requireAdmin }, async (request) => {
    const body = request.body;
    for (const [key, value] of Object.entries(body)) {
      await query(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()`,
        [key, value],
      );
    }
    return { ok: true };
  });

  // Spectator token endpoint — returns a cookie that socket.ts recognizes
  app.get<{ Params: { id: string } }>('/spectate/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const game = await queryOne<any>('SELECT id, status FROM games WHERE id = $1', [request.params.id]);
    if (!game) return { error: 'NOT_FOUND' };

    // Set spectator cookie for Socket.io
    const spectatorToken = `admin-spectator:${game.id}`;
    reply.setCookie('snaphunt_spectator', spectatorToken, {
      httpOnly: true,
      secure: !config.isDev,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24,
    });
    return { ok: true, game_id: game.id };
  });
}
