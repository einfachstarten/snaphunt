#!/usr/bin/env node
/**
 * Snaphunt Game Retro — Post-Game Analysis Tool
 *
 * Analyzes finished games for anomalies, bugs, and gameplay issues.
 * Run: node retro.js              → analyze all recent games
 *      node retro.js <game_id>    → analyze specific game
 *      node retro.js --last       → analyze most recent game
 *      node retro.js --all        → analyze all finished games
 *
 * Output: Structured report with findings categorized by severity.
 */
const { Client } = require('pg');

const DB_URL = process.env.DATABASE_URL || 'postgresql://snaphunt:snaphunt@localhost:5432/snaphunt';
const WARN = '\x1b[33m⚠\x1b[0m';
const BUG  = '\x1b[31m✗\x1b[0m';
const OK   = '\x1b[32m✓\x1b[0m';
const INFO = '\x1b[36m→\x1b[0m';
const HEAD = '\x1b[1m';
const RST  = '\x1b[0m';

const findings = [];

function addFinding(severity, category, message, detail = '') {
  findings.push({ severity, category, message, detail });
}

async function run() {
  const client = new Client({ connectionString: DB_URL });
  await client.connect();

  // Determine which games to analyze
  const arg = process.argv[2];
  let gameFilter;
  if (arg === '--all') {
    gameFilter = "status = 'finished'";
  } else if (arg === '--last') {
    gameFilter = "status = 'finished' ORDER BY ended_at DESC LIMIT 1";
  } else if (arg && !arg.startsWith('-')) {
    gameFilter = `id = '${arg.replace(/'/g, '')}'`;
  } else {
    // Default: last 5 non-test games
    gameFilter = "status = 'finished' AND name NOT LIKE 'TEST-%' AND name NOT LIKE 'DEV-TEST-%' ORDER BY ended_at DESC LIMIT 5";
  }

  const games = await client.query(`SELECT * FROM games WHERE ${gameFilter}`);
  if (games.rows.length === 0) {
    console.log('Keine fertigen Spiele gefunden.');
    await client.end();
    return;
  }

  console.log(`\n${HEAD}SNAPHUNT GAME RETRO${RST} — ${games.rows.length} Spiel(e)\n`);

  for (const game of games.rows) {
    findings.length = 0;
    await analyzeGame(client, game);
    printReport(game);
  }

  // Summary
  console.log(`\n${HEAD}═══ GESAMTÜBERSICHT ═══${RST}\n`);
  await printGlobalStats(client);

  await client.end();
}

