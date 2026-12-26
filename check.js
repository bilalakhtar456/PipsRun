const log = m => console.log(new Date().toLocaleTimeString(), m);
log('1 start');
require('dotenv').config();
log('2 env loaded: ' + !!process.env.MONGODB_URI);
const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
setTimeout(() => { log('TIMEOUT'); process.exit(1); }, 40000);
dns.resolveSrv('_mongodb._tcp.cluster0.wuljj3w.mongodb.net', (e, r) => {
  if (e) return log('3 DNS failed: ' + e.code);
  log('3 DNS ok: ' + r[0].name);
  const s = require('net').connect(27017, r[0].name);
  s.setTimeout(10000, () => { log('4 port 27017 blocked (timeout)'); process.exit(1); });
  s.on('error', x => { log('4 port error: ' + x.code); process.exit(1); });
  s.on('connect', async () => {
    log('4 port open');
    s.destroy();
    try {
      await require('mongoose').connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
      log('5 DB OK');
    } catch (x) { log('5 DB error: ' + x.message); }
    process.exit();
  });
});
