import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { badRequest, notFound } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getIO } from '../plugins/socket.js';
import { startGameTimers } from '../services/gameTimer.js';
import type { DbPlayer, DbGame } from '../types/index.js';

export async function playerRoutes(app: FastifyInstance) {
  // Get own player details + start position
  app.get('/me', { preHandler: requireAuth }, async (request) => {
    const player = await queryOne(
      `SELECT id, display_name, role, hp, is_captured, is_ready, pings_remaining,
              ST_AsGeoJSON(start_position)::json as start_position,
              ST_AsGeoJSON(current_position)::json as current_position,
              position_updated_at
       FROM players WHERE id = $1`,
      [request.session.player_id],
    );
    if (!player) throw notFound('Player');
    return player;
  });

  // Mark as ready (arrived at start position)
  app.patch('/me/ready', { preHandler: requireAuth }, async (request) => {
    await query(
      'UPDATE players SET is_ready = true WHERE id = $1',
      [request.session.player_id],
    );

    // Check if ALL non-master players are ready
    const game = await queryOne<DbGame>(
      'SELECT * FROM games WHERE id = $1',
      [request.session.game_id],
    );
    if (game && game.status === 'starting') {
      const notReady = await queryOne<{ cnt: string }>(
        "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role != 'master' AND is_ready = false",
        [game.id],
      );
      if (parseInt(notReady?.cnt || '0', 10) === 0) {
        await query(
          "UPDATE games SET status = 'active', started_at = now() WHERE id = $1",
          [game.id],
        );
        await query(
          `INSERT INTO game_events (game_id, event_type) VALUES ($1, $2)`,
          [game.id, 'game_started'],
        );

        // Start game timers (photo rounds, zone damage, game clock)
        startGameTimers(game.id);

        // Notify all players via socket
        const io = getIO();
        io.to(`game:${game.id}`).emit('game:started', {
          started_at: new Date().toISOString(),
          round_duration_s: game.round_duration_s,
        });

        return { ok: true, game_started: true };
      }
    }

    return { ok: true, game_started: false };
  });

  // Update GPS position
  app.patch<{ Body: { lat: number; lng: number } }>('/me/position', {
    preHandler: requireAuth,
  }, async (request) => {
    const { lat, lng } = request.body;
    if (lat == null || lng == null) throw badRequest('lat and lng required');
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw badRequest('Invalid coordinates');
    }

    // Update current position
    await query(
      `UPDATE players SET
        current_position = ST_SetSRID(ST_MakePoint($1, $2), 4326),
        position_updated_at = now(),
        last_seen_at = now()
       WHERE id = $3`,
      [lng, lat, request.session.player_id],
    );

    // Log to history
    await query(
      `INSERT INTO location_log (player_id, position)
       VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326))`,
      [request.session.player_id, lng, lat],
    );

    // Check if player is inside play area
    const inZone = await queryOne<{ inside: boolean }>(
      `SELECT ST_Contains(g.play_area, ST_SetSRID(ST_MakePoint($1, $2), 4326)) as inside
       FROM games g WHERE g.id = $3`,
      [lng, lat, request.session.game_id],
    );

    return { ok: true, in_zone: inZone?.inside ?? true };
  });

  // Get visible game state (role-filtered)
  app.get('/game-state', { preHandler: requireAuth }, async (request) => {
    const { player_id, game_id, role } = request.session;

    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [game_id]);
    if (!game) throw notFound('Game');

    // Own position always visible
    const self = await queryOne(
      `SELECT id, display_name, role, hp, is_captured,
              ST_AsGeoJSON(current_position)::json as position
       FROM players WHERE id = $1`,
      [player_id],
    );

    // Same-role teammates visible
    const teammates = await query(
      `SELECT id, display_name, role, hp, is_captured,
              ST_AsGeoJSON(current_position)::json as position
       FROM players WHERE game_id = $1 AND role = $2 AND id != $3`,
      [game_id, role, player_id],
    );

    // Play area as GeoJSON
    const area = await queryOne<{ area: any }>(
      'SELECT ST_AsGeoJSON(play_area)::json as area FROM games WHERE id = $1',
      [game_id],
    );

    const timeRemaining = game.started_at
      ? Math.max(0, game.round_duration_s - Math.floor((Date.now() - game.started_at.getTime()) / 1000))
      : null;

    return {
      game_status: game.status,
      started_at: game.started_at,
      time_remaining_s: timeRemaining,
      play_area: area?.area,
      self,
      teammates,
    };
  });
}