async function analyzeGame(client, game) {
  const gid = game.id;
  const durationS = game.started_at && game.ended_at
    ? Math.round((new Date(game.ended_at).getTime() - new Date(game.started_at).getTime()) / 1000)
    : null;

  // ── Players ──
  const players = (await client.query(
    `SELECT p.*,
            (SELECT count(*) FROM location_log WHERE player_id = p.id) as gps_count,
            (SELECT count(*) FROM photos ph JOIN photo_rounds pr ON ph.round_id = pr.id WHERE pr.game_id = $1 AND ph.player_id = p.id) as photo_count,
            (SELECT count(*) FROM photo_misses pm JOIN photo_rounds pr ON pm.round_id = pr.id WHERE pr.game_id = $1 AND pm.player_id = p.id) as miss_count,
            (SELECT ROUND(ST_Length(ST_MakeLine(position ORDER BY recorded_at)::geography))::int FROM location_log WHERE player_id = p.id HAVING count(*) >= 2) as distance_m
     FROM players p WHERE p.game_id = $1 ORDER BY p.role, p.display_name`,
    [gid]
  )).rows;

  const hunters = players.filter(p => p.role === 'hunter');
  const hunted = players.filter(p => p.role === 'hunted');

  // ── 1. Game Duration ──
  if (durationS !== null) {
    if (durationS < 30) {
      addFinding('bug', 'Duration', `Spiel dauerte nur ${durationS}s`, 'Möglicherweise sofort beendet oder Crash');
    } else if (durationS < 120 && game.round_duration_s >= 600) {
      addFinding('warn', 'Duration', `Spiel sehr kurz (${Math.round(durationS/60)} min bei ${game.round_duration_s/60} min Limit)`, 'Schneller Catch oder frühes Ende');
    }
    const usedPct = Math.round((durationS / game.round_duration_s) * 100);
    if (usedPct > 95 && game.winner_role === 'hunted') {
      addFinding('info', 'Duration', `Spiel lief bis zum Timer-Ende (${usedPct}%)`, 'Timer-Win für Hunted');
    }
  } else {
    addFinding('bug', 'Duration', 'Keine Spieldauer berechenbar', 'started_at oder ended_at fehlt');
  }

  // ── 2. Player Issues ──
  for (const p of players) {
    // Disconnected/Left
    if (p.status === 'disconnected') {
      addFinding('warn', 'Player', `${p.display_name} (${p.role}) war am Ende disconnected`, 'App geschlossen oder Verbindungsproblem');
    }
    if (p.status === 'left') {
      addFinding('warn', 'Player', `${p.display_name} (${p.role}) hat das Spiel verlassen`, '');
    }

    // Zero GPS
    const gpsCount = parseInt(p.gps_count);
    if (gpsCount === 0) {
      addFinding('bug', 'GPS', `${p.display_name} hat 0 GPS-Punkte im Log`, 'Location tracking hat nicht funktioniert oder Spieler war nur kurz drin');
    } else if (gpsCount < 5 && durationS > 120) {
      addFinding('warn', 'GPS', `${p.display_name} hat nur ${gpsCount} GPS-Punkte (Spiel: ${Math.round(durationS/60)} min)`, 'GPS-Probleme oder App im Hintergrund');
    }

    // Distance plausibility
    const dist = parseInt(p.distance_m) || 0;
    if (dist > 0 && durationS > 60) {
      const speedKmh = (dist / 1000) / (durationS / 3600);
      if (speedKmh > 20) {
        addFinding('warn', 'GPS', `${p.display_name} Durchschnitts-Speed ${speedKmh.toFixed(1)} km/h`, 'GPS-Sprünge oder Fahrzeug?');
      }
    }

    // HP anomaly
    if (p.hp < 100 && p.hp > 0 && !p.is_captured && p.status !== 'eliminated') {
      addFinding('info', 'Zone', `${p.display_name} hat ${Math.round(p.hp)} HP (Zone-Schaden genommen)`, '');
    }
  }

  // ── 3. Team Balance ──
  const activeHunters = hunters.filter(p => p.status !== 'left').length;
  const activeHunted = hunted.filter(p => p.status !== 'left').length;
  if (activeHunters === 0) {
    addFinding('bug', 'Balance', 'Kein aktiver Hunter im Spiel', '');
  }
  if (activeHunted === 0 && game.winner_role !== 'hunter') {
    addFinding('bug', 'Balance', 'Kein aktiver Hunted aber Hunted hat nicht verloren', '');
  }
  if (activeHunters > activeHunted * 3) {
    addFinding('warn', 'Balance', `Unbalanced: ${activeHunters} Hunter vs ${activeHunted} Hunted`, '');
  }

  // ── 4. Photo Rounds ──
  const rounds = (await client.query(
    'SELECT count(*) as cnt FROM photo_rounds WHERE game_id = $1', [gid]
  )).rows[0];
  const totalRounds = parseInt(rounds.cnt);

  for (const p of hunted) {
    if (p.status === 'left') continue;
    const photoCount = parseInt(p.photo_count);
    const missCount = parseInt(p.miss_count);
    if (totalRounds > 0 && photoCount === 0 && missCount === 0) {
      addFinding('bug', 'Photos', `${p.display_name} hat 0 Fotos und 0 Misses bei ${totalRounds} Runden`, 'Photo-System hat für diesen Spieler nicht funktioniert');
    }
    if (totalRounds > 2 && missCount > totalRounds * 0.5) {
      addFinding('warn', 'Photos', `${p.display_name} hat ${missCount}/${totalRounds} Foto-Runden verpasst`, 'App im Hintergrund? Push-Benachrichtigungen?');
    }
  }

  // ── 5. Captures ──
  const captures = (await client.query(
    `SELECT c.*, h.display_name as hunter_name, t.display_name as hunted_name
     FROM captures c
     JOIN players h ON c.hunter_id = h.id
     JOIN players t ON c.hunted_id = t.id
     WHERE c.game_id = $1 ORDER BY c.created_at`,
    [gid]
  )).rows;

  // Pending (unconfirmed) captures
  const pending = captures.filter(c => !c.confirmed_at);
  if (pending.length > 0) {
    for (const c of pending) {
      addFinding('warn', 'Capture', `Offene Capture: ${c.hunter_name} → ${c.hunted_name} (nie bestätigt/abgelehnt)`, 'Hunted hat Popup nicht gesehen oder ignoriert');
    }
  }

  // Capture timing
  for (const c of captures.filter(c => c.confirmed_at)) {
    const requestTime = new Date(c.created_at).getTime();
    const confirmTime = new Date(c.confirmed_at).getTime();
    const delaySec = (confirmTime - requestTime) / 1000;
    if (delaySec > 30) {
      addFinding('warn', 'Capture', `Capture ${c.hunter_name}→${c.hunted_name} dauerte ${Math.round(delaySec)}s bis Bestätigung`, 'Langsame Reaktion oder Popup-Problem');
    }
  }

  // ── 6. Win Condition Plausibility ──
  if (game.winner_role === 'hunter') {
    const uncapturedHunted = hunted.filter(p => !p.is_captured && p.status !== 'left' && p.status !== 'eliminated');
    if (uncapturedHunted.length > 0) {
      addFinding('bug', 'WinCondition', `Hunter gewonnen aber ${uncapturedHunted.length} Hunted nicht gefangen/eliminiert`, uncapturedHunted.map(p => p.display_name).join(', '));
    }
  }

  if (game.winner_role === 'hunted') {
    const allCaptured = hunted.every(p => p.is_captured || p.status === 'left' || p.status === 'eliminated');
    if (allCaptured && hunted.filter(p => p.status !== 'left').length > 0) {
      addFinding('bug', 'WinCondition', 'Hunted gewonnen aber alle Hunted sind captured/eliminated', '');
    }
  }

  // ── 7. Game Events anomalies ──
  const events = (await client.query(
    `SELECT event_type, count(*) as cnt FROM game_events WHERE game_id = $1 GROUP BY event_type`,
    [gid]
  )).rows;
  const eventMap = {};
  for (const e of events) eventMap[e.event_type] = parseInt(e.cnt);

  if ((eventMap['game_finished'] || 0) > 1) {
    addFinding('bug', 'Events', `game_finished Event ${eventMap['game_finished']}x ausgelöst`, 'Race Condition in endGame()');
  }

  // ── 8. Start Positions ──
  const startPositions = (await client.query(
    `SELECT display_name, role,
            ST_Y(start_position) as lat, ST_X(start_position) as lng,
            ST_Y(current_position) as cur_lat, ST_X(current_position) as cur_lng
     FROM players WHERE game_id = $1 AND start_position IS NOT NULL AND status != 'left'`,
    [gid]
  )).rows;

  // Check hunter vs hunted start distance
  const hunterStarts = startPositions.filter(p => p.role === 'hunter');
  const huntedStarts = startPositions.filter(p => p.role === 'hunted');
  if (hunterStarts.length > 0 && huntedStarts.length > 0) {
    const h = hunterStarts[0], hu = huntedStarts[0];
    if (h.lat && hu.lat) {
      const dist = haversineDist(h.lat, h.lng, hu.lat, hu.lng);
      if (dist < 200) {
        addFinding('warn', 'StartPos', `Startpunkte nur ${Math.round(dist)}m auseinander (Soll: ≥300m)`, '');
      }
      if (dist > 1000) {
        addFinding('bug', 'StartPos', `Startpunkte ${Math.round(dist)}m auseinander (viel zu weit)`, 'Anchor-Problem bei Startposition-Berechnung');
      }
    }
  }

  // ── 9. Player Stats persistence ──
  const statsCount = (await client.query(
    'SELECT count(*) as cnt FROM player_stats WHERE game_id = $1', [gid]
  )).rows[0];
  const playerCount = players.filter(p => p.status !== 'left').length;
  if (parseInt(statsCount.cnt) === 0 && durationS > 30) {
    addFinding('warn', 'Stats', 'Keine player_stats persistiert', 'endGame() hat Stats nicht geschrieben (älteres Spiel?)');
  } else if (parseInt(statsCount.cnt) < playerCount && parseInt(statsCount.cnt) > 0) {
    addFinding('warn', 'Stats', `Nur ${statsCount.cnt}/${playerCount} player_stats geschrieben`, '');
  }

  // ── 10. Location logging after game end ──
  if (game.ended_at) {
    const postGameLocs = (await client.query(
      `SELECT count(*) as cnt FROM location_log
       WHERE player_id = ANY(SELECT id FROM players WHERE game_id = $1)
         AND recorded_at > $2`,
      [gid, game.ended_at]
    )).rows[0];
    if (parseInt(postGameLocs.cnt) > 5) {
      addFinding('warn', 'GPS', `${postGameLocs.cnt} GPS-Einträge NACH Spielende`, 'Location tracking wurde nicht gestoppt');
    }
  }
}

