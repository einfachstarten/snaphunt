import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { badRequest, notFound, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getIO } from '../plugins/socket.js';
import { clearPhotoIntent } from '../services/gameTimer.js';
import { config } from '../config.js';
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';

export async function photoRoutes(app: FastifyInstance) {
  // Upload photo (hunted only, during active photo round)
  app.post('/upload', { preHandler: requireAuth }, async (request, reply) => {
    if (request.session.role !== 'hunted') throw forbidden('Only hunted can upload photos');

    // Get current active photo round
    const round = await queryOne<{ id: string; round_number: number; deadline: Date }>(
      `SELECT id, round_number, deadline FROM photo_rounds
       WHERE game_id = $1 AND opens_at <= now() AND deadline >= now()
       ORDER BY round_number DESC LIMIT 1`,
      [request.session.game_id],
    );
    if (!round) throw badRequest('No active photo round');

    // Check if already uploaded for this round
    const existing = await queryOne(
      'SELECT id FROM photos WHERE round_id = $1 AND player_id = $2',
      [round.id, request.session.player_id],
    );
    if (existing) throw badRequest('Already uploaded for this round');

    // Parse multipart upload
    const data = await request.file();
    if (!data) throw badRequest('No file uploaded');

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(data.mimetype)) {
      throw badRequest('Only JPEG, PNG, or WebP allowed');
    }

    const buffer = await data.toBuffer();
    if (buffer.length > 15 * 1024 * 1024) throw badRequest('Datei zu groß (max 15MB)');

    // Process with Sharp: resize, strip EXIF, compress
    const fileId = crypto.randomUUID();
    const gameDir = path.join(config.uploadDir, request.session.game_id);
    await fs.mkdir(gameDir, { recursive: true });

    const filePath = path.join(gameDir, `${fileId}.jpg`);
    const thumbPath = path.join(gameDir, `${fileId}_thumb.jpg`);

    // Full size (max 1200px width)
    await sharp(buffer)
      .rotate() // auto-rotate based on EXIF
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toFile(filePath);

    // Thumbnail (400px)
    await sharp(buffer)
      .rotate()
      .resize(400, 400, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 60 })
      .toFile(thumbPath);

    const stats = await fs.stat(filePath);

    // Get player's current position
    const player = await queryOne<{ lat: number; lng: number }>(
      `SELECT ST_Y(current_position) as lat, ST_X(current_position) as lng
       FROM players WHERE id = $1 AND current_position IS NOT NULL`,
      [request.session.player_id],
    );

    // Save to DB
    const relPath = `${request.session.game_id}/${fileId}.jpg`;
    const relThumbPath = `${request.session.game_id}/${fileId}_thumb.jpg`;

    const photos = await query(
      `INSERT INTO photos (round_id, player_id, file_path, thumb_path, file_size, mime_type, taken_at_position)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        round.id,
        request.session.player_id,
        relPath,
        relThumbPath,
        stats.size,
        'image/jpeg',
        player ? `SRID=4326;POINT(${player.lng} ${player.lat})` : null,
      ],
    );

    // Log event
    await query(
      `INSERT INTO game_events (game_id, player_id, event_type, payload)
       VALUES ($1, $2, $3, $4)`,
      [request.session.game_id, request.session.player_id, 'photo_uploaded', JSON.stringify({ round_number: round.round_number })],
    );

    // Clear photo intent (upload complete)
    clearPhotoIntent(request.session.game_id, request.session.player_id);

    // Push photo to ALL hunters via Socket.io
    const io = getIO();
    const playerInfo = await queryOne<{ display_name: string }>(
      'SELECT display_name FROM players WHERE id = $1',
      [request.session.player_id],
    );

    io.to(`game:${request.session.game_id}:hunter`).emit('photo:new', {
      round_number: round.round_number,
      player_id: request.session.player_id,
      player_name: playerInfo?.display_name,
      thumb_url: `/uploads/${relThumbPath}`,
      full_url: `/uploads/${relPath}`,
      uploaded_at: new Date().toISOString(),
    });

    // Also notify hunted teammates
    io.to(`game:${request.session.game_id}:hunted`).emit('photo:teammate', {
      player_id: request.session.player_id,
      player_name: playerInfo?.display_name,
      round_number: round.round_number,
    });

    return {
      ok: true,
      photo: {
        id: photos[0].id,
        round_number: round.round_number,
        thumb_url: `/uploads/${relThumbPath}`,
        full_url: `/uploads/${relPath}`,
      },
    };
  });

  // Get photos for a game (hunters see all, hunted see own)
  app.get<{ Querystring: { game_id?: string } }>('/', { preHandler: requireAuth }, async (request) => {
    const gameId = request.session.game_id;

    let photos;
    if (request.session.role === 'hunter' || request.session.is_master) {
      // Hunters see all photos
      photos = await query(
        `SELECT p.id, p.file_path, p.thumb_path, p.created_at,
                pr.round_number,
                pl.display_name as player_name, pl.id as player_id
         FROM photos p
         JOIN photo_rounds pr ON p.round_id = pr.id
         JOIN players pl ON p.player_id = pl.id
         WHERE pr.game_id = $1
         ORDER BY pr.round_number DESC, p.created_at DESC`,
        [gameId],
      );
    } else {
      // Hunted see only own photos
      photos = await query(
        `SELECT p.id, p.file_path, p.thumb_path, p.created_at,
                pr.round_number
         FROM photos p
         JOIN photo_rounds pr ON p.round_id = pr.id
         WHERE pr.game_id = $1 AND p.player_id = $2
         ORDER BY pr.round_number DESC`,
        [gameId, request.session.player_id],
      );
    }

    return {
      photos: photos.map(p => ({
        ...p,
        thumb_url: `/uploads/${p.thumb_path}`,
        full_url: `/uploads/${p.file_path}`,
      })),
    };
  });
}
