require('dns').setServers(['8.8.8.8','1.1.1.1']);
require('dotenv').config();
const mongoose=require('mongoose'),jwt=require('jsonwebtoken'),{router,User}=require('./auth');
const express=require('express'),http=require('http'),path=require('path'),{Server}=require('socket.io');
const WebSocket=require('ws');
const app=express(),srv=http.createServer(app),io=new Server(srv);
app.use(express.static(path.join(__dirname,'public')));
app.use('/api',router);

io.use((s,next)=>{
  const t=s.handshake.auth&&s.handshake.auth.token;
  if(!t){s.user=null;return next()}          // guests may watch the market, but not trade
  try{s.user=jwt.verify(t,process.env.JWT_SECRET);next()}catch{next(new Error('auth'))}
});

const SYMBOLS={
  PAXGUSDT:{name:'Gold',pair:'XAU/USD',short:'XAU',tick:2,ccy:'$',lotSize:100,lotUnit:'oz',pipSize:0.10},
  BTCUSDT:{name:'Bitcoin',pair:'BTC/USD',short:'BTC',tick:2,ccy:'$',lotSize:1,lotUnit:'BTC',pipSize:1.00},
  EURUSDT:{name:'Euro',pair:'EUR/USD',short:'EUR',tick:4,ccy:'$',lotSize:100000,lotUnit:'EUR',pipSize:0.0001}
};
const MIN_LOT=0.01;
const INTERVALS=['1m','5m','15m','1h','4h','1d'];
const START=10000,LEVERAGE=20,MAXLEV=25,MAXCANDLES=400,MAX_MINUTES=43200;
const API='https://data-api.binance.vision/api/v3';
const prices={},stats={},candles={},rooms={};

const series=(sym,iv)=>((candles[sym]??={})[iv]??=[]);

/* ---------------- live market feed (Binance) ---------------- */
let ws=null,wsAlive=false,lastMsg=0,restBusy=false,updTimer=null,pending=new Set();

function pushKline(sym,iv,c){
  const arr=series(sym,iv),last=arr[arr.length-1];
  if(last&&last.t===c.t)arr[arr.length-1]=c;
  else{arr.push(c);if(arr.length>MAXCANDLES)arr.shift()}
  if(iv==='1m')prices[sym]={p:c.c,at:Date.now()};
  for(const sk of io.sockets.sockets.values())
    if(sk.sub&&sk.sub.symbol===sym&&sk.sub.interval===iv)sk.emit('kline',{symbol:sym,interval:iv,candle:c});
  pending.add(sym);scheduleUpdate();
}

function connectFeed(){
  const streams=Object.keys(SYMBOLS).flatMap(s=>INTERVALS.map(i=>`${s.toLowerCase()}@kline_${i}`)).join('/');
  try{ws=new WebSocket('wss://data-stream.binance.vision/stream?streams='+streams)}catch(e){return setTimeout(connectFeed,3000)}
  ws.on('open',()=>{wsAlive=true;lastMsg=Date.now();console.log('market feed: live')});
  ws.on('message',raw=>{
    lastMsg=Date.now();wsAlive=true;
    let d;try{d=JSON.parse(raw)}catch{return}
    const k=d&&d.data&&d.data.k;if(!k)return;
    pushKline(k.s,k.i,{t:k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.v});
  });
  ws.on('error',e=>{wsAlive=false;console.error('market feed:',e.message)});
  ws.on('close',()=>{wsAlive=false;setTimeout(connectFeed,3000)});
}

async function backfill(){
  const jobs=[];
  for(const sym of Object.keys(SYMBOLS))for(const iv of INTERVALS)jobs.push((async()=>{
    try{
      const r=await fetch(`${API}/klines?symbol=${sym}&interval=${iv}&limit=300`,{signal:AbortSignal.timeout(9000)});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const a=await r.json(),arr=series(sym,iv);arr.length=0;
      for(const k of a)arr.push({t:k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4],v:+k[5]});
      if(iv==='1m'&&a.length)prices[sym]={p:+a[a.length-1][4],at:Date.now()};
    }catch(e){console.error('backfill',sym,iv,e.message)}
  })());
  await Promise.all(jobs);
}

