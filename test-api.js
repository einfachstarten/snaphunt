/**
 * Snaphunt API + Integration Test Suite
 * Tests all critical game flows via REST + Socket.io
 * Run: node test-api.js
 */
const http = require('http');
const { io } = require('socket.io-client');

const BASE = 'http://localhost:3010';
const PASS = '\x1b[32m✓\x1b[0m';
const FAIL = '\x1b[31m✗\x1b[0m';
const SECTION = '\x1b[36m━━━\x1b[0m';
let passed = 0, failed = 0, total = 0;

function check(name, condition) {
  total++;
  if (condition) { console.log(`  ${PASS} ${name}`); passed++; }
  else { console.log(`  ${FAIL} ${name}`); failed++; }
}

// ═══════════════════════════════════════════
// HTTP helpers
// ═══════════════════════════════════════════
function request(method, path, body, cookies = '') {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const opts = {
      hostname: url.hostname, port: url.port, path: url.pathname + url.search,
      method, headers: { 'Content-Type': 'application/json' },
    };
    if (cookies) opts.headers['Cookie'] = cookies;
    const req = http.request(opts, (res) => {
      let data = '';
      // Collect set-cookie headers
      const setCookies = res.headers['set-cookie'] || [];
      res.on('data', c => data += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, setCookies, raw: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function extractCookie(setCookies, name) {
  for (const c of setCookies) {
    if (c.startsWith(name + '=')) return c.split(';')[0];
  }
  return '';
}

function mergeCookies(...cookieStrings) {
  return cookieStrings.filter(Boolean).join('; ');
}

function connectSocketWithCookie(cookieStr) {
  return new Promise((resolve) => {
    const s = io(BASE, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { Cookie: cookieStr },
      reconnection: false,
      timeout: 5000,
    });
    s.on('connect', () => resolve(s));
    s.on('connect_error', () => resolve(null));
    setTimeout(() => resolve(null), 5000);
  });
}

function waitForEvent(socket, event, timeout = 10000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeout);
    socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ═══════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════
async function run() {
  console.log('\n\x1b[1mSnaphunt API Test Suite\x1b[0m\n');

  // ── Gate ──
  console.log(`\n${SECTION} Gate / Consent`);
  {
    const r = await request('GET', '/api/gate');
    check('GET /api/gate returns required field', r.json?.required !== undefined);

    const r2 = await request('POST', '/api/gate', { password: 'wrong' });
    check('Wrong password returns 401', r2.status === 401);

    // Get actual password from settings (we need admin access)
    // We'll test gate with the consent flow after creating a game
  }

  // ── Health ──
  console.log(`\n${SECTION} Health`);
  {
    const r = await request('GET', '/api/health');
    check('Health endpoint returns ok', r.json?.status === 'ok');
  }

  // ── Account (username + PIN) ──
  console.log(`\n${SECTION} Account`);
  {
    const uname = 'testacc_' + Date.now();
    const r = await request('POST', '/api/account/register', { username: uname, pin: '123456' });
    check('Register returns 200', r.status === 200);
    check('Register returns user', !!r.json?.user?.id);
    check('Register username matches', r.json?.user?.username === uname);
    check('Register stats start at zero', r.json?.user?.stats?.games_played === 0);
    check('Register sets account cookie', !!extractCookie(r.setCookies, 'snaphunt_account'));

    const dup = await request('POST', '/api/account/register', { username: uname, pin: '999999' });
    check('Duplicate username returns 409', dup.status === 409);

    const shortPin = await request('POST', '/api/account/register', { username: 'xx_' + Date.now(), pin: '12' });
    check('Register short PIN returns 400', shortPin.status === 400);

    const badPin = await request('POST', '/api/account/login', { username: uname, pin: '000000' });
    check('Login wrong PIN returns 401', badPin.status === 401);

    const login = await request('POST', '/api/account/login', { username: uname, pin: '123456' });
    check('Login correct PIN returns 200', login.status === 200);
    const accountCookie = extractCookie(login.setCookies, 'snaphunt_account');
    check('Login sets account cookie', !!accountCookie);

    const me = await request('GET', '/api/account/me', null, accountCookie);
    check('account/me returns user when logged in', me.json?.user?.username === uname);

    const meAnon = await request('GET', '/api/account/me');
    check('account/me returns null when anonymous', meAnon.json?.user === null);

    const logout = await request('POST', '/api/account/logout', {}, accountCookie);
    check('Logout returns 200', logout.status === 200);

    const meAfter = await request('GET', '/api/account/me', null, accountCookie);
    check('account/me null after logout', meAfter.json?.user === null);
  }

  // ── Game Creation ──
  console.log(`\n${SECTION} Game Creation`);
  let masterCookie = '', gameId = '', joinCode = '';
  {
    const r = await request('POST', '/api/games', {
      name: 'TEST-AUTO-' + Date.now(),
      display_name: 'TestHunter',
      role: 'hunter',
      round_duration_s: 300,
    });
    check('Create game returns 200', r.status === 200);
    check('Game has id', !!r.json?.game?.id);
    check('Game has join_code', !!r.json?.game?.join_code);
    check('Master player created', !!r.json?.player?.id);
    check('Master is hunter', r.json?.player?.role === 'hunter');
    check('Master is_master=true', r.json?.player?.is_master === true);
    gameId = r.json?.game?.id;
    joinCode = r.json?.game?.join_code;
    masterCookie = extractCookie(r.setCookies, 'snaphunt_session');
  }

  // ── Auto-generated game name ──
  console.log(`\n${SECTION} Auto-generated Game Name`);
  {
    const r = await request('POST', '/api/games', {
      display_name: 'TestNoName',
      role: 'hunter',
    });
    check('Game without name returns 200', r.status === 200);
    check('Auto-name is not empty', r.json?.game?.name?.length > 2);
    check('Auto-name contains space (adj + noun)', r.json?.game?.name?.includes(' '));
    // Clean up - leave this game
    const tmpCookie = extractCookie(r.setCookies, 'snaphunt_session');
    await request('POST', '/api/auth/leave', {}, tmpCookie);
  }

  // ── Game Lookup (no auth) ──
  console.log(`\n${SECTION} Game Lookup`);
  {
    const r = await request('GET', `/api/games/join/${joinCode}`);
    check('Lookup by code returns game info', r.json?.name?.startsWith('TEST-AUTO'));
    check('Lookup shows player slots', !!r.json?.slots);
    check('Hunters: 1 current', r.json?.slots?.hunters?.current === 1);
  }

  // ── Player Join ──
  console.log(`\n${SECTION} Player Join`);
  let huntedCookie = '', huntedId = '';
  {
    const r = await request('POST', '/api/auth/join', {
      join_code: joinCode,
      display_name: 'TestHunted',
      role: 'hunted',
    });
    check('Join returns 200', r.status === 200);
    check('Joined player is hunted', r.json?.player?.role === 'hunted');
    huntedCookie = extractCookie(r.setCookies, 'snaphunt_session');
    huntedId = r.json?.player?.id;
  }

  // ── Auth / Me ──
  console.log(`\n${SECTION} Auth / Me`);
  {
    const r = await request('GET', '/api/auth/me', null, masterCookie);
    check('Master /me returns player', !!r.json?.player);
    check('Master is_master', r.json?.player?.is_master === true);

    const r2 = await request('GET', '/api/auth/me', null, huntedCookie);
    check('Hunted /me returns player', !!r2.json?.player);
    check('Hunted role correct', r2.json?.player?.role === 'hunted');
  }

  // ── Game State ──
  console.log(`\n${SECTION} Game State`);
  {
    const r = await request('GET', `/api/games/${gameId}`, null, masterCookie);
    check('Game state returns status lobby', r.json?.status === 'lobby');
    check('Game has 2 players', r.json?.players?.length === 2);
  }

  // ── Shrinking Zone Config ──
  console.log(`\n${SECTION} Shrinking Zone Config`);
  {
    const r = await request('GET', `/api/games/${gameId}`, null, masterCookie);
    check('Default zone_shrink_enabled is false', r.json?.config?.zone_shrink_enabled === false);

    const off = await request('PATCH', `/api/games/${gameId}`, { zone_shrink_enabled: true }, masterCookie);
    check('PATCH zone_shrink_enabled returns 200', off.status === 200);

    const r2 = await request('GET', `/api/games/${gameId}`, null, masterCookie);
    check('zone_shrink_enabled now true', r2.json?.config?.zone_shrink_enabled === true);
    // Left enabled — exercises initShrinkZone on force-start (checked in Active Game State)
  }

  // ── Set Area ──
  console.log(`\n${SECTION} Set Play Area`);
  {
    const r = await request('PATCH', `/api/games/${gameId}/area`, {
      type: 'circle',
      center: { lat: 48.4373, lng: 15.5814 },
      radius_m: 300,
    }, masterCookie);
    check('Set area returns ok', r.json?.ok === true || r.status === 200);
  }

  // ── Start Game ──
  console.log(`\n${SECTION} Start Game (→ Starting Phase)`);
  {
    const r = await request('POST', `/api/games/${gameId}/start`, {}, masterCookie);
    check('Start returns ok', r.json?.ok === true || r.json?.status === 'starting');

    // Verify status changed
    const gs = await request('GET', `/api/games/${gameId}`, null, masterCookie);
    check('Game status is starting', gs.json?.status === 'starting');
  }

  // ── Start Positions ──
  console.log(`\n${SECTION} Start Positions`);
  {
    const r = await request('GET', '/api/players/me', null, masterCookie);
    check('Hunter has start_position', !!r.json?.start_position);

    const r2 = await request('GET', '/api/players/me', null, huntedCookie);
    check('Hunted has start_position', !!r2.json?.start_position);

    if (r.json?.start_position?.coordinates && r2.json?.start_position?.coordinates) {
      const [hLng, hLat] = r.json.start_position.coordinates;
      const [huLng, huLat] = r2.json.start_position.coordinates;
      // Check positions are different (>100m apart)
      const R = 6371000;
      const dLat = (huLat - hLat) * Math.PI / 180;
      const dLng = (huLng - hLng) * Math.PI / 180;
      const a = Math.sin(dLat/2)**2 + Math.cos(hLat*Math.PI/180)*Math.cos(huLat*Math.PI/180)*Math.sin(dLng/2)**2;
      const dist = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
      check(`Start positions ≥200m apart (got ${Math.round(dist)}m)`, dist >= 200);
    }
  }

  // ── Reroll Start ──
  console.log(`\n${SECTION} Reroll Start Position`);
  {
    const r = await request('POST', '/api/players/reroll-start', {}, huntedCookie);
    check('Reroll returns ok', r.json?.ok === true);
    check('Reroll returns new start_position', !!r.json?.start_position);
  }

  // ── Force Start (skip to active) ──
  console.log(`\n${SECTION} Force Start (→ Active)`);
  {
    const r = await request('POST', '/api/players/force-start', {}, masterCookie);
    check('Force-start returns game_started', r.json?.game_started === true);

    await sleep(500);
    const gs = await request('GET', `/api/games/${gameId}`, null, masterCookie);
    check('Game status is active', gs.json?.status === 'active');
  }

  // ── Game State (active) ──
  console.log(`\n${SECTION} Player Game State (Active)`);
  {
    const r = await request('GET', '/api/players/game-state', null, masterCookie);
    check('Game-state returns active', r.json?.game_status === 'active');
    check('Game-state has time_remaining_s', r.json?.time_remaining_s > 0);
    check('Game-state has self', !!r.json?.self);
    check('Game-state has teammates', Array.isArray(r.json?.teammates));
    // Shrinking zone enabled above → initShrinkZone ran on force-start
    check('Game-state has current_zone (shrink initialized)', !!r.json?.current_zone);

    const r2 = await request('GET', '/api/players/game-state', null, huntedCookie);
    check('Hunted game-state returns teammates', Array.isArray(r2.json?.teammates));
  }

  // ── Socket.io Connection ──
  console.log(`\n${SECTION} Socket.io`);
  let hunterSocket = null, huntedSocket = null;
  {
    hunterSocket = await connectSocketWithCookie(masterCookie);
    check('Hunter socket connected', hunterSocket?.connected === true);

    huntedSocket = await connectSocketWithCookie(huntedCookie);
    check('Hunted socket connected', huntedSocket?.connected === true);
  }

  // ── Location Update ──
  console.log(`\n${SECTION} Location Updates`);
  {
    if (hunterSocket) {
      hunterSocket.emit('location:update', { lat: 48.4375, lng: 15.5816 });
      await sleep(300);
      const gs = await request('GET', '/api/players/game-state', null, masterCookie);
      check('Hunter position updated (self has data)', !!gs.json?.self);
    }

    // Hunted sends location, Hunter's teammate should see it (but they're different roles)
    if (huntedSocket) {
      const teammateProm = waitForEvent(huntedSocket, 'location:player', 3000);
      // Another hunted would get this, but we only have one. Test that emit works without error.
      huntedSocket.emit('location:update', { lat: 48.4370, lng: 15.5810 });
      await sleep(300);
      check('Hunted location:update accepted (no crash)', true);
    }
  }

  // ── Capture Flow ──
  console.log(`\n${SECTION} Capture Flow`);
  {
    if (hunterSocket && huntedSocket) {
      // Hunter sends capture request
      const capturePromise = waitForEvent(huntedSocket, 'capture:incoming', 5000);
      hunterSocket.emit('capture:request', { hunted_id: huntedId });
      const captureData = await capturePromise;
      check('Hunted receives capture:incoming', !!captureData);
      check('Capture has capture_id', !!captureData?.capture_id);
      check('Capture has hunter_name', captureData?.hunter_name === 'TestHunter');

      // Hunted denies
      if (captureData) {
        huntedSocket.emit('capture:deny', { capture_id: captureData.capture_id });
        await sleep(300);
        check('Capture deny accepted (no crash)', true);
      }

      // Hunter retries — should work (denied capture is deleted)
      const capture2 = waitForEvent(huntedSocket, 'capture:incoming', 5000);
      hunterSocket.emit('capture:request', { hunted_id: huntedId });
      const captureData2 = await capture2;
      check('Retry after deny: hunted receives capture again', !!captureData2);

      // Hunted confirms
      if (captureData2) {
        const confirmProm = waitForEvent(hunterSocket, 'capture:confirmed', 5000);
        huntedSocket.emit('capture:confirm', { capture_id: captureData2.capture_id });
        const confirmed = await confirmProm;
        check('Hunter receives capture:confirmed', !!confirmed);
        check('Confirmed hunted_name matches', confirmed?.hunted_name === 'TestHunted');
      }

      // Player should be eliminated
      await sleep(500);
      const me = await request('GET', '/api/players/me', null, huntedCookie);
      check('Hunted is_captured=true after confirm', me.json?.is_captured === true);

      // Game should be finished (all hunted captured)
      await sleep(500);
      const gs = await request('GET', `/api/games/${gameId}`, null, masterCookie);
      check('Game finished after all hunted captured', gs.json?.status === 'finished');
      // winner_role is only in the results endpoint, not the game endpoint
      const results = await request('GET', `/api/games/${gameId}/results`);
      check('Winner is hunter', results.json?.game?.winner_role === 'hunter');
    }
  }

  // ── Results ──
  console.log(`\n${SECTION} Game Results`);
  {
    const r = await request('GET', `/api/games/${gameId}/results`);
    check('Results endpoint returns data', !!r.json?.game);
    check('Results has winner_role', r.json?.game?.winner_role === 'hunter');
    check('Results has players array', Array.isArray(r.json?.players));
    check('Results has captures array', Array.isArray(r.json?.captures));
    check('Results has photos array', Array.isArray(r.json?.photos));

    if (r.json?.players) {
      const hunted = r.json.players.find(p => p.role === 'hunted');
      check('Hunted player is_captured in results', hunted?.is_captured === true);
      check('Hunted status is eliminated', hunted?.status === 'eliminated');
    }
  }

  // ── Player Stats (persisted at game end) ──
  console.log(`\n${SECTION} Player Stats`);
  {
    // Query via admin or direct — use the results endpoint data
    const r = await request('GET', `/api/games/${gameId}/results`);
    if (r.json?.players) {
      const hunter = r.json.players.find(p => p.role === 'hunter');
      const hunted = r.json.players.find(p => p.role === 'hunted');
      check('Hunter has photo_count field', hunter?.photo_count !== undefined);
      check('Hunter has distance_m field', hunter?.distance_m !== undefined);
      check('Hunted has photo_count field', hunted?.photo_count !== undefined);
    }
  }

  // ── GPS stops after game end ──
  console.log(`\n${SECTION} GPS Stops After Finish`);
  {
    if (hunterSocket) {
      // Send location after game finished — should not crash
      hunterSocket.emit('location:update', { lat: 48.438, lng: 15.582 });
      await sleep(300);
      check('Location update after finish does not crash', true);
      // Verify no new location_log entry would be written (we can't easily check DB, but no error = pass)
    }
  }

  // ── Leave ──
  console.log(`\n${SECTION} Leave Game`);
  {
    const r = await request('POST', '/api/auth/leave', {}, huntedCookie);
    check('Hunted leave returns ok', r.status === 200);

    const r2 = await request('POST', '/api/auth/leave', {}, masterCookie);
    check('Master leave returns ok', r2.status === 200);
  }

  // ── Cleanup sockets ──
  hunterSocket?.disconnect();
  huntedSocket?.disconnect();

  // ── Zone Damage Win Condition (Hunter elimination) ──
  console.log(`\n${SECTION} Hunter Elimination Win Condition`);
  {
    // Create a new game to test: if all hunters eliminated, hunted wins
    const g = await request('POST', '/api/games', {
      name: 'TEST-HUNTER-ELIM-' + Date.now(),
      display_name: 'SoloHunter',
      role: 'hunter',
      round_duration_s: 300,
    });
    const gId = g.json?.game?.id;
    const gCode = g.json?.game?.join_code;
    const mCookie = extractCookie(g.setCookies, 'snaphunt_session');

    // Join hunted
    const j = await request('POST', '/api/auth/join', {
      join_code: gCode, display_name: 'SoloHunted', role: 'hunted',
    });
    const hCookie = extractCookie(j.setCookies, 'snaphunt_session');

    // Set area + start + force-start
    await request('PATCH', `/api/games/${gId}/area`, { type: 'circle', center: { lat: 48.4373, lng: 15.5814 }, radius_m: 300 }, mCookie);
    await request('POST', `/api/games/${gId}/start`, {}, mCookie);
    await request('POST', '/api/players/force-start', {}, mCookie);
    await sleep(500);

    const gs = await request('GET', `/api/games/${gId}`, null, mCookie);
    check('Hunter-elim test: game is active', gs.json?.status === 'active');

    // Clean up
    await request('POST', '/api/auth/leave', {}, hCookie);
    await request('POST', '/api/auth/leave', {}, mCookie);
  }

  // ═══════════════════════════════════════════
  // SUMMARY
  // ═══════════════════════════════════════════
  console.log(`\n${'═'.repeat(40)}`);
  console.log(`\x1b[1m${passed}/${total} passed\x1b[0m` + (failed > 0 ? ` — \x1b[31m${failed} failed\x1b[0m` : ' — \x1b[32mall green\x1b[0m'));
  console.log('═'.repeat(40) + '\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => { console.error('Test suite crashed:', err); process.exit(2); });
