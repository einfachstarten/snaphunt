import { query, queryOne } from '../db/pool.js';
import { getIO } from '../plugins/socket.js';
import type { DbGame } from '../types/index.js';

// Active game timers
const gameTimers = new Map<string, NodeJS.Timeout>();
const photoTimers = new Map<string, NodeJS.Timeout>();

// Guard against overlapping ticks (async interval can overlap on slow DB)
const tickInProgress = new Set<string>();

// ============================================================
// SHRINKING ZONE (Fortnite-style) — optional per-game feature
// ============================================================
// Phased shrink: zone holds, then shrinks, repeated SHRINK_PHASES times.
// All timing is derived from round_duration_s — the master only toggles it on/off.
const SHRINK_PHASES = 3;
const SHRINK_FIRST_START = 0.40; // first shrink begins at 40% of round duration
const SHRINK_LAST_END = 0.90;    // last shrink finishes at 90% (final 10% = showdown)
const SHRINK_HOLD_RATIO = 0.6;   // within each phase: 60% holding, 40% shrinking
const SHRINK_MIN_RADIUS_M = 40;  // floor — final zone never smaller than ~this

// Progressive shrink: each phase eats this share of the total shrink range
// (1 - finalFactor). Front-loaded gently, escalating to a punchy final collapse —
// the opposite of a geometric curve, which would make the first cut the harshest.
const SHRINK_PHASE_SHARES = [0.2, 0.3, 0.5]; // must sum to 1, length === SHRINK_PHASES
// Cumulative shrink done after phase k: [0, 0.2, 0.5, 1.0]
const SHRINK_CUM_SHARES = SHRINK_PHASE_SHARES.reduce<number[]>(
  (acc, s) => [...acc, acc[acc.length - 1] + s], [0],
);

// Last broadcast phase state per game, to detect holding -> shrinking transitions
const lastZonePhaseState = new Map<string, string>();

function computeFinalFactor(areaRadiusM: number | null): number {
  if (!areaRadiusM || areaRadiusM <= 0) return 0.15;
  return Math.min(0.9, Math.max(0.15, SHRINK_MIN_RADIUS_M / areaRadiusM));
}

interface ZoneState {
  factor: number; // scale factor applied to play_area (1.0 = full size)
  phase: number;  // 1-based phase number (the current/upcoming shrink), SHRINK_PHASES+1 when done
  state: 'holding' | 'shrinking' | 'done';
  next_shrink_in_s: number | null;
}

/**
 * Pure function: where the shrinking zone is at a given elapsed time.
 */
export function zoneStateAt(elapsed: number, roundDuration: number, finalFactor: number): ZoneState {
  const firstStart = roundDuration * SHRINK_FIRST_START;
  const lastEnd = roundDuration * SHRINK_LAST_END;
  const phaseLen = (lastEnd - firstStart) / SHRINK_PHASES;
  const holdLen = phaseLen * SHRINK_HOLD_RATIO;
  const shrinkLen = phaseLen - holdLen;

  // Before the first shrink even approaches
  if (elapsed < firstStart) {
    return {
      factor: 1.0,
      phase: 1,
      state: 'holding',
      next_shrink_in_s: Math.round(firstStart + holdLen - elapsed),
    };
  }
  // Fully shrunk
  if (elapsed >= lastEnd) {
    return { factor: finalFactor, phase: SHRINK_PHASES + 1, state: 'done', next_shrink_in_s: null };
  }

  const phaseIdx = Math.min(SHRINK_PHASES - 1, Math.floor((elapsed - firstStart) / phaseLen));
  const phaseStart = firstStart + phaseIdx * phaseLen;
  const holdEnd = phaseStart + holdLen;
  const factorBefore = 1 - SHRINK_CUM_SHARES[phaseIdx] * (1 - finalFactor);
  const factorAfter = 1 - SHRINK_CUM_SHARES[phaseIdx + 1] * (1 - finalFactor);

  if (elapsed < holdEnd) {
    return {
      factor: factorBefore,
      phase: phaseIdx + 1,
      state: 'holding',
      next_shrink_in_s: Math.round(holdEnd - elapsed),
    };
  }
  const progress = Math.min(1, (elapsed - holdEnd) / shrinkLen);
  return {
    factor: factorBefore + (factorAfter - factorBefore) * progress,
    phase: phaseIdx + 1,
    state: 'shrinking',
    next_shrink_in_s: 0,
  };
}