async function pollPrices(){
  try{
    const q=encodeURIComponent(JSON.stringify(Object.keys(SYMBOLS)));
    const r=await fetch(`${API}/ticker/price?symbols=${q}`,{signal:AbortSignal.timeout(5000)});
    if(!r.ok)throw new Error('HTTP '+r.status);
    for(const t of await r.json()){
      const p=+t.price;
      prices[t.symbol]={p,at:Date.now()};
      const arr=series(t.symbol,'1m'),last=arr[arr.length-1];
      if(!last||Date.now()-last.t>120000)continue;
      if(p>last.h)last.h=p;
      if(p<last.l)last.l=p;
      last.c=p;
      for(const sk of io.sockets.sockets.values())
        if(sk.sub&&sk.sub.symbol===t.symbol&&sk.sub.interval==='1m')
          sk.emit('kline',{symbol:t.symbol,interval:'1m',candle:{t:last.t,o:last.o,h:last.h,l:last.l,c:last.c,v:last.v}});
    }
  }catch(e){/* price feed is best-effort; the websocket covers it */}
}

function buildStats(){
  const out={};
  for(const sym of Object.keys(SYMBOLS)){
    if(!stats[sym])continue;
    const arr=series(sym,'1m');
    out[sym]={...stats[sym],spark:arr.slice(-48).map(c=>c.c)};
  }
  return out;
}

async function pollStats(){
  try{
    const q=encodeURIComponent(JSON.stringify(Object.keys(SYMBOLS)));
    const r=await fetch(`${API}/ticker/24hr?symbols=${q}`,{signal:AbortSignal.timeout(6000)});
    if(!r.ok)throw new Error('HTTP '+r.status);
    for(const t of await r.json())stats[t.symbol]={p:+t.lastPrice,ch:+t.priceChangePercent,hi:+t.highPrice,lo:+t.lowPrice,v:+t.quoteVolume};
    io.emit('stats',buildStats());
  }catch(e){console.error('stats:',e.message)}
}

// REST fallback when the websocket is unreachable
async function restPoll(){
  if(restBusy)return;restBusy=true;
  try{
    for(const sym of Object.keys(SYMBOLS))for(const iv of INTERVALS){
      try{
        const r=await fetch(`${API}/klines?symbol=${sym}&interval=${iv}&limit=1`,{signal:AbortSignal.timeout(5000)});
        if(!r.ok)continue;
        const a=await r.json();if(!a.length)continue;
        const k=a[0];
        pushKline(sym,iv,{t:k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4],v:+k[5]});
      }catch{}
    }
  }finally{restBusy=false}
}

function scheduleUpdate(){
  if(updTimer)return;
  updTimer=setTimeout(()=>{
    updTimer=null;const syms=new Set(pending);pending.clear();
    for(const r of Object.values(rooms))if(syms.has(r.symbol))update(r);
  },200);
}
setInterval(()=>{if(!wsAlive&&Date.now()-lastMsg>12000)restPoll()},3000).unref();
setInterval(pollPrices,2000).unref();
setInterval(pollStats,10000).unref();

/* ---------------- trading engine ---------------- */
const ORDER_KINDS=['market','buy_limit','sell_limit','buy_stop','sell_stop'];
const KIND_LABEL={market:'Market',buy_limit:'Buy Limit',sell_limit:'Sell Limit',buy_stop:'Buy Stop',sell_stop:'Sell Stop'};

const fresh=s=>prices[s]&&Date.now()-prices[s].at<8000;
const pnl=(pl,p)=>pl.pos?(p-pl.pos.entry)*pl.pos.units*pl.pos.side:0;
const equity=(pl,p)=>pl.cash+pnl(pl,p);
const numOrNull=v=>{if(v===null||v===undefined||v==='')return null;const n=+v;return Number.isFinite(n)&&n>0?n:null};

