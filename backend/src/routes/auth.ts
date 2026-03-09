import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import { badRequest, notFound, conflict, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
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
      'SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = $2',
      [game.id, role],
    );
    const currentCount = parseInt(counts?.cnt || '0', 10);
    const maxForRole = role === 'hunter' ? game.max_hunters : game.max_hunted;
    if (currentCount >= maxForRole) throw conflict(`Max ${role} players reached`);

    // Create player
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const players = await query<DbPlayer>(
      `INSERT INTO players (game_id, display_name, role, session_token, pings_remaining)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [game.id, display_name, role, sessionToken, role === 'hunter' ? game.ping_count : 0],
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
              p.pings_remaining, p.game_id,
              g.name as game_name, g.status as game_status, g.join_code
       FROM players p JOIN games g ON p.game_id = g.id
       WHERE p.id = $1`,
      [request.session.player_id],
    );
    return { player };
  });

  // Leave game
  app.post('/leave', { preHandler: requireAuth }, async (request, reply) => {
    await query(
      `INSERT INTO game_events (game_id, player_id, event_type)
       VALUES ($1, $2, $3)`,
      [request.session.game_id, request.session.player_id, 'player_left'],
    );
    await query('DELETE FROM players WHERE id = $1', [request.session.player_id]);
    reply.clearCookie(config.sessionCookieName, { path: '/' });
    return { ok: true };
  });
}