/**
 * Called once when a game goes active. Always sets current_zone = play_area so the
 * damage check has a valid zone. If shrinking is enabled, also rolls a random shrink
 * center inside the play area and broadcasts the schedule to clients.
 */
export async function initShrinkZone(gameId: string) {
  const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
  if (!game) return;

  await query('UPDATE games SET current_zone = play_area WHERE id = $1', [gameId]);

  if (!game.zone_shrink_enabled || !game.play_area) return;

  // Random shrink center inside an inward buffer of the play area, so the final
  // (small) zone stays well within the original field. Falls back to the centroid
  // if the inward buffer collapses (very small areas).
  const center = await queryOne<{ lng: number; lat: number }>(
    `WITH g AS (SELECT play_area, COALESCE(area_radius_m, 0) AS r FROM games WHERE id = $1),
     ib AS (SELECT ST_Buffer(play_area, -(r * 0.4 / 111320.0)) AS inner_area FROM g),
     pt AS (
       SELECT CASE
         WHEN inner_area IS NOT NULL AND NOT ST_IsEmpty(inner_area)
           THEN (SELECT (ST_Dump(ST_GeneratePoints(inner_area, 1))).geom)
         ELSE (SELECT ST_Centroid(play_area) FROM g)
       END AS geom
       FROM ib
     )
     SELECT ST_X(geom) AS lng, ST_Y(geom) AS lat FROM pt`,
    [gameId],
  );
  if (!center) return;

  await query(
    'UPDATE games SET zone_shrink_center = ST_SetSRID(ST_MakePoint($2, $3), 4326) WHERE id = $1',
    [gameId, center.lng, center.lat],
  );

  getIO().to(`game:${gameId}`).emit('zone:config', {
    enabled: true,
    center: { lat: center.lat, lng: center.lng },
    round_duration_s: game.round_duration_s,
    phases: SHRINK_PHASES,
    first_start_frac: SHRINK_FIRST_START,
    last_end_frac: SHRINK_LAST_END,
    hold_ratio: SHRINK_HOLD_RATIO,
    final_factor: computeFinalFactor(game.area_radius_m),
  });
}

// Players currently uploading a photo (intent received, upload not yet complete)
// Key: `${gameId}:${playerId}`, Value: timestamp of intent
const uploadingPlayers = new Map<string, number>();

export function setPhotoIntent(gameId: string, playerId: string) {
  uploadingPlayers.set(`${gameId}:${playerId}`, Date.now());
}

export function clearPhotoIntent(gameId: string, playerId: string) {
  uploadingPlayers.delete(`${gameId}:${playerId}`);
}

function hasPhotoIntent(gameId: string, playerId: string): boolean {
  const key = `${gameId}:${playerId}`;
  const ts = uploadingPlayers.get(key);
  if (!ts) return false;
  // Intent expires after 30s (safety net if upload never completes)
  if (Date.now() - ts > 30_000) {
    uploadingPlayers.delete(key);
    return false;
  }
  return true;
}

export function startGameTimers(gameId: string) {
  stopGameTimers(gameId);

  // Photo round interval
  scheduleNextPhotoRound(gameId);

  // Game end timer + zone damage ticker
  startGameClock(gameId);
}

export function stopGameTimers(gameId: string) {
  const gt = gameTimers.get(gameId);
  if (gt) clearInterval(gt);
  gameTimers.delete(gameId);

  const pt = photoTimers.get(gameId);
  if (pt) clearTimeout(pt);
  photoTimers.delete(gameId);

  tickInProgress.delete(gameId);
  lastZonePhaseState.delete(gameId);
}

/**
 * Central game end — all 3 end paths (timer, capture, zone) call this.
 * Builds full result payload and emits game:finished with everything the client needs.
 */