function recordTrade(pl,entry,exit,side,units,lots,amount,reason){
  pl.trades=pl.trades||[];
  pl.trades.unshift({side,entry,exit,units,lots,pnl:amount,reason,at:Date.now()});
  if(pl.trades.length>12)pl.trades.length=12;
}

function close(pl,p,reason){
  if(!pl.pos)return 0;
  const pos=pl.pos,realized=pnl(pl,p);
  pl.cash=pl.cash+realized;
  pl.pos=null;
  recordTrade(pl,pos.entry,p,pos.side,pos.units,pos.lots||0,realized,reason||'Manual');
  if(reason&&reason!=='Liquidation')
    io.to(pl.sid).emit('closed',{reason,price:p,pnl:realized,side:pos.side,lots:pos.lots||0});
  return realized;
}

function validateSlTp(side,refPrice,sl,tp){
  if(sl!==null){
    if(side>0&&sl>=refPrice)return 'Stop Loss for a Buy must be below current/entry price.';
    if(side<0&&sl<=refPrice)return 'Stop Loss for a Sell must be above current/entry price.';
  }
  if(tp!==null){
    if(side>0&&tp<=refPrice)return 'Take Profit for a Buy must be above current/entry price.';
    if(side<0&&tp>=refPrice)return 'Take Profit for a Sell must be below current/entry price.';
  }
  return null;
}

function resolveSize(symbol,cash,lev,entry,rawLots){
  const spec=SYMBOLS[symbol];
  if(!spec)return {error:'Unknown market.'};
  const maxNotional=cash*lev;
  if(rawLots===null||rawLots===undefined||rawLots===''){
    const units=maxNotional/entry;
    return {units,lots:+(units/spec.lotSize).toFixed(4),notional:maxNotional,margin:cash};
  }
  const lots=+rawLots;
  if(!(Number.isFinite(lots)&&lots>=MIN_LOT))return {error:`Minimum lot size is ${MIN_LOT}.`};
  const units=lots*spec.lotSize;
  const notional=units*entry;
  const margin=notional/lev;
  if(margin>cash+0.01)return {error:`Insufficient margin. Need $${margin.toFixed(2)}, available $${cash.toFixed(2)}.`};
  return {units,lots:+lots.toFixed(4),notional,margin};
}

function fill(pl,o,p,symbol,roomLev){
  const kind=o.kind||'market';
  let entry=p;
  if(kind==='buy_limit')entry=Math.min(o.price,p);
  else if(kind==='sell_limit')entry=Math.max(o.price,p);
  else if(kind==='buy_stop')entry=Math.max(o.price,p);
  else if(kind==='sell_stop')entry=Math.min(o.price,p);
  const lev=roomLev||LEVERAGE;
  const sz=resolveSize(symbol,pl.cash,lev,entry,o.lots);
  if(sz.error){io.to(pl.sid).emit('orderRejected',{reason:sz.error,kind});return false}
  const sl=numOrNull(o.sl),tp=numOrNull(o.tp);
  // Drop an attached SL/TP only if price gapped past it on fill
  const validSl=sl!==null&&((o.side>0&&sl<entry)||(o.side<0&&sl>entry))?sl:null;
  const validTp=tp!==null&&((o.side>0&&tp>entry)||(o.side<0&&tp<entry))?tp:null;
  pl.pos={side:o.side,entry,units:sz.units,lots:sz.lots,margin:sz.margin,sl:validSl,tp:validTp,openedAt:Date.now()};
  io.to(pl.sid).emit('filled',{side:o.side,price:entry,kind,lots:sz.lots,sl:validSl,tp:validTp});
  return true;
}

function triggerPending(o,p){
  if(o.kind==='buy_limit'||o.kind==='limit'&&o.side>0)return p<=o.price;
  if(o.kind==='sell_limit'||o.kind==='limit'&&o.side<0)return p>=o.price;
  if(o.kind==='buy_stop')return p>=o.price;
  if(o.kind==='sell_stop')return p<=o.price;
  return false;
}

