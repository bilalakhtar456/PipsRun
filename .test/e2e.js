/* End-to-end test for Gold Royale (run from project root so node_modules resolves) */
const { io } = require('D:/SE/gold-royale/goldroyale/node_modules/socket.io-client');
const BASE = 'http://localhost:3100';
const log = (...a) => console.log(...a);
const wait = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; log('  PASS  ' + name); }
  else { fail++; log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

(async () => {
  // ---------- 1. register ----------
  const email = `t${Date.now()}@example.com`;
  const reg = await fetch(BASE + '/api/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Trader', username: `t${Date.now() % 100000}`, email, password: 'supersecret1' })
  });
  const regBody = await reg.json();
  check('signup returns 200 + token', reg.ok && !!regBody.token, regBody);
  const token = regBody.token;

  // ---------- 2. login ----------
  const log1 = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'supersecret1' })
  });
  const logBody = await log1.json();
  check('login returns token', log1.ok && !!logBody.token, logBody);

  // ---------- 3. bad password rejected ----------
  const bad = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrongpassword' })
  });
  check('bad password rejected', bad.status === 401, bad.status);

  // ---------- 4. guest socket can read market but not trade ----------
  const guest = io(BASE, { transports: ['websocket'], auth: {} });
  const gStats = await new Promise(res => {
    guest.on('stats', s => res(s));
    setTimeout(() => res(null), 12000);
  });
  check('guest receives real 24h market stats', !!gStats && gStats.PAXGUSDT && gStats.PAXGUSDT.p > 0, gStats && gStats.PAXGUSDT);
  const gCreate = await new Promise(res => {
    guest.emit('create', { symbol: 'BTCUSDT', minutes: 5 }, r => res(r));
    setTimeout(() => res({ error: 'timeout' }), 6000);
  });
  check('guest cannot create a room', !!(gCreate && gCreate.error), gCreate);
  guest.close();

  // ---------- 5. authenticated socket ----------
  const s = io(BASE, { transports: ['websocket'], auth: { token } });
  await new Promise((res, rej) => { s.on('connect', res); s.on('connect_error', rej); setTimeout(() => rej(new Error('connect timeout')), 10000); });
  check('authenticated socket connects', s.connected);

  // ---------- 6. chart subscription returns OHLC candles ----------
  const chart = await new Promise(res => {
    s.emit('chart', { symbol: 'PAXGUSDT', interval: '1m' }, r => res(r));
    setTimeout(() => res(null), 8000);
  });
  check('chart subscription returns candles', !!chart && Array.isArray(chart.candles) && chart.candles.length > 10, chart && chart.candles && chart.candles.length);
  const c0 = chart.candles[0];
  check('candle has full OHLCV', c0 && typeof c0.t === 'number' && typeof c0.o === 'number' &&
    typeof c0.h === 'number' && typeof c0.l === 'number' && typeof c0.c === 'number' && typeof c0.v === 'number', c0);
  check('candle OHLC internally consistent', c0 && c0.h >= Math.max(c0.o, c0.c) && c0.l <= Math.min(c0.o, c0.c), c0);
  const times = chart.candles.map(c => c.t);
  check('candles strictly ascending in time', times.every((t, i) => i === 0 || t > times[i - 1]));

  // ---------- 7. live kline push ----------
  const kline = await new Promise(res => {
    const h = m => { if (m.symbol === 'PAXGUSDT' && m.interval === '1m') { s.off('kline', h); res(m); } };
    s.on('kline', h);
    setTimeout(() => res(null), 35000);
  });
  check('live kline pushed over socket', !!kline && !!kline.candle, kline);

  // ---------- 8. create room ----------
  const room = await new Promise(res => {
    s.on('room', r => res(r));
    s.emit('create', { symbol: 'BTCUSDT', minutes: 5 }, r => { if (r && r.error) res({ error: r.error }); });
    setTimeout(() => res({ error: 'timeout' }), 8000);
  });
  check('room created', !!room && !!room.code && room.state === 'lobby', room && room.code);
  const code = room.code;

  // ---------- 9. second player joins ----------
  const reg2 = await fetch(BASE + '/api/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Second Player', username: `s${Date.now() % 100000}`, email: `t2${Date.now()}@example.com`, password: 'supersecret1' })
  });
  const tok2 = (await reg2.json()).token;
  const s2 = io(BASE, { transports: ['websocket'], auth: { token: tok2 } });
  await new Promise(res => { s2.on('connect', res); });
  const joined = await new Promise(res => {
    s2.on('room', r => res(r));
    s2.emit('join', { code }, r => { if (r && r.error) res({ error: r.error }); });
    setTimeout(() => res({ error: 'timeout' }), 8000);
  });
  check('second player joined room', !!joined && joined.code === code && joined.board.length === 2, joined && joined.board && joined.board.length);

  // ---------- 10. bad room code rejected (fresh socket, not yet in a room) ----------
  const reg3 = await fetch(BASE + '/api/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Third Player', username: `x${Date.now() % 100000}`, email: `x${Date.now()}@example.com`, password: 'supersecret1' })
  });
  const tok3 = (await reg3.json()).token;
  const s3 = io(BASE, { transports: ['websocket'], auth: { token: tok3 } });
  await new Promise(res => { s3.on('connect', res); });
  const badRoom = await new Promise(res => {
    s3.emit('join', { code: 'ZZZZZ' }, r => res(r));
    setTimeout(() => res(null), 6000);
  });
  check('unknown room code rejected', !!(badRoom && badRoom.error), badRoom);

  // joining a second room while already in one is rejected
  const dblJoin = await new Promise(res => {
    s2.emit('join', { code }, r => res(r));
    setTimeout(() => res(null), 6000);
  });
  check('join while already in a room rejected', !!(dblJoin && dblJoin.error), dblJoin);
  s3.close();

  // ---------- 11. start battle ----------
  s.emit('start');
  await wait(1500);
  const started = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('battle started and is live', !!started && started.state === 'live', started && started.state);

  // ---------- 12. trade long ----------
  const trade = await new Promise(res => {
    s.emit('trade', 1, r => res(r));
    setTimeout(() => res(null), 6000);
  });
  check('long order fills', !!trade && trade.ok, trade);
  const afterTrade = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('position is open with entry price', !!afterTrade && afterTrade.pos && afterTrade.pos.side === 1 && afterTrade.pos.entry > 0, afterTrade && afterTrade.pos);
  check('units sized by leverage', !!afterTrade && afterTrade.pos && Math.abs(afterTrade.pos.units * afterTrade.pos.entry - afterTrade.cash * afterTrade.leverage) < 1, afterTrade && afterTrade.pos && afterTrade.pos.units);

  // ---------- 13. second trade rejected while in position ----------
  const dbl = await new Promise(res => { s.emit('trade', -1, r => res(r)); setTimeout(() => res(null), 6000); });
  check('second trade rejected while in position', !!(dbl && dbl.error), dbl);

  // ---------- 14. close position ----------
  const closed = await new Promise(res => { s.emit('trade', 0, r => res(r)); setTimeout(() => res(null), 6000); });
  check('position closes', !!closed && closed.ok, closed);
  const afterClose = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('no open position after close', !!afterClose && !afterClose.pos, afterClose && afterClose.pos);

  // ---------- 15. limit order placed + cancelled ----------
  const px = afterClose.price;
  const lim = await new Promise(res => {
    s.emit('order', { side: 1, price: px * 0.9, kind: 'limit' }, r => res(r));
    setTimeout(() => res(null), 6000);
  });
  check('limit order accepted', !!lim && lim.ok, lim);
  const withOrder = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('limit order visible in room state', !!withOrder && withOrder.orders && withOrder.orders.length === 1, withOrder && withOrder.orders);
  const oid = withOrder.orders[0].id;
  s.emit('cancel', oid);
  await wait(1200);
  const afterCancel = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('limit order cancelled', !!afterCancel && afterCancel.orders.length === 0, afterCancel && afterCancel.orders);

  // ---------- 16. limit order that would fill immediately is rejected ----------
  const badLim = await new Promise(res => {
    s.emit('order', { side: 1, price: afterCancel.price * 1.05, kind: 'limit' }, r => res(r));
    setTimeout(() => res(null), 6000);
  });
  check('immediately-fillable limit rejected', !!(badLim && badLim.error), badLim);

  // ---------- 17. leaderboard ordering ----------
  const lb = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 6000); });
  check('leaderboard has both players', !!lb && lb.board.length === 2, lb && lb.board.length);
  check('leaderboard sorted by equity desc', !!lb && lb.board.length === 2 && lb.board[0].equity >= lb.board[1].equity, lb && lb.board.map(b => b.equity));

  // ---------- 18. leave room ----------
  s.emit('leave');
  await wait(800);
  const afterLeave = await new Promise(res => { s.on('room', r => res(r)); setTimeout(() => res(null), 2500); });
  check('no room updates after leaving', afterLeave === null, afterLeave);

  s.close(); s2.close();

  // ---------- 19. clean up test users ----------
  try {
    const mongoose = require('D:/SE/gold-royale/goldroyale/node_modules/mongoose');
    require('D:/SE/gold-royale/goldroyale/node_modules/dotenv').config({ path: 'D:/SE/gold-royale/goldroyale/.env' });
    await mongoose.connect(process.env.MONGODB_URI);
    const res = await mongoose.connection.db.collection('users').deleteMany({ email: { $regex: '^[txd][0-9]*@example\\.com$' } });
    log('  cleanup: removed ' + res.deletedCount + ' test users');
    await mongoose.disconnect();
  } catch (e) { log('  cleanup skipped: ' + e.message); }

  log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e); process.exit(1); });