export async function endGame(gameId: string, winnerRole: 'hunter' | 'hunted') {
  stopGameTimers(gameId);

  // Clean up pending (unconfirmed) captures before finishing
  await query(
    "DELETE FROM captures WHERE game_id = $1 AND confirmed_at IS NULL",
    [gameId],
  );

  await query(
    "UPDATE games SET status = 'finished', ended_at = now(), winner_role = $1 WHERE id = $2",
    [winnerRole, gameId],
  );

  // Build full result payload
  const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
  if (!game) return;

  const players = await query<{
    id: string; display_name: string; role: string;
    is_master: boolean; hp: number; is_captured: boolean; status: string;
  }>(
    `SELECT id, display_name, role, is_master, hp, is_captured, status
     FROM players WHERE game_id = $1
     ORDER BY role, display_name`,
    [gameId],
  );

  const photoCounts = await query<{ player_id: string; cnt: string }>(
    `SELECT p.player_id, count(*) as cnt
     FROM photos p
     JOIN photo_rounds pr ON p.round_id = pr.id
     WHERE pr.game_id = $1
     GROUP BY p.player_id`,
    [gameId],
  );
  const photoCountMap: Record<string, number> = {};
  for (const pc of photoCounts) photoCountMap[pc.player_id] = parseInt(pc.cnt, 10);

  const durationS = game.started_at && game.ended_at
    ? Math.round((new Date(game.ended_at as any).getTime() - new Date(game.started_at as any).getTime()) / 1000)
    : null;

  const roundInfo = await queryOne<{ total_rounds: string }>(
    'SELECT count(*) as total_rounds FROM photo_rounds WHERE game_id = $1',
    [gameId],
  );

  // Distance traveled per player
  const distances = await query<{ player_id: string; distance_m: number }>(
    `SELECT player_id,
            ROUND(ST_Length(
              ST_MakeLine(position ORDER BY recorded_at)::geography
            ))::int as distance_m
     FROM location_log
     WHERE player_id = ANY($1::uuid[])
     GROUP BY player_id
     HAVING count(*) >= 2`,
    [players.map(p => p.id)],
  );
  const distanceMap: Record<string, number> = {};
  for (const d of distances) distanceMap[d.player_id] = d.distance_m;

  const resultPayload = {
    winner_role: winnerRole,
    game: {
      name: game.name,
      winner_role: winnerRole,
      duration_s: durationS,
      area_radius_m: game.area_radius_m,
      total_rounds: parseInt(roundInfo?.total_rounds || '0', 10),
      started_at: game.started_at,
      ended_at: game.ended_at,
    },
    players: players.map(p => ({
      ...p,
      photo_count: photoCountMap[p.id] ?? 0,
      distance_m: distanceMap[p.id] ?? 0,
    })),
  };

  const io = getIO();
  io.to(`game:${gameId}`).emit('game:finished', resultPayload);

  // Persist per-player stats for future user profiles / achievements
  const photoMissCounts = await query<{ player_id: string; cnt: string }>(
    `SELECT pm.player_id, count(*) as cnt
     FROM photo_misses pm
     JOIN photo_rounds pr ON pm.round_id = pr.id
     WHERE pr.game_id = $1
     GROUP BY pm.player_id`,
    [gameId],
  );
  const missMap: Record<string, number> = {};
  for (const m of photoMissCounts) missMap[m.player_id] = parseInt(m.cnt, 10);

  const captureCounts = await query<{ hunter_id: string; cnt: string }>(
    `SELECT hunter_id, count(*) as cnt
     FROM captures WHERE game_id = $1 AND confirmed_at IS NOT NULL
     GROUP BY hunter_id`,
    [gameId],
  );
  const captureMap: Record<string, number> = {};
  for (const c of captureCounts) captureMap[c.hunter_id] = parseInt(c.cnt, 10);

  const pingCounts = await query<{ hunter_id: string; cnt: string }>(
    `SELECT hunter_id, count(*) as cnt FROM ping_events WHERE game_id = $1 GROUP BY hunter_id`,
    [gameId],
  );
  const pingMap: Record<string, number> = {};
  for (const p of pingCounts) pingMap[p.hunter_id] = parseInt(p.cnt, 10);

  for (const p of players) {
    const dist = distanceMap[p.id] ?? 0;
    const dur = durationS ?? 0;
    const steps = Math.round(dist * 1.3);
    const distKcal = (dist / 1000) * 60;
    const timeKcal = dur ? (dur / 3600) * 80 : 0;
    const kcal = Math.round(Math.max(distKcal, timeKcal));
    const avgSpeed = dur > 0 ? parseFloat(((dist / 1000) / (dur / 3600)).toFixed(1)) : 0;

    let result: string;
    if (p.status === 'left') result = 'left';
    else if (p.status === 'eliminated') result = 'eliminated';
    else if (p.is_captured) result = 'captured';
    else result = 'survived';

    const won = (p.role === winnerRole);

    const inserted = await query<{ id: string }>(
      `INSERT INTO player_stats
        (game_id, player_id, user_id, display_name, role, result, won,
         distance_m, steps, kcal, avg_speed_kmh, duration_s,
         hp_remaining, photo_count, photo_misses, pings_used, captures_made)
       VALUES ($1,$2, (SELECT user_id FROM players WHERE id = $2), $3,$4,$5,$6,
               $7,$8,$9,$10,$11, $12,$13,$14,$15,$16)
       ON CONFLICT (game_id, player_id) DO NOTHING
       RETURNING id`,
      [
        gameId, p.id, p.display_name, p.role, result, won,
        dist, steps, kcal, avgSpeed, dur,
        p.hp, photoCountMap[p.id] ?? 0, missMap[p.id] ?? 0,
        pingMap[p.id] ?? 0, captureMap[p.id] ?? 0,
      ],
    );

    // Bump the linked account's lifetime aggregates. RETURNING-guarded so a
    // double endGame() can't double-count; WHERE id = (NULL) is a no-op for guests.
    if (inserted.length > 0) {
      await query(
        `UPDATE users SET
           games_played      = games_played + 1,
           games_won         = games_won + $2,
           total_distance_m  = total_distance_m + $3,
           total_captures    = total_captures + $4,
           total_photos      = total_photos + $5,
           total_play_time_s = total_play_time_s + $6
         WHERE id = (SELECT user_id FROM players WHERE id = $1)`,
        [p.id, won ? 1 : 0, dist, captureMap[p.id] ?? 0, photoCountMap[p.id] ?? 0, dur],
      );
    }
  }

  await query(
    `INSERT INTO game_events (game_id, event_type, payload)
     VALUES ($1, $2, $3)`,
    [gameId, 'game_finished', JSON.stringify({ winner_role: winnerRole, duration_s: durationS })],
  );
}

