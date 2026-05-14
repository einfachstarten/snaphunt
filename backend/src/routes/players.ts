import { FastifyInstance } from 'fastify';
import { query, queryOne } from '../db/pool.js';
import { badRequest, notFound, forbidden } from '../utils/errors.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getIO } from '../plugins/socket.js';
import { startGameTimers, initShrinkZone } from '../services/gameTimer.js';
import type { DbPlayer, DbGame } from '../types/index.js';

export async function playerRoutes(app: FastifyInstance) {
  // Get own player details + start position
  app.get('/me', { preHandler: requireAuth }, async (request) => {
    const player = await queryOne(
      `SELECT id, display_name, role, hp, is_captured, is_ready, pings_remaining,
              ST_AsGeoJSON(start_position)::json as start_position,
              ST_AsGeoJSON(current_position)::json as current_position,
              position_updated_at
       FROM players WHERE id = $1`,
      [request.session.player_id],
    );
    if (!player) throw notFound('Player');
    return player;
  });

  // Mark as ready (arrived at start position)
  app.patch('/me/ready', { preHandler: requireAuth }, async (request) => {
    await query(
      'UPDATE players SET is_ready = true WHERE id = $1',
      [request.session.player_id],
    );

    // Check if ALL players are ready
    const game = await queryOne<DbGame>(
      'SELECT * FROM games WHERE id = $1',
      [request.session.game_id],
    );
    if (game && game.status === 'starting') {
      const notReady = await queryOne<{ cnt: string }>(
        "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND is_ready = false AND status != 'left'",
        [game.id],
      );
      if (parseInt(notReady?.cnt || '0', 10) === 0) {
        await query(
          "UPDATE games SET status = 'active', started_at = now() WHERE id = $1",
          [game.id],
        );
        await query(
          `INSERT INTO game_events (game_id, event_type) VALUES ($1, $2)`,
          [game.id, 'game_started'],
        );

        // Init zone (current_zone = play_area; roll random shrink center if enabled)
        await initShrinkZone(game.id);

        // Start game timers (photo rounds, zone damage, game clock)
        startGameTimers(game.id);

        // Notify all players via socket
        const io = getIO();
        io.to(`game:${game.id}`).emit('game:started', {
          started_at: new Date().toISOString(),
          round_duration_s: game.round_duration_s,
        });

        return { ok: true, game_started: true };
      }
    }

    return { ok: true, game_started: false };
  });

  // Re-roll start position (player can't reach their spot)
  app.post('/reroll-start', { preHandler: requireAuth }, async (request) => {
    const playerId = request.session.player_id;
    const gameId = request.session.game_id;

    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
    if (!game) throw notFound('Game');
    if (game.status !== 'starting') throw badRequest('Can only reroll during starting phase');

    const player = await queryOne<DbPlayer>('SELECT * FROM players WHERE id = $1', [playerId]);
    if (!player) throw notFound('Player');
    if (player.is_ready) throw badRequest('Already marked as ready');

    // Generate a new shared position for the player's role team
    // Constraints: ≤ 150m from anchor, ≥ 300m from opponent start, OSRM snap ≤ 100m
    const MAX_SNAP_M = 100;
    const MAX_DIST_FROM_ANCHOR_M = 150;
    const MIN_TEAM_DISTANCE_M = 300;

    function haversineDist(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
      const R = 6371000;
      const dLat = (b.lat - a.lat) * Math.PI / 180;
      const dLng = (b.lng - a.lng) * Math.PI / 180;
      const sinLat = Math.sin(dLat / 2);
      const sinLng = Math.sin(dLng / 2);
      const h = sinLat * sinLat + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sinLng * sinLng;
      return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    async function snapToRoad(lng: number, lat: number): Promise<{ lng: number; lat: number } | null> {
      try {
        const res = await fetch(
          `https://router.project-osrm.org/nearest/v1/foot/${lng},${lat}?number=1`,
          { signal: AbortSignal.timeout(5000) },
        );
        if (!res.ok) return null;
        const data = await res.json() as any;
        if (data.code === 'Ok' && data.waypoints?.[0]) {
          const [sLng, sLat] = data.waypoints[0].location;
          const snapped = { lng: sLng, lat: sLat };
          if (haversineDist({ lat, lng }, snapped) > MAX_SNAP_M) return null;
          return snapped;
        }
      } catch { /* timeout */ }
      return null;
    }

    function projectPoint(lat: number, lng: number, distM: number, bearingDeg: number): { lat: number; lng: number } {
      const R = 6371000;
      const d = distM / R;
      const brng = bearingDeg * Math.PI / 180;
      const lat1 = lat * Math.PI / 180;
      const lng1 = lng * Math.PI / 180;
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
      const lng2 = lng1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
      return { lat: lat2 * 180 / Math.PI, lng: lng2 * 180 / Math.PI };
    }

    // Anchor = average of all same-role player positions, fallback area center
    const teamPlayers = await query<{ lat: number; lng: number }>(
      `SELECT ST_Y(current_position) as lat, ST_X(current_position) as lng
       FROM players WHERE game_id = $1 AND role = $2 AND current_position IS NOT NULL AND status != 'left'`,
      [gameId, player.role],
    );

    let playerAnchor: { lat: number; lng: number };
    if (teamPlayers.length > 0) {
      playerAnchor = {
        lat: teamPlayers.reduce((s, p) => s + p.lat, 0) / teamPlayers.length,
        lng: teamPlayers.reduce((s, p) => s + p.lng, 0) / teamPlayers.length,
      };
    } else {
      const center = await queryOne<{ lat: number; lng: number }>(
        `SELECT COALESCE(ST_Y(area_center), ST_Y(ST_Centroid(play_area))) as lat,
                COALESCE(ST_X(area_center), ST_X(ST_Centroid(play_area))) as lng
         FROM games WHERE id = $1`,
        [gameId],
      );
      if (!center) throw badRequest('Could not determine area center');
      playerAnchor = center;
    }

    const oppositeRole = player.role === 'hunter' ? 'hunted' : 'hunter';
    const opponent = await queryOne<{ lat: number; lng: number }>(
      `SELECT ST_Y(start_position) as lat, ST_X(start_position) as lng
       FROM players WHERE game_id = $1 AND role = $2 AND start_position IS NOT NULL AND status != 'left' LIMIT 1`,
      [gameId, oppositeRole],
    );

    // Strategy: project points from player anchor but ensure ≥ 300m from opponent.
    // If opponent exists, bias bearing AWAY from opponent to maximize distance.
    // Soft-limit: prefer ≤ 150m from players, but accept up to 250m if needed.
    let bestCandidate: { lat: number; lng: number; distToAnchor: number } | null = null;

    for (let attempt = 0; attempt < 8; attempt++) {
      // Generate bearing: if opponent exists, bias away from them (±60°)
      let bearing: number;
      if (opponent) {
        // Bearing from opponent to our anchor = "away" direction
        const awayBearing = (Math.atan2(
          Math.sin((playerAnchor.lng - opponent.lng) * Math.PI / 180) * Math.cos(playerAnchor.lat * Math.PI / 180),
          Math.cos(opponent.lat * Math.PI / 180) * Math.sin(playerAnchor.lat * Math.PI / 180) -
          Math.sin(opponent.lat * Math.PI / 180) * Math.cos(playerAnchor.lat * Math.PI / 180) * Math.cos((playerAnchor.lng - opponent.lng) * Math.PI / 180),
        ) * 180 / Math.PI + 360) % 360;
        // Spread ±60° around the away direction
        bearing = awayBearing + (Math.random() - 0.5) * 120;
      } else {
        bearing = Math.random() * 360;
      }

      const dist = 50 + Math.random() * 100; // 50-150m from anchor
      const raw = projectPoint(playerAnchor.lat, playerAnchor.lng, dist, bearing);
      const snapped = await snapToRoad(raw.lng, raw.lat);
      const candidate = snapped ?? raw;

      const distToAnchor = haversineDist(playerAnchor, candidate);

      // Hard limit: max 250m from players
      if (distToAnchor > 250) continue;

      // Must be ≥ 300m from opponent (hard constraint)
      if (opponent && haversineDist(candidate, opponent) < MIN_TEAM_DISTANCE_M) continue;

      // Prefer closest to players
      if (!bestCandidate || distToAnchor < bestCandidate.distToAnchor) {
        bestCandidate = { ...candidate, distToAnchor };
        // If within ideal 150m, accept immediately
        if (distToAnchor <= MAX_DIST_FROM_ANCHOR_M) break;
      }
    }

    if (!bestCandidate) {
      // Last resort: no candidate satisfied the hard constraints. Still jitter the
      // result so repeated rerolls always land on a visibly different spot — a
      // deterministic fallback would make the reroll button look broken.
      if (opponent) {
        const awayBearing = (Math.atan2(
          Math.sin((playerAnchor.lng - opponent.lng) * Math.PI / 180) * Math.cos(playerAnchor.lat * Math.PI / 180),
          Math.cos(opponent.lat * Math.PI / 180) * Math.sin(playerAnchor.lat * Math.PI / 180) -
          Math.sin(opponent.lat * Math.PI / 180) * Math.cos(playerAnchor.lat * Math.PI / 180) * Math.cos((playerAnchor.lng - opponent.lng) * Math.PI / 180),
        ) * 180 / Math.PI + 360) % 360;
        // Bias away from the opponent, but spread ±75° and vary the distance.
        const jBearing = awayBearing + (Math.random() - 0.5) * 150;
        const jDist = 100 + Math.random() * 120;
        bestCandidate = { ...projectPoint(playerAnchor.lat, playerAnchor.lng, jDist, jBearing), distToAnchor: jDist };
      } else {
        bestCandidate = { ...projectPoint(playerAnchor.lat, playerAnchor.lng, 100, Math.random() * 360), distToAnchor: 100 };
      }
    }

    // Apply the best candidate
    await query(
      `UPDATE players SET start_position = ST_SetSRID(ST_MakePoint($1, $2), 4326)
       WHERE game_id = $3 AND role = $4 AND status != 'left'`,
      [bestCandidate.lng, bestCandidate.lat, gameId, player.role],
    );

    const io = getIO();
    io.to(`game:${gameId}`).emit('player:start_rerolled', {
      player_id: playerId,
      role: player.role,
      display_name: player.display_name,
    });

    return {
      ok: true,
      start_position: {
        type: 'Point',
        coordinates: [bestCandidate.lng, bestCandidate.lat],
      },
    };
  });

  // Force-start: master skips the starting phase (for testing)
  app.post('/force-start', { preHandler: requireAuth }, async (request) => {
    if (!request.session.is_master) throw forbidden('Only master can force-start');

    const game = await queryOne<DbGame>(
      'SELECT * FROM games WHERE id = $1',
      [request.session.game_id],
    );
    if (!game) throw notFound('Game');
    if (game.status !== 'starting') throw badRequest('Game not in starting phase');

    // Mark all active players as ready
    await query(
      "UPDATE players SET is_ready = true WHERE game_id = $1 AND status != 'left'",
      [game.id],
    );

    // Transition to active
    await query(
      "UPDATE games SET status = 'active', started_at = now() WHERE id = $1",
      [game.id],
    );
    await query(
      `INSERT INTO game_events (game_id, event_type) VALUES ($1, $2)`,
      [game.id, 'game_started'],
    );

    await initShrinkZone(game.id);

    startGameTimers(game.id);

    const io = getIO();
    io.to(`game:${game.id}`).emit('game:started', {
      started_at: new Date().toISOString(),
      round_duration_s: game.round_duration_s,
    });

    return { ok: true, game_started: true };
  });

  // Update GPS position
  app.patch<{ Body: { lat: number; lng: number } }>('/me/position', {
    preHandler: requireAuth,
  }, async (request) => {
    const { lat, lng } = request.body;
    if (lat == null || lng == null) throw badRequest('lat and lng required');
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw badRequest('Invalid coordinates');
    }

    // Update current position
    await query(
      `UPDATE players SET
        current_position = ST_SetSRID(ST_MakePoint($1, $2), 4326),
        position_updated_at = now(),
        last_seen_at = now()
       WHERE id = $3`,
      [lng, lat, request.session.player_id],
    );

    // Log to history
    await query(
      `INSERT INTO location_log (player_id, position)
       VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326))`,
      [request.session.player_id, lng, lat],
    );

    // Check if player is inside the active zone (current_zone shrinks; falls back to play_area)
    const inZone = await queryOne<{ inside: boolean }>(
      `SELECT ST_Contains(COALESCE(g.current_zone, g.play_area), ST_SetSRID(ST_MakePoint($1, $2), 4326)) as inside
       FROM games g WHERE g.id = $3`,
      [lng, lat, request.session.game_id],
    );

    return { ok: true, in_zone: inZone?.inside ?? true };
  });

  // Get visible game state (role-filtered)
  app.get('/game-state', { preHandler: requireAuth }, async (request) => {
    const { player_id, game_id, role } = request.session;

    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [game_id]);
    if (!game) throw notFound('Game');

    // Own position always visible
    const self = await queryOne(
      `SELECT id, display_name, role, hp, is_captured,
              ST_AsGeoJSON(current_position)::json as position
       FROM players WHERE id = $1`,
      [player_id],
    );

    // Same-role teammates visible
    const teammates = await query(
      `SELECT id, display_name, role, hp, is_captured,
              ST_AsGeoJSON(current_position)::json as position
       FROM players WHERE game_id = $1 AND role = $2 AND id != $3`,
      [game_id, role, player_id],
    );

    // Play area + current (shrinking) zone as GeoJSON
    const area = await queryOne<{ area: any; current_zone: any }>(
      `SELECT ST_AsGeoJSON(play_area)::json as area,
              ST_AsGeoJSON(current_zone)::json as current_zone
       FROM games WHERE id = $1`,
      [game_id],
    );

    const timeRemaining = game.started_at
      ? Math.max(0, game.round_duration_s - Math.floor((Date.now() - game.started_at.getTime()) / 1000))
      : null;

    return {
      game_status: game.status,
      started_at: game.started_at,
      time_remaining_s: timeRemaining,
      play_area: area?.area,
      current_zone: area?.current_zone ?? null,
      self,
      teammates,
    };
  });
}