function printReport(game) {
  const durationS = game.started_at && game.ended_at
    ? Math.round((new Date(game.ended_at).getTime() - new Date(game.started_at).getTime()) / 1000)
    : null;
  const durStr = durationS ? `${Math.floor(durationS/60)}:${(durationS%60).toString().padStart(2,'0')}` : '?';

  console.log(`${HEAD}═══ ${game.name} ═══${RST}`);
  console.log(`  ID: ${game.id}`);
  console.log(`  Dauer: ${durStr} | Winner: ${game.winner_role || '?'} | Ended: ${game.ended_at ? new Date(game.ended_at).toLocaleString('de-DE') : '?'}`);

  const bugs = findings.filter(f => f.severity === 'bug');
  const warns = findings.filter(f => f.severity === 'warn');
  const infos = findings.filter(f => f.severity === 'info');

  if (findings.length === 0) {
    console.log(`  ${OK} Keine Auffälligkeiten\n`);
    return;
  }

  if (bugs.length > 0) {
    console.log(`\n  ${BUG} BUGS (${bugs.length}):`);
    for (const f of bugs) {
      console.log(`    ${BUG} [${f.category}] ${f.message}`);
      if (f.detail) console.log(`      ${f.detail}`);
    }
  }
  if (warns.length > 0) {
    console.log(`\n  ${WARN} WARNINGS (${warns.length}):`);
    for (const f of warns) {
      console.log(`    ${WARN} [${f.category}] ${f.message}`);
      if (f.detail) console.log(`      ${f.detail}`);
    }
  }
  if (infos.length > 0) {
    console.log(`\n  ${INFO} INFO (${infos.length}):`);
    for (const f of infos) {
      console.log(`    ${INFO} [${f.category}] ${f.message}`);
    }
  }
  console.log('');
}

