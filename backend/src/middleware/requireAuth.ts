import { FastifyRequest, FastifyReply } from 'fastify';
import { config } from '../config.js';
import { queryOne } from '../db/pool.js';
import { unauthorized } from '../utils/errors.js';

export interface SessionData {
  player_id: string;
  game_id: string;
  role: string;
  is_master: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionData;
  }
}

export async function requireAuth(request: FastifyRequest, _reply: FastifyReply) {
  const token = request.cookies[config.sessionCookieName];
  if (!token) throw unauthorized();

  const player = await queryOne<{ id: string; game_id: string; role: string; is_master: boolean; status: string }>(
    'SELECT id, game_id, role, is_master, status FROM players WHERE session_token = $1',
    [token],
  );
  if (!player) throw unauthorized();
  if (player.status === 'left') throw unauthorized();

  request.session = {
    player_id: player.id,
    game_id: player.game_id,
    role: player.role,
    is_master: player.is_master,
  };
}
