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
import { photoRoutes } from './routes/photos.js';
import { AppError } from './utils/errors.js';
import { setupSocketIO } from './plugins/socket.js';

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
  limits: { fileSize: 5 * 1024 * 1024 },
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
  request.log.error(error);
  reply.status(500).send({ error: 'INTERNAL', message: 'Internal server error' });
});

// Routes
await app.register(authRoutes, { prefix: '/api/auth' });
await app.register(gameRoutes, { prefix: '/api/games' });
await app.register(playerRoutes, { prefix: '/api/players' });
await app.register(photoRoutes, { prefix: '/api/photos' });

// Health check
app.get('/api/health', async () => ({
  status: 'ok',
  timestamp: new Date().toISOString(),
}));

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
