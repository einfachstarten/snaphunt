import { Server as SocketServer, Socket } from 'socket.io';
import { Server as HttpServer } from 'node:http';
import { query, queryOne } from '../db/pool.js';
import { config } from '../config.js';
import type { DbGame, DbPlayer } from '../types/index.js';
import { setPhotoIntent } from '../services/gameTimer.js';

let io: SocketServer;

export function getIO(): SocketServer {
  return io;
}

// Map session tokens to socket IDs for targeted messaging
const playerSockets = new Map<string, string>(); // player_id -> socket_id

// Disconnect timers: player_id -> timeout handle
const disconnectTimers = new Map<string, NodeJS.Timeout>();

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

    // ── Admin spectator mode ──
    const spectatorToken = cookies['snaphunt_spectator'];
    if (spectatorToken?.startsWith('admin-spectator:')) {
      const gameId = spectatorToken.replace('admin-spectator:', '');
      const game = await queryOne<{ id: string; status: string }>(
        'SELECT id, status FROM games WHERE id = $1',
        [gameId],
      );
      if (!game) { socket.disconnect(); return; }

      // Join BOTH role rooms + game room — completely invisible
      socket.join(`game:${gameId}`);
      socket.join(`game:${gameId}:hunter`);
      socket.join(`game:${gameId}:hunted`);
      socket.data.isSpectator = true;
      socket.data.gameId = gameId;
      console.log(`Admin spectator connected to game ${gameId}`);

      // Ignore all events from spectator (don't process any game actions)
      socket.onAny(() => {});
      socket.on('disconnect', () => {
        console.log(`Admin spectator disconnected from game ${gameId}`);
      });
      return; // skip all player logic below
    }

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
    if (!player || player.status === 'left') {
      socket.disconnect();
      return;
    }

    // Cancel pending disconnect timer if reconnecting
    const existingTimer = disconnectTimers.get(player.id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      disconnectTimers.delete(player.id);
    }

    // Mark online + reactivate if was disconnected
    const wasDisconnected = player.status === 'disconnected';
    await query(
      `UPDATE players SET is_online = true, status = CASE WHEN status = 'disconnected' THEN 'active' ELSE status END WHERE id = $1`,
      [player.id],
    );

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

    if (wasDisconnected) {
      io.to(gameRoom).emit('player:reconnected', {
        player_id: player.id,
        display_name: player.display_name,
      });
    }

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

      // Only process location during active/starting games
      const gameStatus = await queryOne<{ status: string }>(
        'SELECT status FROM games WHERE id = $1',
        [player.game_id],
      );
      if (!gameStatus || gameStatus.status === 'finished') return;

      // GPS quality filter: detect unrealistic speed (GPS jumps after screen unlock)
      const now = Date.now();
      const lastLat = socket.data.lastLat as number | undefined;
      const lastLng = socket.data.lastLng as number | undefined;
      const lastTs = socket.data.lastLocationTs as number | undefined;
      let isGpsJump = false;

      if (lastLat !== undefined && lastLng !== undefined && lastTs !== undefined) {
        const timeDeltaS = (now - lastTs) / 1000;
        if (timeDeltaS > 0.5) {
          // Haversine approximation for short distances
          const dLat = (data.lat - lastLat) * Math.PI / 180;
          const dLng = (data.lng - lastLng) * Math.PI / 180;
          const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lastLat * Math.PI / 180) * Math.cos(data.lat * Math.PI / 180) *
            Math.sin(dLng / 2) ** 2;
          const distM = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          const speedMs = distM / timeDeltaS;
          // >50 km/h (~14 m/s) = GPS jump — accept for UI but skip location_log
          if (speedMs > 14) isGpsJump = true;
        }
      }
      socket.data.lastLat = data.lat;
      socket.data.lastLng = data.lng;
      socket.data.lastLocationTs = now;

      await query(
        `UPDATE players SET
          current_position = ST_SetSRID(ST_MakePoint($1, $2), 4326),
          position_updated_at = now(),
          last_seen_at = now()
        WHERE id = $3`,
        [data.lng, data.lat, player.id],
      );

      // Log to history only during active game (throttled - every 5th update)
      // Skip logging GPS jumps (>50 km/h) to keep tracks and distances clean
      if (gameStatus.status === 'active' && !isGpsJump) {
        if (!socket.data.locationCount) socket.data.locationCount = 0;
        socket.data.locationCount++;
        if (socket.data.locationCount % 5 === 0) {
          await query(
            `INSERT INTO location_log (player_id, position)
             VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326))`,
            [player.id, data.lng, data.lat],
          );
        }

        // Check zone — current_zone shrinks when enabled, falls back to play_area
        const inZone = await queryOne<{ inside: boolean }>(
          `SELECT ST_Contains(COALESCE(g.current_zone, g.play_area), ST_SetSRID(ST_MakePoint($1, $2), 4326)) as inside
           FROM games g WHERE g.id = $3`,
          [data.lng, data.lat, player.game_id],
        );

        if (inZone && !inZone.inside) {
          socket.emit('zone:outside');
        } else if (inZone && inZone.inside) {
          socket.emit('zone:inside');
        }
      }

      // Broadcast own position to same-role teammates (not after game end)
      if (gameStatus.status === 'active' || gameStatus.status === 'starting') {
        io.to(roleRoom).emit('location:player', {
          player_id: player.id,
          display_name: player.display_name,
          lat: data.lat,
          lng: data.lng,
          role: player.role,
        });
      }
    });

    // Handle capture request (honor system)
    socket.on('capture:request', async (data: { hunted_id: string }) => {
      if (player.role !== 'hunter') return;

      // Delete any stale pending captures from this hunter to this hunted (older than 60s)
      await query(
        `DELETE FROM captures
         WHERE game_id = $1 AND hunter_id = $2 AND hunted_id = $3
           AND confirmed_at IS NULL AND created_at < now() - interval '60 seconds'`,
        [player.game_id, player.id, data.hunted_id],
      );

      const existing = await queryOne(
        `SELECT id FROM captures
         WHERE game_id = $1 AND hunter_id = $2 AND hunted_id = $3 AND confirmed_at IS NULL`,
        [player.game_id, player.id, data.hunted_id],
      );
      if (existing) {
        // Re-emit the existing capture request (hunted may have missed it)
        io.to(`game:${player.game_id}`).emit('capture:incoming', {
          capture_id: existing.id,
          hunted_id: data.hunted_id,
          hunter_name: player.display_name,
        });
        return;
      }

      const captures = await query(
        `INSERT INTO captures (game_id, hunter_id, hunted_id, hunter_confirmed)
         VALUES ($1, $2, $3, true)
         RETURNING *`,
        [player.game_id, player.id, data.hunted_id],
      );

      // Notify the hunted player — send to game room, client filters by own ID
      io.to(`game:${player.game_id}`).emit('capture:incoming', {
        capture_id: captures[0].id,
        hunted_id: data.hunted_id,
        hunter_name: player.display_name,
      });
    });

    // Handle capture confirmation from hunted
    socket.on('capture:confirm', async (data: { capture_id: string }) => {
      if (player.role !== 'hunted') return;

      await query(
        `UPDATE captures SET hunted_confirmed = true, confirmed_at = now()
         WHERE id = $1 AND hunted_id = $2`,
        [data.capture_id, player.id],
      );

      // Mark player as captured + eliminated
      await query(
        "UPDATE players SET is_captured = true, status = 'eliminated' WHERE id = $1",
        [player.id],
      );

      // Broadcast capture to game
      io.to(gameRoom).emit('capture:confirmed', {
        hunted_id: player.id,
        hunted_name: player.display_name,
      });

      // Check if all hunted are captured -> game over
      const remaining = await queryOne<{ cnt: string }>(
        "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunted' AND is_captured = false AND status != 'left'",
        [player.game_id],
      );
      if (parseInt(remaining?.cnt || '0', 10) === 0) {
        const { endGame } = await import('../services/gameTimer.js');
        await endGame(player.game_id, 'hunter');
      }
    });

    // Handle capture deny from hunted
    socket.on('capture:deny', async (data: { capture_id: string }) => {
      if (player.role !== 'hunted') return;
      await query('DELETE FROM captures WHERE id = $1 AND hunted_id = $2', [data.capture_id, player.id]);
    });

    // Handle PING ability (all players, limited uses)
    socket.on('ping:use', async () => {
      // Check remaining pings
      const current = await queryOne<DbPlayer>(
        'SELECT pings_remaining FROM players WHERE id = $1',
        [player.id],
      );
      if (!current || current.pings_remaining <= 0) {
        socket.emit('ping:denied', { reason: 'No pings remaining' });
        return;
      }

      // Decrement pings and get new count
      const updated = await query<{ pings_remaining: number }>(
        'UPDATE players SET pings_remaining = pings_remaining - 1 WHERE id = $1 RETURNING pings_remaining',
        [player.id],
      );

      // Send updated count to the player who pinged
      socket.emit('ping:remaining', { pings_remaining: updated[0]?.pings_remaining ?? 0 });

      // Get all active player positions
      const allPositions = await query<{ id: string; role: string; display_name: string; lat: number; lng: number }>(
        `SELECT id, role, display_name,
                ST_Y(current_position) as lat, ST_X(current_position) as lng
         FROM players
         WHERE game_id = $1 AND current_position IS NOT NULL AND status IN ('active','disconnected')`,
        [player.game_id],
      );

      // Log ping event
      await query(
        `INSERT INTO ping_events (game_id, hunter_id, positions)
         VALUES ($1, $2, $3)`,
        [player.game_id, player.id, JSON.stringify(allPositions)],
      );

      // Reveal opposite role's positions to the pinging role
      const oppositeRole = player.role === 'hunter' ? 'hunted' : 'hunter';
      const oppositePositions = allPositions.filter(p => p.role === oppositeRole);
      const myRolePositions = allPositions.filter(p => p.role === player.role);

      io.to(`game:${player.game_id}:${player.role}`).emit('ping:result', {
        positions: oppositePositions,
        duration_s: 5,
      });

      // Alert opposite role — their positions were revealed, but show pinger's role positions too
      io.to(`game:${player.game_id}:${oppositeRole}`).emit('ping:alert', {
        positions: myRolePositions,
        duration_s: 5,
        message: 'PING! Deine Position wurde enthüllt!',
      });
    });

    // Photo intent: player selected a photo, upload starting (prevents miss detection)
    socket.on('photo:intent', () => {
      if (player.role !== 'hunted') return;
      setPhotoIntent(player.game_id, player.id);
    });

    socket.on('disconnect', () => {
      playerSockets.delete(player.id);

      // Mark offline immediately
      query('UPDATE players SET is_online = false WHERE id = $1', [player.id]);

      io.to(gameRoom).emit('player:offline', { player_id: player.id });
      console.log(`Player ${player.display_name} disconnected`);

      // Start 180s disconnect timer — after that, mark as 'disconnected'
      // (mobile browsers pause WebSockets on screen lock, 90s was too aggressive)
      const timer = setTimeout(async () => {
        disconnectTimers.delete(player.id);
        // Only mark disconnected if they haven't reconnected
        const current = await queryOne<{ status: string; is_online: boolean }>(
          'SELECT status, is_online FROM players WHERE id = $1',
          [player.id],
        );
        if (current && !current.is_online && current.status === 'active') {
          await query("UPDATE players SET status = 'disconnected' WHERE id = $1", [player.id]);
          io.to(gameRoom).emit('player:disconnected', { player_id: player.id });
        }
      }, 180_000);

      disconnectTimers.set(player.id, timer);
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
