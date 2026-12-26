/* UI verification: drives real Chrome, screenshots every page, captures console errors */
const puppeteer = require('D:/SE/gold-royale/goldroyale/node_modules/puppeteer-core');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3100';
const OUT = 'D:/SE/gold-royale/goldroyale/.test/shots';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let errors = [];
const check = (n, c, x) => console.log((c ? '  PASS  ' : '  FAIL  ') + n + (c ? '' : '  -> ' + JSON.stringify(x)));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-device-scale-factor=1']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 950 });

  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('requestfailed', r => errors.push('REQFAIL: ' + r.url() + ' ' + (r.failure() || {}).errorText));

  // ---------- LANDING ----------
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await sleep(3000);
  await page.screenshot({ path: OUT + '/1-landing.png' });
  check('landing visible', await page.$eval('#viewLanding', e => e.classList.contains('on')));
  check('ticker populated', (await page.$eval('#tickerTrack', e => e.children.length)) >= 3);
  check('hero price live', (await page.$eval('#heroPrice', e => e.textContent)) !== '—');
  check('register button present + themed', await page.$eval('#heroRegister', e =>
    e.classList.contains('btn-register') && getComputedStyle(e).backgroundImage.includes('gradient')));

  // ---------- AUTH / REGISTER ----------
  await page.click('#heroRegister');
  await sleep(700);
  await page.screenshot({ path: OUT + '/2-register.png' });
  check('auth view shown', await page.$eval('#viewAuth', e => e.classList.contains('on')));
  check('register tab active', await page.$eval('#tabSignup', e => e.classList.contains('on')));
  check('name+username fields revealed', await page.$eval('#userField', e => !e.classList.contains('hidden')));
  check('submit is themed register btn', await page.$eval('#submitAuth', e =>
    e.classList.contains('btn-register') && e.textContent.includes('Create my account')));

  // ---------- REGISTER ----------
  const stamp = Date.now();
  await page.type('#fullname', 'UI Tester');
  await page.type('#username', 'ui' + String(stamp).slice(-6));
  await page.type('#email', 'ui' + stamp + '@example.com');
  await page.type('#password', 'supersecret1');
  await page.click('#submitAuth');
  await sleep(3500);
  await page.screenshot({ path: OUT + '/3-lobby.png' });
  check('logged in -> lobby', await page.$eval('#viewLobby', e => e.classList.contains('on')));
  check('user chip shows username', (await page.$eval('#userName', e => e.textContent)).startsWith('@ui'));
  check('symbol cards built', (await page.$$('#symGrid .sym')).length === 3);
  check('symbol prices live', (await page.$eval('#symGrid .sym .sp', e => e.textContent)) !== '—');

  // ---------- CREATE ROOM -> GAME ----------
  await page.click('#createRoom');
  await sleep(4000);
  await page.screenshot({ path: OUT + '/4-game.png' });
  check('game view shown', await page.$eval('#viewGame', e => e.classList.contains('on')));
  check('room code shown', /Room [A-Z0-9]{5}/.test(await page.$eval('#gRoomChip', e => e.textContent)));
  check('live price in header', (await page.$eval('#gPrice', e => e.textContent)) !== '—');

  // chart actually painted?
  const painted = await page.evaluate(() => {
    const cvs = Array.from(document.querySelectorAll('#chart canvas'));
    if (!cvs.length) return { canvases: 0 };
    let nonBlank = 0;
    for (const c of cvs) {
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let painted = 0;
      for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 0) painted++;
      if (painted > 30) nonBlank++;
    }
    return { canvases: cvs.length, nonBlank };
  });
  check('lightweight-charts canvases rendered', painted.canvases >= 2, painted);
  check('chart actually painted pixels', painted.nonBlank >= 1, painted);

  const legend = await page.$eval('#chartLegend', e => e.textContent);
  check('OHLC legend populated', /O/.test(legend) && /C/.test(legend), legend);

  // ---------- TIMEFRAME SWITCH ----------
  await page.click('.tf[data-tf="5m"]');
  await sleep(2500);
  await page.screenshot({ path: OUT + '/5-chart-5m.png' });
  const legend5 = await page.$eval('#chartLegend', e => e.textContent);
  check('5m chart loaded', /O/.test(legend5), legend5);
  check('5m button active', await page.$eval('.tf[data-tf="5m"]', e => e.classList.contains('on')));

  // ---------- CHART TYPE TOGGLE ----------
  await page.click('#typeBtn');
  await sleep(1200);
  await page.screenshot({ path: OUT + '/6-chart-line.png' });
  const painted2 = await page.evaluate(() => {
    const cvs = Array.from(document.querySelectorAll('#chart canvas'));
    let nonBlank = 0;
    for (const c of cvs) {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let p = 0; for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 0) p++;
      if (p > 30) nonBlank++;
    }
    return nonBlank;
  });
  check('line chart still painted', painted2 >= 1, painted2);

  // ---------- START BATTLE + TRADE ----------
  await page.click('.tf[data-tf="1m"]');
  await sleep(1500);
  const startBtn = await page.$('#startBtn');
  check('host sees start button', !!startBtn);
  if (startBtn) { await startBtn.click(); await sleep(2500); }
  await page.screenshot({ path: OUT + '/7-live-battle.png' });
  check('state chip shows Live', (await page.$eval('#gStateChip', e => e.textContent)) === 'Live');

  await page.click('#buyBtn');
  await sleep(2500);
  await page.screenshot({ path: OUT + '/8-position.png' });
  const posTag = await page.$eval('#posTag', e => e.textContent);
  check('long position opened', posTag === 'Long', posTag);
  check('pnl shown', (await page.$eval('#posBody', e => e.textContent)).includes('Unrealised'));
  check('leaderboard populated', (await page.$$('#board li')).length >= 1);
  check('close button enabled', !(await page.$eval('#closePos', e => e.disabled)));

  // ---------- LIMIT ORDER ----------
  await page.click('.tt[data-ord="limit"]');
  await sleep(600);
  const px = await page.$eval('#gPrice', e => parseFloat(e.textContent.replace(/[^0-9.]/g, '')));
  await page.type('#limitPrice', String((px * 0.8).toFixed(2)));
  await page.screenshot({ path: OUT + '/9-limit-order.png' });
  await page.click('#buyBtn');
  await sleep(2000);
  check('limit order rejected while in position', (await page.$$('#ordersList .order-row')).length === 0);

  await page.click('#closePos');
  await sleep(2000);
  await page.click('#buyBtn');
  await sleep(2000);
  await page.screenshot({ path: OUT + '/10-limit-placed.png' });
  check('limit order listed', (await page.$$('#ordersList .order-row')).length === 1);

  // ---------- MOBILE ----------
  await page.setViewport({ width: 390, height: 844 });
  await sleep(1500);
  await page.screenshot({ path: OUT + '/11-mobile-game.png', fullPage: false });
  check('mobile renders chart', await page.evaluate(() => {
    const c = document.querySelector('#chart canvas'); return !!c && c.width > 0;
  }));
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await sleep(2000);
  await page.screenshot({ path: OUT + '/12-mobile-landing.png' });

  // ---------- FINAL: console errors ----------
  check('no console/page errors', errors.length === 0, errors.slice(0, 8));

  await browser.close();
  // Clean up test user
  try {
    const mongoose = require('D:/SE/gold-royale/goldroyale/node_modules/mongoose');
    require('D:/SE/gold-royale/goldroyale/node_modules/dotenv').config({ path: 'D:/SE/gold-royale/goldroyale/.env' });
    await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.db.collection('users').deleteOne({ email: 'ui' + stamp + '@example.com' });
    await mongoose.disconnect();
  } catch (e) { console.log('  cleanup skipped: ' + e.message); }
  console.log('\nscreenshots in ' + OUT);
})().catch(e => { console.error('UI TEST CRASH:', e); process.exit(1); });
