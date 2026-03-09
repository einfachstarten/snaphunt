import { query, queryOne } from '../db/pool.js';
import { getIO } from '../plugins/socket.js';
import type { DbGame } from '../types/index.js';

// Active game timers
const gameTimers = new Map<string, NodeJS.Timeout>();
const photoTimers = new Map<string, NodeJS.Timeout>();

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

  // Find hunted players who didn't upload
  const missedPlayers = await query<{ id: string; display_name: string; lng: number; lat: number }>(
    `SELECT p.id, p.display_name,
            ST_X(p.current_position) as lng, ST_Y(p.current_position) as lat
     FROM players p
     WHERE p.game_id = $1
       AND p.role = 'hunted'
       AND p.is_captured = false
       AND p.current_position IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM photos ph WHERE ph.round_id = $2 AND ph.player_id = p.id
       )`,
    [gameId, round.id],
  );

  if (missedPlayers.length === 0) return;

  const revealUntil = new Date(Date.now() + 5000); // 5 seconds

  for (const missed of missedPlayers) {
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
    players: missedPlayers.map(p => ({
      player_id: p.id,
      player_name: p.display_name,
      lat: p.lat,
      lng: p.lng,
    })),
    reveal_until: revealUntil.toISOString(),
    duration_s: 5,
  });

  // Warn the hunted players who missed
  for (const missed of missedPlayers) {
    io.to(`game:${gameId}:hunted`).emit('photo:missed_warning', {
      player_id: missed.id,
      message: `${missed.display_name} hat kein Foto geschickt! Position wurde für 5 Sek enthüllt.`,
    });
  }
}

function startGameClock(gameId: string) {
  // Tick every 2 seconds for zone damage + game time check
  const interval = setInterval(async () => {
    const game = await queryOne<DbGame>('SELECT * FROM games WHERE id = $1', [gameId]);
    if (!game || game.status !== 'active') {
      clearInterval(interval);
      gameTimers.delete(gameId);
      return;
    }

    // Check game time
    if (game.started_at) {
      const elapsed = (Date.now() - game.started_at.getTime()) / 1000;
      if (elapsed >= game.round_duration_s) {
        // Time's up - hunted who survived win
        await query(
          "UPDATE games SET status = 'finished', ended_at = now(), winner_role = 'hunted' WHERE id = $1",
          [gameId],
        );
        const io = getIO();
        io.to(`game:${gameId}`).emit('game:finished', { winner_role: 'hunted' });
        stopGameTimers(gameId);
        return;
      }
    }

    // Zone damage: reduce HP for players outside play area
    const outsidePlayers = await query<{ id: string; hp: number }>(
      `SELECT p.id, p.hp FROM players p
       JOIN games g ON p.game_id = g.id
       WHERE p.game_id = $1
         AND p.role != 'master'
         AND p.is_captured = false
         AND p.current_position IS NOT NULL
         AND NOT ST_Contains(g.play_area, p.current_position)`,
      [gameId],
    );

    const io = getIO();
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
        await query('UPDATE players SET is_captured = true WHERE id = $1', [player.id]);
        io.to(`game:${gameId}`).emit('player:eliminated', {
          player_id: player.id,
          reason: 'zone_damage',
        });

        // Check if all hunted eliminated
        const remaining = await queryOne<{ cnt: string }>(
          "SELECT count(*) as cnt FROM players WHERE game_id = $1 AND role = 'hunted' AND is_captured = false",
          [gameId],
        );
        if (parseInt(remaining?.cnt || '0', 10) === 0) {
          await query(
            "UPDATE games SET status = 'finished', ended_at = now(), winner_role = 'hunter' WHERE id = $1",
            [gameId],
          );
          io.to(`game:${gameId}`).emit('game:finished', { winner_role: 'hunter' });
          stopGameTimers(gameId);
          return;
        }
      }
    }
  }, 2000);

  gameTimers.set(gameId, interval);
}
