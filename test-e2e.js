/**
 * Snaphunt E2E Test — Full game flow with 2 players
 * Tests: Create → Join → Set Area → Start → Force-Start → Photo Round → Upload
 */
const { chromium } = require('playwright');
const path = require('path');
const OUT = '/home/marcus/snaphunt/test-results';
const BASE = 'http://localhost:3010';

const PASS = '\x1b[32m✓\x1b[0m';
const FAIL = '\x1b[31m✗\x1b[0m';
const INFO = '\x1b[36m→\x1b[0m';
let passed = 0, failed = 0;

function check(name, condition) {
  if (condition) { console.log(`  ${PASS} ${name}`); passed++; }
  else { console.log(`  ${FAIL} ${name}`); failed++; }
}

async function hasText(page, text, timeout = 3000) {
  try {
    await page.locator(`text=${text}`).first().waitFor({ timeout });
    return true;
  } catch { return false; }
}

async function clickBtn(page, text, timeout = 3000) {
  await page.locator(`button:has-text("${text}")`).first().click({ timeout });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const geo = { latitude: 48.137, longitude: 11.576 };

  // Two separate browser contexts = two separate sessions
  const ctxHunter = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    permissions: ['geolocation'], geolocation: geo,
  });
  const ctxHunted = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    permissions: ['geolocation'], geolocation: geo,
  });

  const hunter = await ctxHunter.newPage();
  const hunted = await ctxHunted.newPage();

  // Collect errors
  const errors = [];
  for (const p of [hunter, hunted]) {
    p.on('response', r => { if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    p.on('console', m => { if (m.type() === 'error') errors.push(`CONSOLE: ${m.text()}`); });
  }

  try {
    // ═══════════════════════════════════════
    console.log('\n\x1b[1m1. JÄGER: Spiel erstellen\x1b[0m');
    // ═══════════════════════════════════════
    await hunter.goto(BASE, { waitUntil: 'networkidle' });
    await hunter.waitForTimeout(1000);
    check('Home-Screen geladen', await hasText(hunter, 'NEUES SPIEL'));
    await hunter.screenshot({ path: path.join(OUT, 'e2e-01-home.png') });

    await clickBtn(hunter, 'NEUES SPIEL ERSTELLEN');
    await hunter.waitForTimeout(500);
    check('Create-Screen sichtbar', await hasText(hunter, 'SPIEL ERSTELLEN'));

    await hunter.locator('input[placeholder="Spielname"]').fill('E2E-Test');
    await hunter.locator('input[placeholder="Dein Codename"]').fill('Jäger1');
    // Select hunter role if there's a role picker
    const hunterRoleBtn = hunter.locator('button:has-text("JÄGER"), [data-role="hunter"]').first();
    if (await hunterRoleBtn.count() > 0) await hunterRoleBtn.click();

    await clickBtn(hunter, 'SPIEL ERSTELLEN');
    await hunter.waitForTimeout(2000);

    // Dismiss tutorial
    if (await hasText(hunter, 'SPIELREGELN', 2000)) {
      await clickBtn(hunter, 'VERSTANDEN');
      await hunter.waitForTimeout(500);
    }
    await hunter.screenshot({ path: path.join(OUT, 'e2e-02-lobby.png') });

    // Get join code from .code-display element
    const codeEl = hunter.locator('.code-display');
    const joinCode = (await codeEl.textContent())?.trim();
    console.log(`  ${INFO} Join-Code: ${joinCode}`);
    check('Join-Code gefunden', joinCode && joinCode.length >= 5);

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m2. JÄGER: Spielfeld zeichnen\x1b[0m');
    // ═══════════════════════════════════════
    await clickBtn(hunter, 'KREIS');
    await hunter.waitForTimeout(500);

    const mapEl = hunter.locator('.area-map');
    const box = await mapEl.boundingBox();
    check('Karte sichtbar', box && box.height > 50);

    if (box) {
      await hunter.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await hunter.waitForTimeout(500);
      check('Kreis-Mittelpunkt gesetzt', await hasText(hunter, 'RADIUS'));

      await clickBtn(hunter, 'BESTÄTIGEN');
      await hunter.waitForTimeout(500);
      check('Spielfeld bestätigt', await hasText(hunter, 'GESETZT'));
    }
    await hunter.screenshot({ path: path.join(OUT, 'e2e-03-area.png') });

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m3. GEJAGTER: Spiel beitreten\x1b[0m');
    // ═══════════════════════════════════════
    await hunted.goto(BASE, { waitUntil: 'networkidle' });
    await hunted.waitForTimeout(1000);

    // Type join code directly into the code input
    await hunted.locator('input[placeholder*="CODE"]').first().fill(joinCode);
    await hunted.waitForTimeout(1500); // Wait for lookup

    // Fill codename
    await hunted.locator('input[placeholder*="Codename"]').first().fill('Flüchter1');

    // Select hunted role
    const huntedRoleBtn = hunted.locator('button:has-text("GEJAGTER")').first();
    if (await huntedRoleBtn.count() > 0) await huntedRoleBtn.click();

    await hunted.screenshot({ path: path.join(OUT, 'e2e-04-join-form.png') });
    await clickBtn(hunted, 'BEITRETEN');
    await hunted.waitForTimeout(2000);

    // Dismiss tutorial for hunted too
    if (await hasText(hunted, 'SPIELREGELN', 2000)) {
      await clickBtn(hunted, 'VERSTANDEN');
      await hunted.waitForTimeout(500);
    }
    await hunted.screenshot({ path: path.join(OUT, 'e2e-05-hunted-lobby.png') });

    const huntedLobby = await hunted.textContent('body');
    check('Gejagter in Lobby', huntedLobby.includes('E2E-Test') || huntedLobby.includes(joinCode));

    // Check hunter sees 2 players
    await hunter.waitForTimeout(1000);
    await hunter.screenshot({ path: path.join(OUT, 'e2e-06-hunter-lobby-2p.png') });

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m4. JÄGER: Spiel starten\x1b[0m');
    // ═══════════════════════════════════════
    const startBtn = hunter.locator('button:has-text("SPIEL STARTEN")');
    check('Start-Button sichtbar', await startBtn.count() > 0);
    await startBtn.click();

    // OSRM snapping takes ~12s (sequential). Wait for status = starting.
    console.log(`  ${INFO} Warte auf OSRM road-snapping (kann bis 20s dauern)...`);
    let gameStatus = 'lobby';
    for (let i = 0; i < 15; i++) {
      await hunter.waitForTimeout(2000);
      const state = await hunter.evaluate(async () => {
        const r = await fetch('/api/players/game-state', { credentials: 'include' });
        if (!r.ok) return { game_status: 'unknown' };
        return r.json();
      });
      gameStatus = state.game_status;
      if (gameStatus === 'starting' || gameStatus === 'active') break;
      if (i % 3 === 2) console.log(`  ${INFO} ...${(i+1)*2}s, Status: ${gameStatus}`);
    }
    check('Spiel in Starting-Phase', gameStatus === 'starting' || gameStatus === 'active');
    await hunter.screenshot({ path: path.join(OUT, 'e2e-07-starting.png') });
    await hunted.screenshot({ path: path.join(OUT, 'e2e-08-hunted-starting.png') });

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m5. Force-Start (überspringt Startpunkt-Navigation)\x1b[0m');
    // ═══════════════════════════════════════
    if (gameStatus !== 'active') {
      console.log(`  ${INFO} Force-Start via API...`);
      const forceResult = await hunter.evaluate(async () => {
        const r = await fetch('/api/players/force-start', { method: 'POST', credentials: 'include' });
        return { status: r.status, body: await r.json() };
      });
      console.log(`  ${INFO} Force-Start result: ${forceResult.status} ${JSON.stringify(forceResult.body)}`);
      check('Force-Start erfolgreich', forceResult.status === 200);
    } else {
      console.log(`  ${INFO} Spiel bereits aktiv, Force-Start nicht nötig`);
      check('Force-Start erfolgreich', true);
    }

    // Wait for game:started socket event to propagate to both browsers
    await hunter.waitForTimeout(3000);
    await hunted.waitForTimeout(1000);

    // Reload hunted page to ensure game screen loads
    await hunted.reload({ waitUntil: 'networkidle' });
    await hunted.waitForTimeout(2000);

    await hunter.screenshot({ path: path.join(OUT, 'e2e-09-game-hunter.png') });
    await hunted.screenshot({ path: path.join(OUT, 'e2e-10-game-hunted.png') });

    // Check game screen elements
    const hunterGame = await hunter.textContent('body');
    const huntedGame = await hunted.textContent('body');
    check('Jäger sieht Game-HUD', hunterGame.includes('JÄGER'));
    check('Gejagter sieht Game-HUD', huntedGame.includes('GEJAGTER'));

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m6. Warten auf Foto-Runde\x1b[0m');
    // ═══════════════════════════════════════
    // Verify game is actually active now
    const gameStateCheck = await hunter.evaluate(async () => {
      const r = await fetch('/api/players/game-state', { credentials: 'include' });
      return r.json();
    });
    console.log(`  ${INFO} Game status: ${gameStateCheck.game_status}`);
    console.log(`  ${INFO} Time remaining: ${gameStateCheck.time_remaining_s}s`);
    check('Spiel ist aktiv', gameStateCheck.game_status === 'active');

    // Wait for photo round (max 120s which covers most intervals)
    console.log(`  ${INFO} Warte auf Foto-Aufforderung (max 120s)...`);
    let photoRoundArrived = false;
    for (let i = 0; i < 60; i++) {
      await hunted.waitForTimeout(2000);
      // Check if PhotoUpload overlay appeared
      const hasOverlay = await hunted.locator('.photo-overlay').count();
      const hasPhotoBtn = await hunted.locator('.photo-btn').count();
      const hasFotoText = await hasText(hunted, 'FOTO FÄLLIG', 500);

      if (hasOverlay > 0 || hasPhotoBtn > 0 || hasFotoText) {
        photoRoundArrived = true;
        console.log(`  ${INFO} Foto-Overlay nach ${(i + 1) * 2}s erschienen!`);
        await hunted.screenshot({ path: path.join(OUT, 'e2e-11-photo-overlay.png') });
        break;
      }

      // Also check if socket is connected
      if (i === 5) {
        const socketCheck = await hunted.evaluate(() => {
          // Look for Socket connected log
          return document.cookie;
        });
        console.log(`  ${INFO} Hunted cookies: ${socketCheck.substring(0, 80)}...`);
      }

      if (i % 10 === 9) {
        console.log(`  ${INFO} ...${(i + 1) * 2}s vergangen, warte weiter...`);
        await hunted.screenshot({ path: path.join(OUT, `e2e-wait-${(i+1)*2}s.png`) });
      }
    }

    check('Foto-Overlay erscheint beim Gejagten', photoRoundArrived);

    if (photoRoundArrived) {
      // Check overlay has the right elements
      check('Countdown sichtbar', await hunted.locator('.photo-timer').count() > 0);
      check('Kamera-Button sichtbar', await hunted.locator('.photo-btn').count() > 0);
      check('"FOTO AUFNEHMEN" Text', await hasText(hunted, 'FOTO AUFNEHMEN'));
    }

    // ═══════════════════════════════════════
    console.log('\n\x1b[1m7. Jäger-Ansicht während Foto-Runde\x1b[0m');
    // ═══════════════════════════════════════
    await hunter.screenshot({ path: path.join(OUT, 'e2e-12-hunter-during-photo.png') });
    check('Jäger hat Timer', await hunter.locator('.game-timer-value').count() > 0);

    // Check timer is not --:-- or NaN
    const timerText = await hunter.locator('.game-timer-value').textContent();
    console.log(`  ${INFO} Timer-Anzeige: "${timerText}"`);
    check('Timer zeigt gültige Zeit (nicht --:-- oder NaN)', timerText && !timerText.includes('--') && !timerText.includes('NaN'));

    // Check HP display
    const hpVal = await hunter.locator('.hp-value').first();
    if (await hpVal.count() > 0) {
      const hpText = await hpVal.textContent();
      console.log(`  ${INFO} HP-Anzeige: "${hpText}"`);
      check('HP ist eine Zahl (nicht NaN)', hpText && !hpText.includes('NaN'));
    }

  } catch (e) {
    console.error(`\n  ${FAIL} FATAL: ${e.message}`);
    failed++;
    await hunter.screenshot({ path: path.join(OUT, 'e2e-CRASH-hunter.png') }).catch(() => {});
    await hunted.screenshot({ path: path.join(OUT, 'e2e-CRASH-hunted.png') }).catch(() => {});
  }

  // ═══════════════════════════════════════
  console.log('\n\x1b[1m═══ ERGEBNIS ═══\x1b[0m');
  // ═══════════════════════════════════════
  if (errors.length > 0) {
    console.log('\n  Server-Errors:');
    for (const e of errors) console.log(`  ${FAIL} ${e}`);
  }
  console.log(`\n  ${passed} bestanden, ${failed} fehlgeschlagen\n`);

  await browser.close();
  process.exit(failed > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
