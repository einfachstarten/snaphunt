import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { config } from './config.js';
import { gameRoutes } from './routes/games.js';
import { playerRoutes } from './routes/players.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { photoRoutes } from './routes/photos.js';
import { AppError } from './utils/errors.js';
import { setupSocketIO } from './plugins/socket.js';
import { startGameTimers } from './services/gameTimer.js';
import { query, queryOne } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { adminRoutes } from './routes/admin.js';
import crypto from 'node:crypto';

const app = Fastify({
  logger: {
    level: config.isDev ? 'debug' : 'info',
  },
});

// Plugins
await app.register(cookie, { secret: config.sessionSecret });
await app.register(cors, {
  origin: config.isDev ? true : 'https://snaphunt.einfachstarten.jetzt',
  credentials: true,
});
await app.register(multipart, {
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Serve uploaded photos
await app.register(fastifyStatic, {
  root: path.resolve(config.uploadDir),
  prefix: '/uploads/',
  decorateReply: false,
});

// Serve SvelteKit build
await app.register(fastifyStatic, {
  root: path.resolve('public'),
  prefix: '/',
  decorateReply: true,
  wildcard: false,
});

// Error handler
app.setErrorHandler((error, request, reply) => {
  if (error instanceof AppError) {
    reply.status(error.statusCode).send({
      error: error.code,
      message: error.message,
    });
    return;
  }
  // Handle Fastify built-in errors (file too large, etc.)
  const err = error as any;
  if (err.statusCode && err.statusCode < 500) {
    reply.status(err.statusCode).send({
      error: err.code || 'BAD_REQUEST',
      message: err.message,
    });
    return;
  }
  request.log.error(error);
  reply.status(500).send({ error: 'INTERNAL', message: 'Internal server error' });
});

// Run database migrations before routes
await runMigrations();

// Reset online status (container restart recovery)
await query('UPDATE players SET is_online = false WHERE is_online = true');

// Routes
await app.register(authRoutes, { prefix: '/api/auth' });
await app.register(accountRoutes, { prefix: '/api/account' });
await app.register(gameRoutes, { prefix: '/api/games' });
await app.register(playerRoutes, { prefix: '/api/players' });
await app.register(photoRoutes, { prefix: '/api/photos' });
await app.register(adminRoutes, { prefix: '/api/admin' });

// Health check
app.get('/api/health', async () => ({
  status: 'ok',
  timestamp: new Date().toISOString(),
}));

// Gate — password protection for the whole app
app.get('/api/gate', async (request) => {
  const pw = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = 'game_password'");
  const hasPassword = !!pw?.value;
  // Check if already authenticated via cookie
  const cookies = request.cookies;
  const gateToken = cookies['snaphunt_gate'];
  if (!hasPassword) return { required: false };
  if (gateToken) {
    const expected = crypto.createHash('sha256').update(pw!.value).digest('hex').slice(0, 16);
    if (gateToken === expected) return { required: false };
  }
  return { required: true };
});

app.post('/api/gate', async (request, reply) => {
  const { password } = request.body as { password?: string };
  if (!password) return reply.status(400).send({ error: 'Passwort fehlt' });
  const pw = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = 'game_password'");
  if (!pw?.value || password !== pw.value) {
    return reply.status(401).send({ error: 'Falsches Passwort' });
  }
  return { ok: true };
});

app.post('/api/gate/consent', async (request, reply) => {
  const { password, consent_text } = request.body as { password?: string; consent_text?: string };
  if (!password || !consent_text) return reply.status(400).send({ error: 'Fehlende Daten' });
  const pw = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = 'game_password'");
  if (!pw?.value || password !== pw.value) {
    return reply.status(401).send({ error: 'Falsches Passwort' });
  }

  // Log consent with IP and user agent
  const ip = (request.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim()
    || request.headers['cf-connecting-ip'] as string
    || request.ip;
  const ua = request.headers['user-agent'] || '';

  await query(
    `INSERT INTO consent_log (ip_address, user_agent, consent_text) VALUES ($1, $2, $3)`,
    [ip, ua, consent_text],
  );

  const token = crypto.createHash('sha256').update(pw.value).digest('hex').slice(0, 16);
  reply.setCookie('snaphunt_gate', token, {
    httpOnly: true,
    secure: !config.isDev,
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 24 * 3600,
  });
  return { ok: true };
});

// ── Dev tools (enable with DEV_TOOLS=1) ──
if (config.isDev || process.env.DEV_TOOLS === '1') {
  // Impersonate a player by session token
  app.get<{ Params: { token: string } }>('/api/dev/login/:token', async (request, reply) => {
    reply.setCookie(config.sessionCookieName, request.params.token, {
      httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 86400,
    });
    reply.redirect('/');
  });

  // Test scenarios: GET /api/dev/test/:scenario
  // Opens browser with a seeded game in the right state
  const TEST_SCENARIOS = ['finished-hunted-wins', 'finished-hunter-wins', 'active', 'active-shrinking', 'lobby'] as const;
  type Scenario = typeof TEST_SCENARIOS[number];

  app.get<{ Params: { scenario: string } }>('/api/dev/test/:scenario', async (request, reply) => {
    const scenario = request.params.scenario as Scenario;
    if (!TEST_SCENARIOS.includes(scenario)) {
      return reply.status(400).send({
        error: 'Unknown scenario',
        available: TEST_SCENARIOS,
      });
    }

    // Clean up old test games (explicit order to avoid ON DELETE SET NULL vs NOT NULL conflicts)
    const oldGames = await query<any>("SELECT id FROM games WHERE name LIKE 'DEV-TEST-%'");
    for (const g of oldGames) {
      const playerIds = (await query<any>('SELECT id FROM players WHERE game_id = $1', [g.id])).map((p: any) => p.id);
      if (playerIds.length > 0) {
        await query('DELETE FROM location_log WHERE player_id = ANY($1::uuid[])', [playerIds]);
        await query('DELETE FROM captures WHERE hunter_id = ANY($1::uuid[]) OR hunted_id = ANY($1::uuid[])', [playerIds]);
        await query('DELETE FROM photo_misses WHERE player_id = ANY($1::uuid[])', [playerIds]);
        await query('DELETE FROM photos WHERE player_id = ANY($1::uuid[])', [playerIds]);
        await query('DELETE FROM ping_events WHERE hunter_id = ANY($1::uuid[])', [playerIds]);
      }
      await query('DELETE FROM photo_rounds WHERE game_id = $1', [g.id]);
      await query('DELETE FROM game_events WHERE game_id = $1', [g.id]);
      await query('DELETE FROM players WHERE game_id = $1', [g.id]);
      await query('DELETE FROM games WHERE id = $1', [g.id]);
    }

    const joinCode = 'TEST' + Math.random().toString(36).slice(2, 4).toUpperCase();
    const hunterToken = crypto.randomBytes(32).toString('hex');
    const huntedToken = crypto.randomBytes(32).toString('hex');

    // Create game
    const games = await query<any>(
      `INSERT INTO games (name, join_code, round_duration_s, photo_interval_s, photo_window_s,
                          max_hunters, max_hunted, zone_damage_per_s, ping_count)
       VALUES ($1, $2, 1800, 120, 30, 4, 2, 2.0, 1) RETURNING *`,
      [`DEV-TEST-${scenario}`, joinCode],
    );
    const game = games[0];

    // Create hunter (master)
    const hunters = await query<any>(
      `INSERT INTO players (game_id, display_name, role, is_master, session_token, pings_remaining, status)
       VALUES ($1, 'TestHunter', 'hunter', true, $2, 1, 'active') RETURNING *`,
      [game.id, hunterToken],
    );
    const hunter = hunters[0];
    await query('UPDATE games SET created_by = $1 WHERE id = $2', [hunter.id, game.id]);

    // Create hunted
    const hunteds = await query<any>(
      `INSERT INTO players (game_id, display_name, role, is_master, session_token, pings_remaining, status)
       VALUES ($1, 'TestHunted', 'hunted', false, $2, 0, 'active') RETURNING *`,
      [game.id, huntedToken],
    );
    const hunted = hunteds[0];

    // Play area: circle around Krems. current_zone mirrors play_area so the
    // (current_zone-based) damage check works for seeded active games.
    await query(
      `UPDATE games SET
         play_area = ST_Buffer(ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)::geometry,
         area_center = ST_SetSRID(ST_MakePoint($1, $2), 4326),
         area_radius_m = $3,
         current_zone = ST_Buffer(ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)::geometry
       WHERE id = $4`,
      [15.5814, 48.4373, 500, game.id],
    );

    // active-shrinking: enable the shrinking zone and seed a half-shrunk current_zone
    // (static snapshot — dev-test games have no running clock).
    if (scenario === 'active-shrinking') {
      await query(
        `UPDATE games SET
           zone_shrink_enabled = true,
           zone_shrink_center = ST_Centroid(play_area),
           current_zone = ST_Scale(play_area, ST_MakePoint(0.5, 0.5), ST_Centroid(play_area))
         WHERE id = $1`,
        [game.id],
      );
    }

    if (scenario !== 'lobby') {
      // Set start positions
      await query(`UPDATE players SET start_position = ST_SetSRID(ST_MakePoint(15.5814, 48.4373), 4326) WHERE id = $1`, [hunter.id]);
      await query(`UPDATE players SET start_position = ST_SetSRID(ST_MakePoint(15.5810, 48.4370), 4326) WHERE id = $1`, [hunted.id]);

      // Set game to active/starting
      await query(
        `UPDATE games SET status = 'active', started_at = now() - interval '30 minutes' WHERE id = $1`,
        [game.id],
      );

      // Insert GPS tracks (different patterns per scenario)
      if (scenario === 'finished-hunter-wins') {
        // Hunter and hunted converge: both start apart, meet at the end
        // Hunted starts south-west, runs east
        await query(`
          INSERT INTO location_log (player_id, position, recorded_at)
          SELECT $1::uuid,
                 ST_SetSRID(ST_MakePoint(
                   15.5800 + (i * 0.00012) + (sin(i * 0.4) * 0.00006),
                   48.4368 + (i * 0.00002) + (cos(i * 0.3) * 0.00004)
                 ), 4326),
                 now() - interval '25 minutes' + (i || ' minutes')::interval
          FROM generate_series(0, 22) AS i
        `, [hunted.id]);
        // Hunter starts north, chases south-east → meets hunted at ~15.5826, 48.4372
        await query(`
          INSERT INTO location_log (player_id, position, recorded_at)
          SELECT $1::uuid,
                 ST_SetSRID(ST_MakePoint(
                   15.5818 + (i * 0.00004) + (sin(i * 0.6) * 0.00008),
                   48.4382 - (i * 0.00004) + (sin(i * 0.35) * 0.00003)
                 ), 4326),
                 now() - interval '25 minutes' + (i || ' minutes')::interval
          FROM generate_series(0, 22) AS i
        `, [hunter.id]);
      } else {
        // Hunted escapes: tracks diverge, hunted runs away from hunter
        // Hunter patrols north-east with zigzag
        await query(`
          INSERT INTO location_log (player_id, position, recorded_at)
          SELECT $1::uuid,
                 ST_SetSRID(ST_MakePoint(
                   15.5814 + (i * 0.00008) + (sin(i * 0.5) * 0.0001),
                   48.4373 + (i * 0.00005) + (cos(i * 0.4) * 0.00008)
                 ), 4326),
                 now() - interval '30 minutes' + (i || ' minutes')::interval
          FROM generate_series(0, 28) AS i
        `, [hunter.id]);
        // Hunted runs south-west, evasive curves
        await query(`
          INSERT INTO location_log (player_id, position, recorded_at)
          SELECT $1::uuid,
                 ST_SetSRID(ST_MakePoint(
                   15.5810 - (i * 0.00006) + (sin(i * 0.3) * 0.00025),
                   48.4370 - (i * 0.00003) + (cos(i * 0.25) * 0.0002)
                 ), 4326),
                 now() - interval '30 minutes' + (i || ' minutes')::interval
          FROM generate_series(0, 28) AS i
        `, [hunted.id]);
      }

      // Photo rounds
      await query(`
        INSERT INTO photo_rounds (game_id, round_number, opens_at, deadline)
        SELECT $1::uuid, i,
               now() - interval '30 minutes' + ((i * 2) || ' minutes')::interval,
               now() - interval '30 minutes' + ((i * 2) || ' minutes')::interval + interval '30 seconds'
        FROM generate_series(1, 12) AS i
      `, [game.id]);
    }

    if (scenario === 'finished-hunter-wins') {
      // Hunter caught hunted
      await query(`INSERT INTO captures (game_id, hunter_id, hunted_id, hunter_confirmed, hunted_confirmed, confirmed_at)
                   VALUES ($1, $2, $3, true, true, now() - interval '5 minutes')`,
        [game.id, hunter.id, hunted.id]);
      await query(`UPDATE players SET is_captured = true WHERE id = $1`, [hunted.id]);
      await query(`UPDATE games SET status = 'finished', winner_role = 'hunter', ended_at = now() WHERE id = $1`, [game.id]);
    } else if (scenario === 'finished-hunted-wins') {
      // Time ran out
      await query(`UPDATE games SET status = 'finished', winner_role = 'hunted', ended_at = now() WHERE id = $1`, [game.id]);
    }

    // Log in as hunter and redirect
    reply.setCookie(config.sessionCookieName, hunterToken, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 86400,
    });
    reply.redirect('/');
  });
}

// Serve beta static files (prototypes)
await app.register(fastifyStatic, {
  root: path.resolve('public/beta'),
  prefix: '/beta/',
  decorateReply: false,
});

// SPA fallback: serve index.html for non-API routes
app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith('/api/') || request.url.startsWith('/socket.io')) {
    reply.status(404).send({ error: 'NOT_FOUND', message: 'Route not found' });
    return;
  }
  reply.sendFile('index.html');
});

// Start server + Socket.io
await app.ready();
const server = app.server;
setupSocketIO(server);

await app.listen({ port: config.port, host: config.host });
console.log(`Snaphunt running on :${config.port}`);

// Recover timers for active games (survives container restarts)
try {
  const activeGames = await query<{ id: string }>( "SELECT id FROM games WHERE status = 'active'");
  for (const g of activeGames) {
    console.log(`Recovering timers for active game ${g.id}`);
    startGameTimers(g.id);
  }
  if (activeGames.length > 0) console.log(`Recovered ${activeGames.length} active game(s)`);
} catch (e) {
  console.error('Failed to recover game timers:', e);
}