async function scheduleNextPhotoRound(gameId: string) {
  const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
  if (!game || game.status !== 'active') return;

  const io = getIO();

  // Get current round number
  const lastRound = await queryOne<{ round_number: number }>(
    'SELECT round_number FROM photo_rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1',
    [gameId],
  );
  const nextNumber = (lastRound?.round_number ?? 0) + 1;

  // Schedule next photo round after interval
  const timer = setTimeout(async () => {
    // Re-check game is still active
    const currentGame = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
    if (!currentGame || currentGame.status !== 'active') return;

    const opensAt = new Date();
    const deadline = new Date(opensAt.getTime() + currentGame.photo_window_s * 1000);

    // Create photo round
    await query(
      `INSERT INTO photo_rounds (game_id, round_number, opens_at, deadline)
       VALUES ($1, $2, $3, $4)`,
      [gameId, nextNumber, opensAt, deadline],
    );

    // Notify all players
    io.to(`game:${gameId}`).emit('photo:round_start', {
      round_number: nextNumber,
      deadline: deadline.toISOString(),
      window_s: currentGame.photo_window_s,
    });

    // Notify hunted specifically
    io.to(`game:${gameId}:hunted`).emit('photo:upload_now', {
      round_number: nextNumber,
      deadline: deadline.toISOString(),
      window_s: currentGame.photo_window_s,
    });

    // Schedule miss check after window closes
    setTimeout(async () => {
      await checkPhotoMisses(gameId, nextNumber);
    }, currentGame.photo_window_s * 1000 + 1000); // +1s grace

    // Schedule next round
    scheduleNextPhotoRound(gameId);
  }, game.photo_interval_s * 1000);

  photoTimers.set(gameId, timer);
}

