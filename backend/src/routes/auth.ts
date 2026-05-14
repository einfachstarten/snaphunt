import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import { badRequest, notFound, conflict, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getUserFromRequest } from '../middleware/requireUser.js';
import type { DbGame, DbPlayer, JoinGameBody } from '../types/index.js';
import crypto from 'node:crypto';

export async function authRoutes(app: FastifyInstance) {
  // Join a game (creates player + session)
  app.post<{ Body: JoinGameBody }>('/join', async (request, reply) => {
    const { join_code, display_name, role } = request.body;

    if (!join_code || !display_name || !role) throw badRequest('Missing fields');
    if (!['hunter', 'hunted'].includes(role)) throw badRequest('Invalid role');
    if (display_name.length < 2 || display_name.length > 50) throw badRequest('Name must be 2-50 chars');

    const game = await queryOne<DbGame>(
      'SELECT * FROM games WHERE join_code = $1',
      [join_code.toUpperCase()],
    );
    if (!game) throw notFound('Game');
    if (game.status !== 'lobby') throw forbidden('Game already started');

    // Check role capacity
    const counts = await queryOne<{ cnt: string }>(
      "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = $2 AND status != 'left'",
      [game.id, role],
    );
    const currentCount = parseInt(counts?.cnt || '0', 10);
    const maxForRole = role === 'hunter' ? game.max_hunters : game.max_hunted;
    if (currentCount >= maxForRole) throw conflict(`Max ${role} players reached`);

    // Create player — link to a logged-in account if there is one (NULL for guests).
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const accountUser = await getUserFromRequest(request);
    const players = await query<DbPlayer>(
      `INSERT INTO players (game_id, display_name, role, session_token, pings_remaining, user_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [game.id, display_name, role, sessionToken, game.ping_count, accountUser?.id ?? null],
    );
    const player = players[0];

    // Log event
    await query(
      `INSERT INTO game_events (game_id, player_id, event_type, payload)
       VALUES ($1, $2, $3, $4)`,
      [game.id, player.id, 'player_joined', JSON.stringify({ role, display_name })],
    );

    reply.setCookie(config.sessionCookieName, sessionToken, {
      httpOnly: true,
      secure: !config.isDev,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24,
    });

    return {
      player: {
        id: player.id,
        display_name: player.display_name,
        role: player.role,
        game_id: player.game_id,
      },
      game: {
        id: game.id,
        name: game.name,
        join_code: game.join_code,
        status: game.status,
      },
    };
  });

  // Get current session
  app.get('/me', { preHandler: requireAuth }, async (request) => {
    const player = await queryOne(
      `SELECT p.id, p.display_name, p.role, p.hp, p.is_captured, p.is_ready,
              p.pings_remaining, p.game_id, p.is_master, p.status, p.is_online,
              g.name as game_name, g.status as game_status, g.join_code
       FROM players p JOIN games g ON p.game_id = g.id
       WHERE p.id = $1`,
      [request.session.player_id],
    );
    return { player };
  });

  // Leave game — NEVER deletes the player row
  app.post('/leave', { preHandler: requireAuth }, async (request, reply) => {
    const playerId = request.session.player_id;
    const gameId = request.session.game_id;

    const game = await queryOne<DbGame>('SELECT status FROM games WHERE id = $1', [gameId]);
    if (!game) return { ok: true };

    // Log event
    await query(
      `INSERT INTO game_events (game_id, player_id, event_type)
       VALUES ($1, $2, $3)`,
      [gameId, playerId, 'player_left'],
    );

    // Invalidate session token (random token = old cookie becomes invalid)
    const deadToken = crypto.randomBytes(32).toString('hex');

    if (game.status === 'finished') {
      // Finished game: just mark offline, keep status as-is
      await query(
        `UPDATE players SET left_at = now(), is_online = false, session_token = $1 WHERE id = $2`,
        [deadToken, playerId],
      );
    } else if (game.status === 'lobby') {
      // Lobby: mark left, transfer master if needed
      await query(
        `UPDATE players SET status = 'left', left_at = now(), is_online = false, session_token = $1 WHERE id = $2`,
        [deadToken, playerId],
      );

      // Transfer master to next active player if this player was master
      if (request.session.is_master) {
        const nextMaster = await queryOne<{ id: string }>(
          `SELECT id FROM players WHERE game_id = $1 AND status != 'left' AND id != $2 ORDER BY created_at LIMIT 1`,
          [gameId, playerId],
        );
        if (nextMaster) {
          await query('UPDATE players SET is_master = false WHERE id = $1', [playerId]);
          await query('UPDATE players SET is_master = true WHERE id = $1', [nextMaster.id]);
        }
      }

      // Notify via socket
      const { getIO } = await import('../plugins/socket.js');
      getIO().to(`game:${gameId}`).emit('player:left', { player_id: playerId });
    } else {
      // Active / starting game: mark left + captured (out of the game)
      await query(
        `UPDATE players SET status = 'left', left_at = now(), is_online = false, is_captured = true, session_token = $1 WHERE id = $2`,
        [deadToken, playerId],
      );

      const { getIO } = await import('../plugins/socket.js');
      getIO().to(`game:${gameId}`).emit('player:left', { player_id: playerId });

      // If hunted left: check win condition (all hunted eliminated/left?)
      const player = await queryOne<{ role: string }>('SELECT role FROM players WHERE id = $1', [playerId]);
      if (player?.role === 'hunted') {
        const remaining = await queryOne<{ cnt: string }>(
          "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunted' AND is_captured = false AND status != 'left'",
          [gameId],
        );
        if (parseInt(remaining?.cnt || '0', 10) === 0) {
          const { endGame } = await import('../services/gameTimer.js');
          await endGame(gameId, 'hunter');
        }
      }
    }

    reply.clearCookie(config.sessionCookieName, { path: '/' });
    return { ok: true };
  });
}
