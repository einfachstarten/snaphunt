/**
 * Snaphunt — Design Capture Harness
 *
 * Drives the live app through every screen and screenshots it, so the current
 * design can be handed to a design pass without anyone taking screenshots by hand.
 *
 * State is set up via the REST/Socket API (robust against UI changes — the whole
 * point is the UI gets redesigned). The browser is only used to render + screenshot.
 * Test games are named DESIGN-CAP-* and deleted again at the end.
 *
 * Run:  node design/capture.mjs
 * Out:  design/snapshots/*.png
 */
import { chromium } from 'playwright';
import { io } from 'socket.io-client';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const BASE = process.env.SNAPHUNT_BASE || 'http://localhost:3010';
const GATE_PW = process.env.SNAPHUNT_GATE_PW || 'snaphunt2027';
const OUT = path.join('design', 'snapshots');
const KREMS = { lat: 48.4373, lng: 15.5814 };
const VIEWPORT = { width: 390, height: 844 }; // iPhone-ish, the app is mobile-first

// Gate token is sha256(game_password) truncated — compute it directly so we don't
// pollute consent_log on every capture run.
const gateToken = crypto.createHash('sha256').update(GATE_PW).digest('hex').slice(0, 16);
const gateCookie = { name: 'snaphunt_gate', value: gateToken, domain: 'localhost', path: '/' };

async function api(method, p, body, cookieHeader) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookieHeader ? { Cookie: cookieHeader } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, json, setCookie };
}

// Pull "snaphunt_session=..." out of a set-cookie header
function sessionFrom(setCookie) {
  const m = /snaphunt_session=([^;]+)/.exec(setCookie || '');
  return m ? { name: 'snaphunt_session', value: m[1], domain: 'localhost', path: '/' } : null;
}

let browser;
const shots = [];

/** Open a fresh context with the given cookies, render `/`, screenshot. */
async function shoot(name, { cookies = [], geo = null, settleMs = 2200, prep = null } = {}) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'de-DE',
    ...(geo ? { geolocation: { latitude: geo.lat, longitude: geo.lng }, permissions: ['geolocation'] } : {}),
  });
  if (cookies.length) await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' }).catch(() => {});
  if (prep) await prep(page).catch((e) => console.warn(`  prep(${name}) skipped: ${e.message}`));
  await page.waitForTimeout(settleMs);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  await ctx.close();
  shots.push(name);
  console.log(`  captured ${file}`);
}

function waitEvent(socket, event, ms = 5000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    socket.once(event, (d) => { clearTimeout(t); resolve(d); });
  });
}

function cleanup() {
  const sql = [
    'BEGIN;',
    "CREATE TEMP TABLE _d AS SELECT id FROM games WHERE name LIKE 'DESIGN-CAP-%';",
    'DELETE FROM location_log WHERE player_id IN (SELECT id FROM players WHERE game_id IN (SELECT id FROM _d));',
    'DELETE FROM photo_misses WHERE round_id IN (SELECT id FROM photo_rounds WHERE game_id IN (SELECT id FROM _d));',
    'DELETE FROM photos WHERE round_id IN (SELECT id FROM photo_rounds WHERE game_id IN (SELECT id FROM _d));',
    'DELETE FROM captures WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM ping_events WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM player_stats WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM photo_rounds WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM game_events WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM players WHERE game_id IN (SELECT id FROM _d);',
    'DELETE FROM games WHERE id IN (SELECT id FROM _d);',
    'COMMIT;',
  ].join(' ');
  try {
    execSync(`docker compose exec -T postgres psql -U snaphunt -d snaphunt -c "${sql}"`, { stdio: 'pipe' });
    console.log('  cleaned up DESIGN-CAP-* games');
  } catch (e) {
    console.warn(`  cleanup failed (delete DESIGN-CAP-* games manually): ${e.message}`);
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  browser = await chromium.launch({ headless: true });
  console.log(`Capturing ${BASE} → ${OUT}/`);

  // 1. Gate — no cookies at all
  await shoot('01-gate', {});

  // 2. Home — gate passed, no game session
  await shoot('02-home', { cookies: [gateCookie] });

  // 3. Create — UI-only state, reached by a click (best-effort; selector may change)
  await shoot('03-create', {
    cookies: [gateCookie],
    prep: (page) => page.getByRole('button', { name: /neues spiel/i }).first().click({ timeout: 4000 }),
  });

  // Set up a real game via the API
  const ts = Date.now();
  const created = await api('POST', '/api/games', {
    name: `DESIGN-CAP-${ts}`, display_name: 'Spark', role: 'hunter',
  }, `snaphunt_gate=${gateToken}`);
  const gameId = created.json?.game?.id;
  const joinCode = created.json?.game?.join_code;
  const master = sessionFrom(created.setCookie);
  if (!gameId || !master) throw new Error('game creation failed — is the app up?');

  const joined = await api('POST', '/api/auth/join', {
    join_code: joinCode, display_name: 'Echo', role: 'hunted',
  }, `snaphunt_gate=${gateToken}`);
  const hunted = sessionFrom(joined.setCookie);

  const masterCk = `snaphunt_gate=${gateToken}; snaphunt_session=${master.value}`;
  const huntedCk = `snaphunt_gate=${gateToken}; snaphunt_session=${hunted.value}`;

  await api('PATCH', `/api/games/${gameId}/area`, {
    type: 'circle', center: KREMS, radius_m: 400,
  }, masterCk);

  // 4. Lobby — game session + drawn area + 2-player roster
  await shoot('04-lobby', { cookies: [gateCookie, master] });

  // 5. Starting — after start, players need a GPS fix to render the map
  await api('POST', `/api/games/${gameId}/start`, {}, masterCk);
  await shoot('05-starting', { cookies: [gateCookie, master], geo: KREMS, settleMs: 3000 });

  // 6 + 7. Active game — both roles
  await api('POST', '/api/players/force-start', {}, masterCk);
  await shoot('06-game-hunter', { cookies: [gateCookie, master], geo: KREMS, settleMs: 3500 });
  await shoot('07-game-hunted', {
    cookies: [gateCookie, hunted],
    geo: { lat: KREMS.lat + 0.0025, lng: KREMS.lng + 0.0025 },
    settleMs: 3500,
  });

  // 8. Finished — drive the capture flow over sockets, then render the result screen
  try {
    const hSock = io(BASE, { path: '/socket.io', transports: ['websocket'], extraHeaders: { Cookie: masterCk }, reconnection: false });
    const tSock = io(BASE, { path: '/socket.io', transports: ['websocket'], extraHeaders: { Cookie: huntedCk }, reconnection: false });
    await Promise.all([waitEvent(hSock, 'connect'), waitEvent(tSock, 'connect')]);
    const incoming = waitEvent(tSock, 'capture:incoming', 5000);
    hSock.emit('capture:request', { hunted_id: joined.json?.player?.id });
    const cap = await incoming;
    if (cap) tSock.emit('capture:confirm', { capture_id: cap.capture_id });
    await new Promise((r) => setTimeout(r, 1500));
    hSock.disconnect(); tSock.disconnect();
    await shoot('08-finished', { cookies: [gateCookie, master], settleMs: 3500 });
  } catch (e) {
    console.warn(`  finished screen skipped: ${e.message}`);
  }

  await browser.close();
  cleanup();
  console.log(`\nDone — ${shots.length} screens in ${OUT}/`);
}

main().catch(async (e) => {
  console.error('capture failed:', e.message);
  try { await browser?.close(); } catch {}
  cleanup();
  process.exit(1);
});
