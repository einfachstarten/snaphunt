const { chromium } = require('playwright');
const fs = require('fs');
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

  // 1. HOME SCREEN
  console.log('=== HOME SCREEN ===');
  await page.goto('http://localhost:3010', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT, '01-home.png'), fullPage: true });
  
  // Grab all visible text to check for English
  const homeText = await page.textContent('body');
  console.log('HOME TEXT:', homeText.substring(0, 500));

  // 2. CREATE GAME SCREEN
  console.log('\n=== CREATE SCREEN ===');
  const createBtn = await page.locator('button:has-text("Neues Spiel"), button:has-text("CREATE"), button:has-text("erstellen")').first();
  const createBtnText = await createBtn.textContent();
  console.log('Create button text:', createBtnText);
  await createBtn.click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, '02-create.png'), fullPage: true });
  
  const createText = await page.textContent('body');
  console.log('CREATE TEXT:', createText.substring(0, 500));

  // 3. Actually create a game
  console.log('\n=== CREATING GAME ===');
  await page.fill('input[placeholder*="peration"], input[placeholder*="pielname"], input[placeholder*="ame"]', 'Testjagd');
  await page.waitForTimeout(200);
  // Find codename input
  await page.fill('input[placeholder*="odename"], input[placeholder*="ein Name"], input[placeholder*="Name"]', 'Spark');
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT, '03-create-filled.png'), fullPage: true });
  
  // Click create/deploy button
  const deployBtn = await page.locator('button:has-text("DEPLOY"), button:has-text("erstellen"), button:has-text("Spiel erstellen")').first();
  const deployBtnText = await deployBtn.textContent();
  console.log('Deploy button text:', deployBtnText);
  await deployBtn.click();
  await page.waitForTimeout(2000);
  
  // 4. LOBBY SCREEN
  console.log('\n=== LOBBY SCREEN ===');
  await page.screenshot({ path: path.join(OUT, '04-lobby.png'), fullPage: true });
  const lobbyText = await page.textContent('body');
  console.log('LOBBY TEXT:', lobbyText.substring(0, 800));

  // 5. Check the Area Drawer map
  console.log('\n=== AREA DRAWER ===');
  // Scroll down to see map
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '05-area-drawer.png'), fullPage: true });
  
  // Check if map tiles loaded
  const tileCount = await page.locator('.leaflet-tile-loaded').count();
  console.log('Loaded map tiles:', tileCount);
  
  // Check tile URLs
  const tileSrcs = await page.evaluate(() => {
    const tiles = document.querySelectorAll('.leaflet-tile');
    return Array.from(tiles).slice(0, 3).map(t => t.src || t.style?.backgroundImage || 'no-src');
  });
  console.log('Tile sources:', tileSrcs);

  // Check CSS filter on tile pane
  const tileFilter = await page.evaluate(() => {
    const pane = document.querySelector('.leaflet-tile-pane');
    return pane ? getComputedStyle(pane).filter : 'no-pane';
  });
  console.log('Tile pane filter:', tileFilter);

  // 6. TUTORIAL if visible
  const tutorialVisible = await page.locator('text=BRIEFING, text=So geht').count();
  if (tutorialVisible > 0) {
    console.log('\n=== TUTORIAL VISIBLE ===');
    await page.screenshot({ path: path.join(OUT, '06-tutorial.png') });
    const tutText = await page.locator('[class*="modal"], [style*="fixed"]').first().textContent();
    console.log('TUTORIAL TEXT:', tutText?.substring(0, 400));
  }

  // Collect ALL English words that should be German
  console.log('\n=== ENGLISH TEXT AUDIT ===');
  const fullText = await page.textContent('body');
  const englishPatterns = [
    'TACTICAL', 'PHOTO PURSUIT', 'JOIN OPERATION', 'ENTER CODE', 
    'HUNTER', 'HUNTED', 'CREATE NEW OPERATION', 'NEW OPERATION',
    'YOUR ROLE', 'DEPLOY', 'BACK', 'ACCESS CODE', 'ROSTER',
    'OPERATION AREA', 'CIRCLE', 'POLYGON', 'CONFIRM', 'CANCEL',
    'OPERATION TYPE', 'WAITING FOR COMMANDER', 'START OPERATION',
    'DEFINE OPERATION', 'EXIT', 'DEPLOY PHASE', 'NAVIGATE TO',
    'CONFIRM POSITION', 'STANDING BY', 'READY', 'CAPTURE', 'PING',
    'INTEL', 'UNDERSTOOD', 'BRIEFING', 'INCOMING', 'DENY',
    'RETURN TO BASE', 'OPERATION COMPLETE', 'HUNTERS WIN',
    'HUNTED ESCAPE', 'SELECT TARGET', 'NO TARGETS', 'INTEL REQUIRED',
    'FOTO AUFNEHMEN', 'INTEL GESENDET', 'SEKUNDEN', 'SET',
    'ROUND', 'CQB', 'ASSAULT', 'STRATEGIC'
  ];
  
  const foundEnglish = englishPatterns.filter(p => fullText?.includes(p));
  console.log('Found English terms:', foundEnglish);

  await browser.close();
  console.log('\n=== DONE ===');
})().catch(e => { console.error(e); process.exit(1); });
