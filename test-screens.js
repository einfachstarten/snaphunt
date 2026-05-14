const { chromium } = require('playwright');
const path = require('path');
const OUT = '/home/marcus/snaphunt/test-results';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'de-DE',
  });
  const page = await context.newPage();

  // 1. HOME
  console.log('=== 1. HOME ===');
  await page.goto('http://localhost:3010', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT, '01-home.png') });
  const homeText = await page.textContent('body');
  console.log('Text:', homeText.replace(/\s+/g, ' ').trim().substring(0, 200));

  // 2. CREATE
  console.log('\n=== 2. CREATE ===');
  await page.click('button:has-text("NEUES SPIEL ERSTELLEN")');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, '02-create.png') });
  const createText = await page.textContent('body');
  console.log('Text:', createText.replace(/\s+/g, ' ').trim().substring(0, 200));

  // 3. Fill and create
  console.log('\n=== 3. CREATE GAME ===');
  await page.locator('input[placeholder="Spielname"]').fill('Testjagd');
  await page.locator('input[placeholder="Dein Codename"]').fill('Spark');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '03-create-filled.png') });
  await page.click('button:has-text("SPIEL ERSTELLEN")');
  await page.waitForTimeout(2000);

  // 4. LOBBY
  console.log('\n=== 4. LOBBY ===');
  await page.screenshot({ path: path.join(OUT, '04-lobby.png') });
  const lobbyText = await page.textContent('body');
  console.log('Text:', lobbyText.replace(/\s+/g, ' ').trim().substring(0, 300));

  // 5. Check if tutorial appeared
  const hasTutorial = await page.locator('text=SPIELREGELN').count();
  if (hasTutorial > 0) {
    console.log('\n=== 5. TUTORIAL ===');
    await page.screenshot({ path: path.join(OUT, '05-tutorial.png') });
    await page.click('button:has-text("VERSTANDEN")');
    await page.waitForTimeout(500);
  }

  // 6. AREA DRAWER - scroll down and check map
  console.log('\n=== 6. AREA DRAWER ===');
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(OUT, '06-area-drawer.png'), fullPage: true });

  // Check tile loading in area drawer
  const tileCount = await page.locator('.leaflet-tile-loaded').count();
  console.log('Area drawer tiles loaded:', tileCount);

  // Check CSS filter on tiles
  const tileFilter = await page.evaluate(() => {
    const pane = document.querySelector('.leaflet-tile-pane');
    return pane ? getComputedStyle(pane).filter : 'no-pane-found';
  });
  console.log('Area drawer tile filter:', tileFilter);

  // 7. Check for ANY remaining English text patterns
  console.log('\n=== ENGLISH TEXT AUDIT ===');
  const fullText = (await page.textContent('body')).replace(/\s+/g, ' ');
  const english = [
    'OPERATION', 'DEPLOY', 'HUNTER', 'HUNTED', 'ROSTER', 'ACCESS CODE',
    'BRIEFING', 'CONFIRM', 'CANCEL', 'EXIT', 'BACK', 'CIRCLE', 'POLYGON',
    'YOUR ROLE', 'ENTER CODE', 'JOIN', 'CREATE NEW', 'UNDERSTOOD',
  ];
  const found = english.filter(e => fullText.includes(e));
  if (found.length > 0) {
    console.log('STILL ENGLISH:', found);
  } else {
    console.log('All text is German!');
  }

  await browser.close();
  console.log('\n=== DONE ===');
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
