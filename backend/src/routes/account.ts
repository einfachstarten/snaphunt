import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import { AppError, badRequest, conflict } from '../utils/errors.js';
import { hashPin, verifyPin } from '../utils/pin.js';
import { requireUser, getUserFromRequest, ACCOUNT_COOKIE } from '../middleware/requireUser.js';
import type { DbUser, RegisterBody, LoginBody } from '../types/index.js';
import crypto from 'node:crypto';

const COOKIE_OPTS = {
  httpOnly: true,
  secure: !config.isDev,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24 * 90, // 90 days — the device "remembers" the account
};

function publicUser(u: DbUser) {
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    stats: {
      games_played: u.games_played,
      games_won: u.games_won,
      total_distance_m: u.total_distance_m,
      total_captures: u.total_captures,
      total_photos: u.total_photos,
      total_play_time_s: u.total_play_time_s,
    },
  };
}

function validateCredentials(username: unknown, pin: unknown): { username: string; pin: string } {
  if (typeof username !== 'string' || username.trim().length < 3 || username.trim().length > 30) {
    throw badRequest('Name muss 3 bis 30 Zeichen haben');
  }
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
    throw badRequest('PIN muss genau 6 Ziffern haben');
  }
  return { username: username.trim(), pin };
}

export async function accountRoutes(app: FastifyInstance) {
  // Create an account — username + 6-digit PIN, no email/phone.
  app.post<{ Body: RegisterBody }>('/register', async (request, reply) => {
    const { username, pin } = validateCredentials(request.body?.username, request.body?.pin);

    const existing = await queryOne('SELECT id FROM users WHERE lower(username) = lower($1)', [username]);
    if (existing) throw conflict('Name ist schon vergeben');

    const sessionToken = crypto.randomBytes(32).toString('hex');
    const users = await query<DbUser>(
      `INSERT INTO users (username, display_name, pin_hash, session_token)
       VALUES ($1, $1, $2, $3) RETURNING *`,
      [username, hashPin(pin), sessionToken],
    );
    reply.setCookie(ACCOUNT_COOKIE, sessionToken, COOKIE_OPTS);
    return { user: publicUser(users[0]) };
  });

  // Log in on any device — rotates the session token.
  app.post<{ Body: LoginBody }>('/login', async (request, reply) => {
    const { username, pin } = validateCredentials(request.body?.username, request.body?.pin);

    const user = await queryOne<DbUser>('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
    if (!user || !verifyPin(pin, user.pin_hash)) {
      throw new AppError(401, 'Name oder PIN falsch', 'UNAUTHORIZED');
    }

    const sessionToken = crypto.randomBytes(32).toString('hex');
    await query('UPDATE users SET session_token = $1 WHERE id = $2', [sessionToken, user.id]);
    reply.setCookie(ACCOUNT_COOKIE, sessionToken, COOKIE_OPTS);
    return { user: publicUser(user) };
  });

  // Current account + aggregated stats. Public: returns { user: null } when not logged in.
  app.get('/me', async (request) => {
    const user = await getUserFromRequest(request);
    return { user: user ? publicUser(user) : null };
  });

  app.post('/logout', { preHandler: requireUser }, async (request, reply) => {
    await query('UPDATE users SET session_token = NULL WHERE id = $1', [request.user!.id]);
    reply.clearCookie(ACCOUNT_COOKIE, { path: '/' });
    return { ok: true };
  });
}