async function printGlobalStats(client) {
  const stats = (await client.query(`
    SELECT
      count(*) as total_games,
      count(*) FILTER (WHERE winner_role = 'hunter') as hunter_wins,
      count(*) FILTER (WHERE winner_role = 'hunted') as hunted_wins,
      ROUND(AVG(EXTRACT(EPOCH FROM (ended_at - started_at))))::int as avg_duration_s,
      MIN(EXTRACT(EPOCH FROM (ended_at - started_at)))::int as min_duration_s,
      MAX(EXTRACT(EPOCH FROM (ended_at - started_at)))::int as max_duration_s
    FROM games WHERE status = 'finished'
      AND name NOT LIKE 'TEST-%' AND name NOT LIKE 'DEV-TEST-%'
  `)).rows[0];

  const playerStats = (await client.query(`
    SELECT
      count(DISTINCT p.id) as total_players,
      count(*) FILTER (WHERE p.status = 'disconnected') as disconnected,
      count(*) FILTER (WHERE p.status = 'left') as left_game,
      ROUND(AVG(NULLIF((SELECT count(*) FROM location_log WHERE player_id = p.id), 0)))::int as avg_gps_points
    FROM players p JOIN games g ON p.game_id = g.id
    WHERE g.status = 'finished' AND g.name NOT LIKE 'TEST-%' AND g.name NOT LIKE 'DEV-TEST-%'
  `)).rows[0];

  console.log(`  Spiele gesamt: ${stats.total_games} (Hunter ${stats.hunter_wins} / Hunted ${stats.hunted_wins})`);
  if (stats.avg_duration_s) {
    console.log(`  Dauer: Ø ${Math.round(stats.avg_duration_s/60)} min | Min ${Math.round((stats.min_duration_s||0)/60)} min | Max ${Math.round((stats.max_duration_s||0)/60)} min`);
  }
  console.log(`  Spieler gesamt: ${playerStats.total_players} | Disconnected: ${playerStats.disconnected} | Left: ${playerStats.left_game}`);
  if (playerStats.avg_gps_points) console.log(`  GPS-Punkte/Spieler: Ø ${playerStats.avg_gps_points}`);

  // Pending captures globally
  const pendingCaptures = (await client.query(
    `SELECT count(*) as cnt FROM captures WHERE confirmed_at IS NULL`
  )).rows[0];
  if (parseInt(pendingCaptures.cnt) > 0) {
    console.log(`  ${WARN} ${pendingCaptures.cnt} offene Captures (nie bestätigt) in der DB`);
  }

  console.log('');
}

function haversineDist(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

run().catch(err => { console.error('Retro crashed:', err); process.exit(1); });
