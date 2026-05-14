import { FastifyRequest, FastifyReply } from 'fastify';
import { queryOne } from '../db/pool.js';
import { unauthorized } from '../utils/errors.js';
import type { DbUser } from '../types/index.js';

// Account session cookie — independent of the per-game session (snaphunt_session)
// and the app gate (snaphunt_gate).
export const ACCOUNT_COOKIE = 'snaphunt_account';

export interface AccountData {
  id: string;
  username: string;
  display_name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AccountData;
  }
}

/** Resolve the logged-in account from the cookie, or null. For optional linking. */
export async function getUserFromRequest(request: FastifyRequest): Promise<DbUser | null> {
  const token = request.cookies[ACCOUNT_COOKIE];
  if (!token) return null;
  return queryOne<DbUser>('SELECT * FROM users WHERE session_token = $1', [token]);
}

/** Middleware: require a valid account session, populate request.user. */
export async function requireUser(request: FastifyRequest, _reply: FastifyReply) {
  const user = await getUserFromRequest(request);
  if (!user) throw unauthorized();
  request.user = { id: user.id, username: user.username, display_name: user.display_name };
}