async function checkPhotoMisses(gameId: string, roundNumber: number) {
  const io = getIO();

  const round = await queryOne<{ id: string }>(
    'SELECT id FROM photo_rounds WHERE game_id = $1 AND round_number = $2',
    [gameId, roundNumber],
  );
  if (!round) return;

  // Find hunted players who didn't upload (only active/disconnected, not left)
  const missedPlayers = await query<{ id: string; display_name: string; lng: number; lat: number }>(
    `SELECT p.id, p.display_name,
            ST_X(p.current_position) as lng, ST_Y(p.current_position) as lat
     FROM players p
     WHERE p.game_id = $1
       AND p.role = 'hunted'
       AND p.is_captured = false
       AND p.status IN ('active','disconnected')
       AND p.current_position IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM photos ph WHERE ph.round_id = $2 AND ph.player_id = p.id
       )`,
    [gameId, round.id],
  );

  // Filter out players who have signaled photo intent (upload in progress)
  const actuallyMissed = missedPlayers.filter(p => !hasPhotoIntent(gameId, p.id));

  if (actuallyMissed.length === 0) return;

  const revealUntil = new Date(Date.now() + 5000); // 5 seconds

  for (const missed of actuallyMissed) {
    // Record the miss
    await query(
      `INSERT INTO photo_misses (round_id, player_id, revealed_position, reveal_until)
       VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $5)
       ON CONFLICT (round_id, player_id) DO NOTHING`,
      [round.id, missed.id, missed.lng, missed.lat, revealUntil],
    );
  }

  // Reveal positions to hunters for 5 seconds
  io.to(`game:${gameId}:hunter`).emit('photo:missed_reveal', {
    players: actuallyMissed.map(p => ({
      player_id: p.id,
      player_name: p.display_name,
      lat: p.lat,
      lng: p.lng,
    })),
    reveal_until: revealUntil.toISOString(),
    duration_s: 5,
  });

  // Warn the hunted players who missed
  for (const missed of actuallyMissed) {
    io.to(`game:${gameId}:hunted`).emit('photo:missed_warning', {
      player_id: missed.id,
      message: `${missed.display_name} hat kein Foto geschickt! Position wurde für 5 Sek enthüllt.`,
    });
  }
}