function checkOrders(room,p){
  for(const pl of room.players.values()){
    if(pl.out||!pl.orders.length)continue;
    const keep=[];
    for(const o of pl.orders){
      if(!pl.pos&&triggerPending(o,p))fill(pl,o,p,room.symbol,room.leverage);
      else keep.push(o);
    }
    pl.orders=keep;
  }
}

function checkSlTp(room,p){
  for(const pl of room.players.values()){
    if(pl.out||!pl.pos)continue;
    const {side,sl,tp}=pl.pos;
    if(side>0){
      if(tp!==null&&p>=tp)close(pl,p,'Take Profit');
      else if(sl!==null&&p<=sl)close(pl,p,'Stop Loss');
    }else{
      if(tp!==null&&p<=tp)close(pl,p,'Take Profit');
      else if(sl!==null&&p>=sl)close(pl,p,'Stop Loss');
    }
  }
}

function update(room){
  const p=prices[room.symbol]&&prices[room.symbol].p;
  if(room.state==='live'&&fresh(room.symbol)){
    checkOrders(room,p);
    checkSlTp(room,p);
    for(const pl of room.players.values())
      if(!pl.out&&equity(pl,p)<=START/2){close(pl,p,'Liquidation');pl.out=true;io.to(pl.sid).emit('out',{reason:'Liquidation'})}
    if(Date.now()>=room.endsAt){room.players.forEach(pl=>{if(pl.pos)close(pl,p,'Time up')});room.state='done'}
  }
  const board=[...room.players.values()]
    .map(pl=>({id:pl.id,name:pl.name,equity:equity(pl,p),out:pl.out,pnl:pnl(pl,p)}))
    .sort((a,b)=>a.out-b.out||b.equity-a.equity);
  for(const pl of room.players.values()){
    const eq=equity(pl,p);
    const usedMargin=pl.pos?(pl.pos.margin||0):0;
    const freeMargin=Math.max(0,eq-usedMargin);
    const marginLevel=usedMargin>0?(eq/usedMargin)*100:null;
    io.to(pl.sid).emit('room',{code:room.code,state:room.state,name:SYMBOLS[room.symbol].name,pair:SYMBOLS[room.symbol].pair,
      symbol:room.symbol,lotSize:SYMBOLS[room.symbol].lotSize,lotUnit:SYMBOLS[room.symbol].lotUnit,pipSize:SYMBOLS[room.symbol].pipSize,
      price:p,left:Math.max(0,room.endsAt-Date.now()),host:room.host===pl.id,me:pl.id,pos:pl.pos,pnl:pnl(pl,p),
      equity:eq,cash:pl.cash,margin:usedMargin,freeMargin,marginLevel,startCash:START,
      maxFactor:room.leverage||LEVERAGE,orders:pl.orders,trades:pl.trades||[],board});
  }
}

