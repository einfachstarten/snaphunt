import { Server as SocketServer, Socket } from 'socket.io';
import { Server as HttpServer } from 'node:http';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import type { DbGame, DbPlayer } from '../types/index.js';

let io: SocketServer;

export function getIO(): SocketServer {
  return io;
}

// Map session tokens to socket IDs for targeted messaging
const playerSockets = new Map<string, string>(); // player_id -> socket_id

export function getPlayerSocket(playerId: string): string | undefined {
  return playerSockets.get(playerId);
}

export function setupSocketIO(server: HttpServer) {
  io = new SocketServer(server, {
    cors: {
      origin: config.isDev ? true : 'https://snaphunt.einfachstarten.jetzt',
      credentials: true,
    },
    path: '/socket.io',
  });

  io.on('connection', async (socket: Socket) => {
    const cookies = parseCookies(socket.handshake.headers.cookie || '');
    const token = cookies[config.sessionCookieName];

    if (!token) {
      socket.disconnect();
      return;
    }

    // Authenticate via session token
    const player = await queryOne<DbPlayer>(
      'SELECT * FROM players WHERE session_token = $1',
      [token],
    );
    if (!player) {
      socket.disconnect();
      return;
    }

    // Store mapping and join game room
    playerSockets.set(player.id, socket.id);
    const gameRoom = `game:${player.game_id}`;
    const roleRoom = `game:${player.game_id}:${player.role}`;
    socket.join(gameRoom);
    socket.join(roleRoom);
    socket.data.playerId = player.id;
    socket.data.gameId = player.game_id;
    socket.data.role = player.role;

    console.log(`Player ${player.display_name} (${player.role}) connected to game ${player.game_id}`);

    // Broadcast player count update
    io.to(gameRoom).emit('player:online', {
      player_id: player.id,
      display_name: player.display_name,
      role: player.role,
    });

    // Handle location updates via socket (faster than REST)
    socket.on('location:update', async (data: { lat: number; lng: number }) => {
      if (!data.lat || !data.lng) return;
      if (data.lat < -90 || data.lat > 90 || data.lng < -180 || data.lng > 180) return;

      await query(
        `UPDATE players SET
          current_position = ST_SetSRID(ST_MakePoint($1, $2), 4326),
          position_updated_at = now(),
          last_seen_at = now()
        WHERE id = $3`,
        [data.lng, data.lat, player.id],
      );

      // Log to history (throttled - every 5th update)
      if (!socket.data.locationCount) socket.data.locationCount = 0;
      socket.data.locationCount++;
      if (socket.data.locationCount % 5 === 0) {
        await query(
          `INSERT INTO location_log (player_id, position)
           VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326))`,
          [player.id, data.lng, data.lat],
        );
      }

      // Check zone
      const inZone = await queryOne<{ inside: boolean }>(
        `SELECT ST_Contains(g.play_area, ST_SetSRID(ST_MakePoint($1, $2), 4326)) as inside
         FROM games g WHERE g.id = $3`,
        [data.lng, data.lat, player.game_id],
      );

      if (inZone && !inZone.inside) {
        socket.emit('zone:outside');
      }

      // Broadcast own position only to same-role teammates
      io.to(roleRoom).emit('location:player', {
        player_id: player.id,
        lat: data.lat,
        lng: data.lng,
        role: player.role,
      });
    });

    // Handle capture request (honor system)
    socket.on('capture:request', async (data: { hunted_id: string }) => {
      if (player.role !== 'hunter') return;

      const existing = await queryOne(
        `SELECT id FROM captures
         WHERE game_id = $1 AND hunter_id = $2 AND hunted_id = $3 AND confirmed_at IS NULL`,
        [player.game_id, player.id, data.hunted_id],
      );
      if (existing) return; // already pending

      const captures = await query(
        `INSERT INTO captures (game_id, hunter_id, hunted_id, hunter_confirmed)
         VALUES ($1, $2, $3, true)
         RETURNING *`,
        [player.game_id, player.id, data.hunted_id],
      );

      // Notify the hunted player
      const huntedSocketId = playerSockets.get(data.hunted_id);
      if (huntedSocketId) {
        io.to(huntedSocketId).emit('capture:incoming', {
          capture_id: captures[0].id,
          hunter_name: player.display_name,
        });
      }
    });

    // Handle capture confirmation from hunted
    socket.on('capture:confirm', async (data: { capture_id: string }) => {
      if (player.role !== 'hunted') return;

      await query(
        `UPDATE captures SET hunted_confirmed = true, confirmed_at = now()
         WHERE id = $1 AND hunted_id = $2`,
        [data.capture_id, player.id],
      );

      // Mark player as captured
      await query(
        'UPDATE players SET is_captured = true WHERE id = $1',
        [player.id],
      );

      // Broadcast capture to game
      io.to(gameRoom).emit('capture:confirmed', {
        hunted_id: player.id,
        hunted_name: player.display_name,
      });

      // Check if all hunted are captured -> game over
      const remaining = await queryOne<{ cnt: string }>(
        "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunted' AND is_captured = false",
        [player.game_id],
      );
      if (parseInt(remaining?.cnt || '0', 10) === 0) {
        await query(
          "UPDATE games SET status = 'finished', ended_at = now(), winner_role = 'hunter' WHERE id = $1",
          [player.game_id],
        );
        io.to(gameRoom).emit('game:finished', { winner_role: 'hunter' });
      }
    });

    // Handle capture deny from hunted
    socket.on('capture:deny', async (data: { capture_id: string }) => {
      if (player.role !== 'hunted') return;
      await query('DELETE FROM captures WHERE id = $1 AND hunted_id = $2', [data.capture_id, player.id]);
    });

    // Handle PING ability (hunter only, limited uses)
    socket.on('ping:use', async () => {
      if (player.role !== 'hunter') return;

      // Check remaining pings
      const current = await queryOne<DbPlayer>(
        'SELECT pings_remaining FROM players WHERE id = $1',
        [player.id],
      );
      if (!current || current.pings_remaining <= 0) {
        socket.emit('ping:denied', { reason: 'No pings remaining' });
        return;
      }

      // Decrement pings
      await query(
        'UPDATE players SET pings_remaining = pings_remaining - 1 WHERE id = $1',
        [player.id],
      );

      // Get all player positions
      const allPositions = await query<{ id: string; role: string; display_name: string; lat: number; lng: number }>(
        `SELECT id, role, display_name,
                ST_Y(current_position) as lat, ST_X(current_position) as lng
         FROM players
         WHERE game_id = $1 AND role != 'master' AND current_position IS NOT NULL`,
        [player.game_id],
      );

      // Log ping event
      await query(
        `INSERT INTO ping_events (game_id, hunter_id, positions)
         VALUES ($1, $2, $3)`,
        [player.game_id, player.id, JSON.stringify(allPositions)],
      );

      // Send hunted positions to ALL hunters
      const huntedPositions = allPositions.filter(p => p.role === 'hunted');
      io.to(`game:${player.game_id}:hunter`).emit('ping:result', {
        positions: huntedPositions,
        duration_s: 5,
      });

      // Send hunter positions to ALL hunted + warning
      const hunterPositions = allPositions.filter(p => p.role === 'hunter');
      io.to(`game:${player.game_id}:hunted`).emit('ping:alert', {
        positions: hunterPositions,
        duration_s: 5,
        message: 'Ein Jäger hat PING benutzt! Deine Position wurde enthüllt!',
      });
    });

    socket.on('disconnect', () => {
      playerSockets.delete(player.id);
      io.to(gameRoom).emit('player:offline', { player_id: player.id });
      console.log(`Player ${player.display_name} disconnected`);
    });
  });

  return io;
}

function parseCookies(cookieStr: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  cookieStr.split(';').forEach(pair => {
    const [key, ...val] = pair.trim().split('=');
    if (key) cookies[key] = val.join('=');
  });
  return cookies;
}