function startGameClock(gameId: string) {
  // Tick every 2 seconds for zone damage + game time check
  const interval = setInterval(async () => {
    // Guard: skip if previous tick still running (slow DB)
    if (tickInProgress.has(gameId)) return;
    tickInProgress.add(gameId);
    try {
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
    if (!game || game.status !== 'active') {
      clearInterval(interval);
      gameTimers.delete(gameId);
      tickInProgress.delete(gameId);
      return;
    }

    // Check game time
    const elapsed = game.started_at ? (Date.now() - game.started_at.getTime()) / 1000 : 0;
    if (game.started_at && elapsed >= game.round_duration_s) {
      // Time's up - hunted who survived win
      await endGame(gameId, 'hunted');
      return;
    }

    const io = getIO();

    // Shrinking zone: recompute the authoritative current_zone for this tick.
    let zoneGeoJson: any = null;
    let zonePhase: { phase: number; state: string; next_shrink_in_s: number | null } | null = null;
    if (game.zone_shrink_enabled && game.zone_shrink_center) {
      const finalFactor = computeFinalFactor(game.area_radius_m);
      const zs = zoneStateAt(elapsed, game.round_duration_s, finalFactor);
      const updated = await queryOne<{ zone: any }>(
        `UPDATE games
           SET current_zone = ST_Scale(play_area, ST_MakePoint($2, $2), zone_shrink_center)
         WHERE id = $1
         RETURNING ST_AsGeoJSON(current_zone)::json AS zone`,
        [gameId, zs.factor],
      );
      zoneGeoJson = updated?.zone ?? null;
      zonePhase = { phase: zs.phase, state: zs.state, next_shrink_in_s: zs.next_shrink_in_s };

      // Emit zone:phase on state change (e.g. holding -> shrinking) so clients can react
      const prevState = lastZonePhaseState.get(gameId);
      if (prevState !== zs.state) {
        lastZonePhaseState.set(gameId, zs.state);
        if (prevState !== undefined) {
          io.to(`game:${gameId}`).emit('zone:phase', { phase: zs.phase, state: zs.state });
        }
      }
    }

    // Admin heartbeat — emit to spectators every tick (2s)
    const timeRemaining = Math.max(0, game.round_duration_s - elapsed);
    const currentRound = await queryOne<{ round_number: number; deadline: string }>(
      'SELECT round_number, deadline FROM photo_rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1',
      [gameId],
    );
    const onlineCnt = await queryOne<{ cnt: string }>(
      "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND is_online = true AND status != 'left'",
      [gameId],
    );
    const capturedCnt = await queryOne<{ cnt: string }>(
      "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND is_captured = true AND status != 'left'",
      [gameId],
    );
    io.to(`game:${gameId}`).emit('admin:heartbeat', {
      time_remaining_s: Math.round(timeRemaining),
      current_round: currentRound?.round_number ?? 0,
      round_deadline: currentRound?.deadline ?? null,
      online_count: parseInt(onlineCnt?.cnt || '0', 10),
      captured_count: parseInt(capturedCnt?.cnt || '0', 10),
      zone: zoneGeoJson,
      zone_phase: zonePhase,
    });

    // Zone damage: reduce HP for players outside the active zone (only active/disconnected).
    // current_zone shrinks when enabled; falls back to play_area otherwise.
    const outsidePlayers = await query<{ id: string; hp: number; role: string }>(
      `SELECT p.id, p.hp, p.role FROM players p
       JOIN games g ON p.game_id = g.id
       WHERE p.game_id = $1
         AND p.is_captured = false
         AND p.status IN ('active','disconnected')
         AND p.current_position IS NOT NULL
         AND NOT ST_Contains(COALESCE(g.current_zone, g.play_area), p.current_position)`,
      [gameId],
    );
    const damage = game.zone_damage_per_s * 2; // 2 second tick interval

    for (const player of outsidePlayers) {
      const newHp = Math.max(0, player.hp - damage);
      await query('UPDATE players SET hp = $1 WHERE id = $2', [newHp, player.id]);

      io.to(`game:${gameId}`).emit('player:hp_update', {
        player_id: player.id,
        hp: newHp,
      });

      if (newHp <= 0) {
        // Player eliminated by zone
        await query("UPDATE players SET is_captured = true, status = 'eliminated' WHERE id = $1", [player.id]);
        io.to(`game:${gameId}`).emit('player:eliminated', {
          player_id: player.id,
          reason: 'zone_damage',
        });

        // Check if all hunted eliminated
        if (player.role === 'hunted') {
          const remaining = await queryOne<{ cnt: string }>(
            "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunted' AND is_captured = false AND status != 'left'",
            [gameId],
          );
          if (parseInt(remaining?.cnt || '0', 10) === 0) {
            await endGame(gameId, 'hunter');
            return;
          }
        }

        // Check if all hunters eliminated
        if (player.role === 'hunter') {
          const remaining = await queryOne<{ cnt: string }>(
            "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunter' AND status NOT IN ('eliminated','left')",
            [gameId],
          );
          if (parseInt(remaining?.cnt || '0', 10) === 0) {
            await endGame(gameId, 'hunted');
            return;
          }
        }
      }
    }
    } finally {
      tickInProgress.delete(gameId);
    }
  }, 2000);

  gameTimers.set(gameId, interval);
}
