const { chromium } = require('playwright');
const path = require('path');
const OUT = '/home/marcus/snaphunt/test-results';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'de-DE',
    permissions: ['geolocation'],
    geolocation: { latitude: 48.137, longitude: 11.576 },
  });
  const page = await context.newPage();

  // Collect console errors
  const errors = [];
  page.on('response', res => {
    if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
  });

  // 1. HOME
  console.log('=== 1. HOME ===');
  await page.goto('http://localhost:3010', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  // 2. CREATE
  console.log('=== 2. CREATE ===');
  await page.click('button:has-text("NEUES SPIEL ERSTELLEN")');
  await page.waitForTimeout(500);

  // 3. Fill and create
  console.log('=== 3. FILL & CREATE ===');
  await page.locator('input[placeholder="Spielname"]').fill('Starttest');
  await page.locator('input[placeholder="Dein Codename"]').fill('Tester');
  await page.click('button:has-text("SPIEL ERSTELLEN")');
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(OUT, '10-lobby.png') });

  // 4. Dismiss tutorial if present
  const hasTutorial = await page.locator('text=SPIELREGELN').count();
  if (hasTutorial > 0) {
    console.log('Dismissing tutorial...');
    await page.click('button:has-text("VERSTANDEN")');
    await page.waitForTimeout(500);
  }

  // 5. Draw a circle area on the map
  console.log('=== 5. DRAW AREA ===');
  await page.click('button:has-text("KREIS")');
  await page.waitForTimeout(500);

  // Click on the map to set circle center
  const mapEl = page.locator('.area-map');
  const box = await mapEl.boundingBox();
  if (box) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(500);

    // Confirm the area
    await page.screenshot({ path: path.join(OUT, '11-area-drawn.png') });
    await page.click('button:has-text("BESTÄTIGEN")');
    await page.waitForTimeout(500);
  }

  await page.screenshot({ path: path.join(OUT, '12-pre-start.png') });

  // 6. START GAME
  console.log('=== 6. START GAME ===');
  const startBtn = page.locator('button:has-text("SPIEL STARTEN")');
  const startExists = await startBtn.count();
  if (startExists > 0) {
    await startBtn.click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(OUT, '13-after-start.png') });
  } else {
    console.log('No start button found!');
    await page.screenshot({ path: path.join(OUT, '13-no-start-btn.png') });
  }

  // Report
  console.log('\n=== HTTP ERRORS ===');
  if (errors.length === 0) {
    console.log('None! All requests succeeded.');
  } else {
    for (const e of errors) console.log('ERROR:', e);
  }

  await browser.close();
  console.log('\n=== DONE ===');
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