/* ---------------- socket events ---------------- */
io.on('connection',s=>{
  let room,me;
  const initStats=buildStats();
  if(Object.keys(initStats).length)s.emit('stats',initStats);
  const join=(r,ack)=>{
    if([...r.players.values()].some(pl=>pl.uid===s.user.id))return ack({error:'You are already in this room.'});
    me={id:s.id,sid:s.id,uid:s.user.id,name:s.user.username,cash:START,pos:null,out:false,lev:LEVERAGE,orders:[],trades:[]};
    room=r;r.players.set(me.id,me);ack({ok:true});update(r);
  };
  s.on('create',({symbol,minutes}={},ack)=>{
    if(typeof ack!=='function')return;
    if(room)return ack({error:'You are already in a room.'});
    if(!s.user)return ack({error:'Log in to create a room.'});
    if(!SYMBOLS[symbol])return ack({error:'Unknown market.'});
    let code;do code=Math.random().toString(36).slice(2,7).toUpperCase();while(rooms[code]);
    rooms[code]={code,symbol,minutes:Math.min(MAX_MINUTES,Math.max(1,Math.round(+minutes)||5)),leverage:LEVERAGE,state:'lobby',endsAt:0,host:s.id,players:new Map()};
    join(rooms[code],ack);
  });
  s.on('join',({code}={},ack)=>{
    if(typeof ack!=='function')return;
    if(room)return ack({error:'You are already in a room.'});
    if(!s.user)return ack({error:'Log in to join a room.'});
    const r=rooms[String(code||'').trim().toUpperCase()];
    if(!r)return ack({error:'No room with that code.'});
    if(r.state!=='lobby')return ack({error:'That battle already started.'});
    if(r.players.size>=50)return ack({error:'Room is full.'});
    join(r,ack);
  });
  s.on('start',()=>{
    if(s.user&&room&&room.host===me.id&&room.state==='lobby'&&fresh(room.symbol)){
      room.state='live';room.endsAt=Date.now()+room.minutes*60000;update(room);
    }
  });
  s.on('chart',({symbol,interval}={},ack)=>{
    if(typeof ack!=='function'||!SYMBOLS[symbol]||!INTERVALS.includes(interval))return;
    s.sub={symbol,interval};
    ack({ok:true,candles:series(symbol,interval).slice(-300),price:prices[symbol]&&prices[symbol].p});
  });
  s.on('lev',()=>{/* account factor is fixed constant per battle */});
  s.on('leave',()=>{
    if(!room||!me)return;
    const leaving=room;
    leaving.players.delete(me.id);
    if(leaving.host===me.id)leaving.host=leaving.players.keys().next().value;
    if(leaving.players.size===0)delete rooms[leaving.code];
    else update(leaving);
    room=null;me=null;
  });
  s.on('trade',(side,ack)=>{
    const say=m=>{if(typeof ack==='function')ack(m)};
    if(!s.user||!room||room.state!=='live'||me.out||Date.now()>=room.endsAt||!fresh(room.symbol))return say({error:'Trading is closed.'});
    const p=prices[room.symbol].p;
    if(side===0){
      if(!me.pos)return say({error:'No open position.'});
      close(me,p,'Manual');say({ok:true,msg:'Position closed at '+p});update(room);
    }else if(side===1||side===-1){
      if(me.pos)return say({error:'You already have an open position.'});
      if(!fill(me,{side,price:p,kind:'market'},p,room.symbol,room.leverage))return say({error:'Insufficient margin.'});
      say({ok:true,msg:(side>0?'Long':'Short')+' opened at '+p});update(room);
    }
  });
  s.on('order',(o,ack)=>{
    const say=m=>{if(typeof ack==='function')ack(m)};
    if(!s.user||!room||room.state!=='live'||me.out||Date.now()>=room.endsAt||!fresh(room.symbol))return say({error:'Trading is closed.'});
    if(!o)return say({error:'Invalid order.'});
    if(me.pos)return say({error:'Close your position first.'});
    const p=prices[room.symbol].p;
    let kind=String(o.kind||'market');
    let side=+o.side;
    if(kind==='limit')kind=side>0?'buy_limit':'sell_limit';
    if(!ORDER_KINDS.includes(kind))return say({error:'Unknown order type.'});
    if(kind==='buy_limit'||kind==='buy_stop')side=1;
    else if(kind==='sell_limit'||kind==='sell_stop')side=-1;
    if(side!==1&&side!==-1)return say({error:'Bad side.'});

    const sl=numOrNull(o.sl),tp=numOrNull(o.tp);
    const refPrice=kind==='market'?p:+o.price;
    const roomLev=room.leverage||LEVERAGE;

    if(kind==='market'){
      const sz=resolveSize(room.symbol,me.cash,roomLev,p,o.lots);
      if(sz.error)return say({error:sz.error});
      const sltpErr=validateSlTp(side,p,sl,tp);
      if(sltpErr)return say({error:sltpErr});
      fill(me,{side,price:p,kind:'market',lots:o.lots,sl,tp},p,room.symbol,roomLev);
      say({ok:true,msg:(side>0?'Buy':'Sell')+' '+sz.lots+' lots filled at '+p});
      update(room);return;
    }

    if(!(Number.isFinite(refPrice)&&refPrice>0))return say({error:'Enter a valid trigger price.'});
    if(kind==='buy_limit'&&refPrice>=p)return say({error:'Buy Limit must be below current price.'});
    if(kind==='sell_limit'&&refPrice<=p)return say({error:'Sell Limit must be above current price.'});
    if(kind==='buy_stop'&&refPrice<=p)return say({error:'Buy Stop must be above current price.'});
    if(kind==='sell_stop'&&refPrice>=p)return say({error:'Sell Stop must be below current price.'});
    const sz=resolveSize(room.symbol,me.cash,roomLev,refPrice,o.lots);
    if(sz.error)return say({error:sz.error});
    const sltpErr=validateSlTp(side,refPrice,sl,tp);
    if(sltpErr)return say({error:sltpErr});

    me.orders.push({id:Date.now()+'-'+Math.random().toString(36).slice(2,7),side,price:refPrice,lots:sz.lots,kind,sl,tp});
    say({ok:true,msg:KIND_LABEL[kind]+' '+sz.lots+' lots placed at '+refPrice});
    update(room);
  });
  s.on('sltp',(o,ack)=>{
    const say=m=>{if(typeof ack==='function')ack(m)};
    if(!s.user||!room||room.state!=='live'||me.out||!me.pos||!fresh(room.symbol))return say({error:'No active position.'});
    const p=prices[room.symbol].p;
    const sl=numOrNull(o&&o.sl),tp=numOrNull(o&&o.tp);
    const err=validateSlTp(me.pos.side,p,sl,tp);
    if(err)return say({error:err});
    me.pos.sl=sl;me.pos.tp=tp;
    say({ok:true,msg:'SL / TP updated.'});
    update(room);
  });
  s.on('modifyOrder',(o,ack)=>{
    const say=m=>{if(typeof ack==='function')ack(m)};
    if(!s.user||!room||room.state!=='live'||me.out||!fresh(room.symbol))return say({error:'Trading is closed.'});
    const ord=o&&me.orders.find(x=>x.id===o.id);
    if(!ord)return say({error:'Order not found.'});
    const p=prices[room.symbol].p;
    const price=numOrNull(o.price);
    if(price===null)return say({error:'Invalid price.'});
    if(ord.kind==='buy_limit'&&price>=p)return say({error:'Buy Limit must stay below current price.'});
    if(ord.kind==='sell_limit'&&price<=p)return say({error:'Sell Limit must stay above current price.'});
    if(ord.kind==='buy_stop'&&price<=p)return say({error:'Buy Stop must stay above current price.'});
    if(ord.kind==='sell_stop'&&price>=p)return say({error:'Sell Stop must stay below current price.'});
    const sl=o.sl!==undefined?numOrNull(o.sl):ord.sl;
    const tp=o.tp!==undefined?numOrNull(o.tp):ord.tp;
    const sltpErr=validateSlTp(ord.side,price,sl,tp);
    if(sltpErr)return say({error:sltpErr});
    ord.price=price;ord.sl=sl;ord.tp=tp;
    say({ok:true,msg:KIND_LABEL[ord.kind]+' moved to '+price});
    update(room);
  });
  s.on('cancel',id=>{
    if(!s.user||!me)return;
    const i=me.orders.findIndex(o=>o.id===id);
    if(i>=0){me.orders.splice(i,1);update(room)}
  });
  s.on('disconnect',()=>{
    if(!room)return;
    if(room.state==='lobby'){
      room.players.delete(me.id);
      if(room.host===me.id)room.host=room.players.keys().next().value;
    }
    if(![...room.players.values()].some(pl=>io.sockets.sockets.has(pl.sid)))delete rooms[room.code];
  });
});

(async()=>{
  if(!process.env.MONGODB_URI||!process.env.JWT_SECRET)throw new Error('Set MONGODB_URI and JWT_SECRET in .env');
  await mongoose.connect(process.env.MONGODB_URI);
  await User.init();
  await backfill();
  connectFeed();
  pollStats();
  srv.listen(process.env.PORT||3000,()=>console.log('http://localhost:'+(process.env.PORT||3000)));
})().catch(e=>{console.error(e.message);process.exit(1)});
