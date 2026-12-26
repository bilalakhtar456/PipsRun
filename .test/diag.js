const { io } = require('D:/SE/gold-royale/goldroyale/node_modules/socket.io-client');
const BASE = 'http://localhost:3100';

(async () => {
  const reg = await fetch(BASE + '/api/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Diag', username: `d${Date.now() % 100000}`, email: `d${Date.now()}@example.com`, password: 'supersecret1' })
  });
  const token = (await reg.json()).token;
  const s = io(BASE, { transports: ['websocket'], auth: { token } });
  await new Promise(r => s.on('connect', r));

  s.onAny((ev, ...a) => { if (ev !== 'kline') console.log('EVENT', ev, JSON.stringify(a).slice(0, 200)); });
  s.on('kline', m => console.log('KLINE', m.symbol, m.interval, 'close=' + m.candle.c));

  s.emit('chart', { symbol: 'PAXGUSDT', interval: '1m' }, r => {
    console.log('CHART ACK ok=' + r.ok + ' candles=' + (r.candles || []).length + ' lastT=' + (r.candles || []).slice(-1)[0]);
  });
  setTimeout(() => { s.close(); process.exit(0); }, 25000);
})();
