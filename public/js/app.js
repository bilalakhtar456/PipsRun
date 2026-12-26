/* ============================================================
   Gold Royale — client app
   ============================================================ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var s = window.io({ autoConnect: false });

  var SYMBOLS = [
    { id: 'PAXGUSDT', name: 'Gold', pair: 'XAU/USD', short: 'XAU', icon: 'Au', tick: 2, lotSize: 100, lotUnit: 'oz', pipSize: 0.10 },
    { id: 'BTCUSDT', name: 'Bitcoin', pair: 'BTC/USD', short: 'BTC', icon: '₿', tick: 2, lotSize: 1, lotUnit: 'BTC', pipSize: 1.00 },
    { id: 'EURUSDT', name: 'Euro', pair: 'EUR/USD', short: 'EUR', icon: '€', tick: 4, lotSize: 100000, lotUnit: 'EUR', pipSize: 0.0001 }
  ];
  var INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];

  var authMode = 'signup';
  var chartSymbol = null, chartInterval = '1m', ordMode = 'market', pendingKind = 'buy_limit';
  var gameLeft = 0, gameState = '', lastPrice = {}, hist = {}, currentRoomCode = '', currentCash = 10000;
  var currentRoom = null, lastPosKey = '';
  var heroIdx = 0, heroTimer = null;
  var loggedIn = false;

  /* ---------------- helpers ---------------- */
  function symInfo(id) {
    return SYMBOLS.filter(function (x) { return x.id === id; })[0] || { id: id, name: id, short: id, icon: '?', tick: 2 };
  }
  function symTick(id) { return symInfo(id).tick || 2; }
  function money(v, tick) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: tick || 2, maximumFractionDigits: tick || 2 });
  }
  function shortMoney(v) {
    var a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(2);
  }
  function signed(v, tick) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return (v > 0 ? '+' : '') + money(v, tick);
  }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function toast(msg, kind) {
    var icons = { good: '✓', bad: '!', info: 'i' };
    var t = el('div', 'toast' + (kind ? ' ' + kind : ''));
    t.appendChild(el('span', 'ti', icons[kind] || 'i'));
    t.appendChild(el('span', '', msg));
    $('toasts').appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .3s, transform .3s';
      t.style.opacity = '0'; t.style.transform = 'translateX(20px)';
      setTimeout(function () { t.remove(); }, 320);
    }, 3800);
  }
  function showView(id) {
    ['viewLanding', 'viewAuth', 'viewLobby', 'viewGame'].forEach(function (v) {
      $(v).classList.toggle('on', v === id);
    });
    if (id === 'viewGame') setTimeout(function () { GRChart.resize(); }, 60);
  }
  function setUserChip() {
    var name = localStorage.username || '';
    $('userName').textContent = '@' + name;
    $('userAv').textContent = name.slice(0, 2) || '–';
    $('userArea').classList.remove('hidden');
    $('anonArea').classList.add('hidden');
  }

  /* ---------------- sparklines ---------------- */
  function drawSpark(cv, data, up) {
    if (!cv) return;
    var w = cv.clientWidth || 240, h = cv.clientHeight || 38, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!data || data.length < 2) return;
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < data.length; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
    var span = (hi - lo) || 1, pad = 4;
    var col = up ? '#0ecb81' : '#f6465d';
    var pts = data.map(function (v, i) {
      return [i / (data.length - 1) * w, h - pad - ((v - lo) / span) * (h - pad * 2)];
    });
    var g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, up ? 'rgba(14,203,129,.28)' : 'rgba(246,70,93,.26)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], h);
    pts.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
    ctx.lineTo(pts[pts.length - 1][0], h);
    ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath();
    pts.forEach(function (p, i) { i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    ctx.strokeStyle = col; ctx.lineWidth = 1.7; ctx.lineJoin = 'round'; ctx.stroke();
    var last = pts[pts.length - 1];
    ctx.beginPath(); ctx.arc(last[0] - 1.5, last[1], 2.4, 0, 6.29);
    ctx.fillStyle = col; ctx.fill();
  }

  /* ---------------- auth ---------------- */
  function setAuthMode(mode) {
    authMode = mode;
    var sign = mode === 'signup';
    $('tabLogin').classList.toggle('on', !sign);
    $('tabSignup').classList.toggle('on', sign);
    $('nameField').classList.toggle('hidden', !sign);
    $('userField').classList.toggle('hidden', !sign);
    $('authHead').textContent = sign ? 'Create your account' : 'Welcome back';
    $('authSub').textContent = sign ? 'Takes 20 seconds. No card, no deposit, no risk.' : 'Log in to jump into your next battle.';
    var b = $('submitAuth');
    b.className = 'btn ' + (sign ? 'btn-register' : 'btn-solid') + ' btn-block btn-lg';
    b.textContent = sign ? 'Create my account' : 'Log in';
    $('authErr').textContent = '';
    $('authAltTxt').textContent = sign ? 'Already trading with us?' : 'New to Gold Royale?';
    $('authSwitch').textContent = sign ? 'Log in instead' : 'Create a free account';
    $('password').setAttribute('autocomplete', sign ? 'new-password' : 'current-password');
  }

  $('tabLogin').onclick = function () { setAuthMode('login'); };
  $('tabSignup').onclick = function () { setAuthMode('signup'); };
  $('authSwitch').onclick = function () { setAuthMode(authMode === 'signup' ? 'login' : 'signup'); };
  $('topRegister').onclick = function () { setAuthMode('signup'); showView('viewAuth'); };
  $('heroRegister').onclick = function () { setAuthMode('signup'); showView('viewAuth'); };
  $('heroLogin').onclick = function () { setAuthMode('login'); showView('viewAuth'); };
  $('topLogin').onclick = function () { setAuthMode('login'); showView('viewAuth'); };

  ['fullname', 'username', 'email', 'password'].forEach(function (id) {
    $(id).addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('submitAuth').click();
    });
  });

  $('submitAuth').onclick = async function () {
    var b = $('submitAuth');
    b.dataset.busy = '1'; b.disabled = true;
    $('authErr').textContent = '';
    try {
      var res = await fetch('/api/' + (authMode === 'signup' ? 'signup' : 'login'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: $('fullname').value, username: $('username').value,
          email: $('email').value, password: $('password').value
        })
      });
      var d = await res.json();
      if (!res.ok) { $('authErr').textContent = d.error || 'Something went wrong.'; return; }
      localStorage.token = d.token; localStorage.username = d.username;
      loggedIn = true; setUserChip();
      $('password').value = '';
      toast(authMode === 'signup' ? 'Account created. Welcome to Gold Royale!' : 'Welcome back, ' + d.username + '!', 'good');
      if (s.connected) s.disconnect();
      s.auth = { token: d.token };
      s.connect();
      showView('viewLobby');
    } catch (e) {
      $('authErr').textContent = 'Could not reach the server.';
    } finally {
      b.dataset.busy = ''; b.disabled = false;
    }
  };

  $('logout').onclick = function () {
    localStorage.removeItem('token'); localStorage.removeItem('username');
    loggedIn = false; location.reload();
  };

  /* ---------------- socket ---------------- */
  function connect() {
    s.auth = { token: localStorage.token || undefined };
    s.connect();
  }

  s.on('connect', function () {
    $('feedChip').className = 'chip live';
    $('feedTxt').textContent = 'Market live';
    if ($('chartState')) { $('chartState').className = 'chip live'; $('chartState').textContent = (GRChart.mode() === 'tv' ? 'TradingView · ' : 'Live · ') + chartInterval; }
    if (localStorage.token) {
      loggedIn = true; setUserChip();
      if ($('viewLanding').classList.contains('on')) showView('viewLobby');
    }
  });

  s.on('connect_error', function (e) {
    if (e.message === 'auth') { localStorage.clear(); location.reload(); return; }
    $('feedChip').className = 'chip off';
    $('feedTxt').textContent = 'Reconnecting…';
    if ($('chartState')) { $('chartState').className = 'chip off'; $('chartState').textContent = 'Reconnecting…'; }
  });

  s.on('disconnect', function () {
    $('feedChip').className = 'chip off';
    $('feedTxt').textContent = 'Reconnecting…';
    if ($('chartState')) { $('chartState').className = 'chip off'; $('chartState').textContent = 'Offline'; }
  });

  s.on('stats', function (all) {
    window.__stats = all;
    for (var sym in all) {
      var st = all[sym];
      if (Array.isArray(st.spark) && st.spark.length > 1) {
        hist[sym] = st.spark.slice(-160);
      } else {
        hist[sym] = hist[sym] || [];
        hist[sym].push(st.p);
        if (hist[sym].length > 160) hist[sym].shift();
      }
    }
    renderTicker(all);
    renderHero();
    renderLobbyCards(all);
    if (chartSymbol) renderGameStats(all[chartSymbol]);
  });

  /* ---------------- landing ---------------- */
  function renderTicker(all) {
    var track = $('tickerTrack');
    if (!track) return;
    var items = '';
    for (var i = 0; i < SYMBOLS.length; i++) {
      var sym = SYMBOLS[i], st = all[sym.id];
      if (!st) continue;
      var up = st.ch >= 0;
      items += '<div class="tk"><b>' + sym.name + '</b>' +
        '<span class="tk-px ' + (up ? 'up' : 'down') + '">' + money(st.p, sym.tick) + '</span>' +
        '<span class="' + (up ? 'up' : 'down') + '" style="font-size:.82rem;font-weight:700">' +
        (up ? '▲' : '▼') + ' ' + Math.abs(st.ch).toFixed(2) + '%</span></div>';
    }
    if (!items) return;
    var half = items + items + items + items;
    track.innerHTML = half + half; // duplicated for a seamless ultrawide marquee
  }

  function renderHero() {
    var sym = SYMBOLS[heroIdx];
    var st = (window.__stats || {})[sym.id];
    if (!st) return;
    var up = st.ch >= 0;
    $('heroSymName').textContent = sym.name + ' · ' + (sym.pair || sym.short + '/USD');
    $('heroPrice').textContent = '$' + money(st.p, sym.tick);
    $('heroCh').textContent = (up ? '▲ ' : '▼ ') + Math.abs(st.ch).toFixed(2) + '%';
    $('heroCh').className = 'num ' + (up ? 'up' : 'down');
    $('heroHi').textContent = '$' + money(st.hi, sym.tick);
    drawSpark($('heroSpark'), hist[sym.id], up);
  }

  /* ---------------- lobby ---------------- */
  var chosenSymbol = 'PAXGUSDT';

  function buildLobbyCards() {
    var grid = $('symGrid');
    grid.innerHTML = '';
    SYMBOLS.forEach(function (sym) {
      var b = el('button', 'sym' + (sym.id === chosenSymbol ? ' on' : ''));
      b.dataset.sym = sym.id;
      b.innerHTML = '<div class="sy">' + sym.short + '</div><div class="sn">' + sym.name + '</div>' +
        '<div class="sp">—</div><div class="sc">—</div><canvas></canvas>';
      b.onclick = function () {
        chosenSymbol = sym.id;
        Array.prototype.forEach.call(grid.children, function (c) { c.classList.toggle('on', c.dataset.sym === sym.id); });
        renderLobbyCards(window.__stats || {});
      };
      grid.appendChild(b);
    });
  }

  function renderLobbyCards(all) {
    window.__stats = all;
    var cards = $('symGrid').children;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i], sym = SYMBOLS.filter(function (x) { return x.id === c.dataset.sym; })[0];
      var st = all[sym.id];
      if (!st) continue;
      var up = st.ch >= 0;
      c.querySelector('.sp').textContent = '$' + money(st.p, sym.tick);
      c.querySelector('.sp').className = 'sp ' + (up ? 'up' : 'down');
      var sc = c.querySelector('.sc');
      sc.textContent = (up ? '▲ ' : '▼ ') + Math.abs(st.ch).toFixed(2) + '%';
      sc.className = 'sc ' + (up ? 'up' : 'down');
      drawSpark(c.querySelector('canvas'), hist[sym.id], up);
    }
  }

  var DURATIONS = [1, 5, 15, 30, 60, 240, 720, 1440, 4320, 10080, 20160, 43200];
  var MAX_MINUTES = 43200;
  var selectedMinutes = 5;

  function fmtDuration(m) {
    if (m === 43200) return '1 month';
    if (m % 10080 === 0) { var w = m / 10080; return w + (w === 1 ? ' week' : ' weeks'); }
    if (m % 1440 === 0) { var d = m / 1440; return d + (d === 1 ? ' day' : ' days'); }
    if (m >= 1440) { var df = (m / 1440).toFixed(1).replace(/\.0$/, ''); return df + ' days'; }
    if (m >= 60) { var h = (m / 60).toFixed(1).replace(/\.0$/, ''); return h + (h === '1' ? ' hr' : ' hrs'); }
    return m + ' min';
  }

  function setBattleMinutes(m, fromCustom) {
    var clamped = Math.min(MAX_MINUTES, Math.max(1, Math.round(+m) || 5));
    selectedMinutes = clamped;
    $('minutesOut').textContent = fmtDuration(clamped);
    var idx = DURATIONS.indexOf(clamped);
    if (idx >= 0) {
      $('minutes').value = idx;
    } else {
      var nearest = 0;
      for (var i = 1; i < DURATIONS.length; i++) {
        if (Math.abs(DURATIONS[i] - clamped) < Math.abs(DURATIONS[nearest] - clamped)) nearest = i;
      }
      $('minutes').value = nearest;
    }
    Array.prototype.forEach.call($('minPresets').children, function (b) {
      b.classList.toggle('on', +b.dataset.m === clamped);
    });
    if (!fromCustom && $('durVal') && $('durUnit')) {
      if (clamped % 10080 === 0) { $('durUnit').value = '10080'; $('durVal').value = clamped / 10080; }
      else if (clamped % 1440 === 0) { $('durUnit').value = '1440'; $('durVal').value = clamped / 1440; }
      else if (clamped % 60 === 0) { $('durUnit').value = '60'; $('durVal').value = clamped / 60; }
      else { $('durUnit').value = '1'; $('durVal').value = clamped; }
    }
  }

  $('minutes').oninput = function () {
    setBattleMinutes(DURATIONS[+this.value] || 5, false);
  };
  $('minPresets').onclick = function (e) {
    var b = e.target.closest('.preset'); if (!b) return;
    setBattleMinutes(+b.dataset.m, false);
  };
  function syncCustomDuration() {
    var v = Math.max(1, Math.round(+$('durVal').value || 1));
    var u = +$('durUnit').value || 1;
    var total = Math.min(MAX_MINUTES, v * u);
    setBattleMinutes(total, true);
  }
  $('durVal').oninput = syncCustomDuration;
  $('durUnit').onchange = syncCustomDuration;
  setBattleMinutes(5, false);

  $('createRoom').onclick = function () {
    $('lobbyErr').textContent = '';
    s.emit('create', { symbol: chosenSymbol, minutes: selectedMinutes }, function (r) {
      if (r && r.error) { $('lobbyErr').textContent = r.error; return; }
      enterGame();
    });
  };
  $('joinRoom').onclick = function () {
    $('joinErr').textContent = '';
    var code = $('code').value.trim().toUpperCase();
    if (code.length !== 5) { $('joinErr').textContent = 'Room codes are 5 characters.'; return; }
    s.emit('join', { code: code }, function (r) {
      if (r && r.error) { $('joinErr').textContent = r.error; return; }
      enterGame();
    });
  };
  $('code').addEventListener('input', function () {
    this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  });

  $('shareBtn').onclick = function () {
    var txt = 'Join my Gold Royale battle! 🏆 Trading real market prices with virtual money. Sign up here: ' + location.origin;
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { toast('Invite copied to clipboard.', 'good'); });
    else toast('Copy this invite: ' + txt, 'info');
  };

  /* ---------------- game ---------------- */
  function enterGame() {
    showView('viewGame');
    $('gRoomChip').textContent = 'Room —';
    $('board').innerHTML = '';
  }

  var chartReady = false;
  function ensureChart(symbol, interval) {
    if (symbol) GRChart.setSymbol(symbol);
    if (interval) GRChart.setInterval(interval);
    if (chartReady) return;
    chartReady = true;
    if (!GRChart.init($('chart'))) { toast('Chart engine unavailable.', 'bad'); return; }
    GRChart.onLegend(function (l) {
      var el = $('chartLegend');
      if (!l) { el.innerHTML = ''; return; }
      var d = symTick(chartSymbol);
      var cls = l.chg === null ? '' : (l.chg >= 0 ? 'up' : 'down');
      var chg = l.chg === null ? '' : ' <b class="' + cls + '">' + (l.chg >= 0 ? '+' : '') + l.chg.toFixed(2) + '%</b>';
      el.innerHTML = '<span>O <b>' + money(l.o, d) + '</b></span>' +
        '<span>H <b>' + money(l.h, d) + '</b></span>' +
        '<span>L <b>' + money(l.l, d) + '</b></span>' +
        '<span>C <b>' + money(l.c, d) + '</b></span>' +
        '<span>' + GRChart.clock(l.t) + '</span>' + chg;
    });
    GRChart.onDragModify(function (ev) {
      if (!currentRoom || currentRoom.state !== 'live') return;
      if (ev.kind === 'tp' || ev.kind === 'sl') {
        var pos = currentRoom.pos;
        if (!pos) return;
        var nextSl = ev.kind === 'sl' ? ev.price : pos.sl;
        var nextTp = ev.kind === 'tp' ? ev.price : pos.tp;
        s.emit('sltp', { sl: nextSl, tp: nextTp }, function (r) {
          if (r && r.error) toast(r.error, 'bad');
          else toast((ev.kind === 'tp' ? 'Take Profit' : 'Stop Loss') + ' moved to $' + money(ev.price, symTick(chartSymbol)), 'good');
        });
      } else if (ev.kind === 'order') {
        s.emit('modifyOrder', { id: ev.id, price: ev.price }, function (r) {
          if (r && r.error) toast(r.error, 'bad');
          else toast(r.msg || 'Order updated.', 'good');
        });
      }
    });
  }

  function subscribe(symbol, interval) {
    chartSymbol = symbol; chartInterval = interval;
    GRChart.setSymbol(symbol);
    GRChart.setInterval(interval);
    renderGameStats((window.__stats || {})[symbol]);
    $('chartState').className = 'chip';
    $('chartState').textContent = 'Loading ' + interval + '…';
    s.emit('chart', { symbol: symbol, interval: interval }, function (r) {
      if (!r || !r.ok) return;
      GRChart.setData(r.candles || []);
      $('chartState').className = 'chip live';
      $('chartState').textContent = (GRChart.mode() === 'tv' ? 'TV Embed · ' : 'Pro · ') + interval;
    });
  }

  s.on('kline', function (m) {
    if (m.symbol === chartSymbol && m.interval === chartInterval) GRChart.update(m.candle);
  });

  $('tfGroup').onclick = function (e) {
    var b = e.target.closest('.tf'); if (!b) return;
    Array.prototype.forEach.call(this.children, function (c) { c.classList.toggle('on', c === b); });
    subscribe(chartSymbol, b.dataset.tf);
  };
  $('modeBtn').onclick = function () {
    var next = GRChart.mode() === 'tv' ? 'lite' : 'tv';
    GRChart.setMode(next);
    this.textContent = next === 'tv' ? 'TV Embed' : 'Pro Chart';
    this.classList.toggle('on', next === 'lite');
    $('fitBtn').style.display = next === 'lite' ? '' : 'none';
    $('chartState').textContent = (next === 'tv' ? 'TV Embed · ' : 'Pro · ') + chartInterval;
    toast(next === 'tv' ? 'TradingView iframe embed active (overlays paused).' : 'Pro Chart active — live PnL, SL/TP & draggable orders enabled.', 'info');
  };
  $('fitBtn').style.display = '';
  $('typeBtn').onclick = function () {
    var order = ['candles', 'line', 'area'];
    var next = order[(order.indexOf(GRChart.type()) + 1) % order.length];
    GRChart.setType(next);
    this.textContent = next === 'candles' ? '◫' : next === 'line' ? '📈' : '◭';
    toast('Chart type: ' + next, 'info');
  };
  $('fitBtn').onclick = function () { GRChart.fit(); };
  $('fsBtn').onclick = function () {
    var card = $('chart').closest('.chart-card');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (card.requestFullscreen) card.requestFullscreen();
  };
  document.addEventListener('fullscreenchange', function () { setTimeout(function () { GRChart.resize(); }, 120); });
  window.addEventListener('resize', function () { GRChart.resize(); });

  function symFactor() {
    return (currentRoom && currentRoom.maxFactor) || 20;
  }
  function getMaxLots() {
    var info = symInfo(chartSymbol || 'PAXGUSDT');
    var px = (currentRoom && currentRoom.price) || ((window.__stats || {})[info.id] || {}).p || 0;
    if (!px || !info.lotSize) return 1;
    var raw = (currentCash * symFactor()) / (px * info.lotSize);
    return Math.max(0.01, Math.floor(raw * 100) / 100);
  }
  function getLots() {
    var v = parseFloat($('lotInput').value);
    return (Number.isFinite(v) && v >= 0.01) ? Math.round(v * 100) / 100 : 0.01;
  }
  function setLots(v) {
    var maxL = getMaxLots();
    var next = Math.max(0.01, Math.min(maxL, Math.round(v * 100) / 100));
    $('lotInput').value = next.toFixed(2);
    syncLotChips(next, maxL);
    updateOrderEst();
  }
  function syncLotChips(lots, maxL) {
    Array.prototype.forEach.call($('lotPresets').children, function (b) {
      if (b.dataset.lot === 'max') b.classList.toggle('on', Math.abs(lots - maxL) < 0.005);
      else b.classList.toggle('on', Math.abs(lots - parseFloat(b.dataset.lot)) < 0.005);
    });
  }
  function updateOrderEst() {
    var info = symInfo(chartSymbol || 'PAXGUSDT');
    var lots = getLots();
    var px = (currentRoom && currentRoom.price) || ((window.__stats || {})[info.id] || {}).p || 0;
    var units = lots * (info.lotSize || 1);
    var notional = units * px;
    var margin = notional / symFactor();
    var pipVal = units * (info.pipSize || 0.1);
    var freeMargin = (currentRoom && currentRoom.freeMargin !== undefined) ? currentRoom.freeMargin : currentCash;
    if ($('lotUnitHint')) $('lotUnitHint').textContent = '1 lot = ' + info.lotSize.toLocaleString('en-US') + ' ' + info.lotUnit;
    if ($('estUnits')) $('estUnits').textContent = units.toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' ' + info.lotUnit;
    if ($('estPipVal')) $('estPipVal').textContent = '$' + money(pipVal, 2) + ' / pip';
    if ($('estMargin')) {
      $('estMargin').textContent = px ? '$' + money(margin, 2) : '—';
      $('estMargin').className = (px && margin > currentCash + 0.01) ? 'down' : '';
    }
    if ($('estCash')) $('estCash').textContent = '$' + money(freeMargin, 2);
    if ($('qbLev')) $('qbLev').textContent = lots.toFixed(2) + ' lot';
  }
  $('lotMinus').onclick = function () { setLots(getLots() - 0.01); };
  $('lotPlus').onclick = function () { setLots(getLots() + 0.01); };
  $('lotInput').addEventListener('input', function () {
    syncLotChips(getLots(), getMaxLots());
    updateOrderEst();
  });
  $('lotPresets').onclick = function (e) {
    var b = e.target.closest('.pct-chip'); if (!b) return;
    setLots(b.dataset.lot === 'max' ? getMaxLots() : parseFloat(b.dataset.lot));
  };
  updateOrderEst();

  $('gRoomChip').onclick = function () {
    if (!currentRoomCode) return;
    if (navigator.clipboard) navigator.clipboard.writeText(currentRoomCode).then(function () {
      toast('Room code ' + currentRoomCode + ' copied!', 'good');
    });
    else toast('Room code: ' + currentRoomCode, 'info');
  };

  var PEND_META = {
    buy_limit:  { label: 'Place Buy Limit',  side: 1,  rule: 'Must be below current price', cls: 'btn-buy-limit',  defPct: -0.002 },
    sell_limit: { label: 'Place Sell Limit', side: -1, rule: 'Must be above current price', cls: 'btn-sell-limit', defPct: 0.002 },
    buy_stop:   { label: 'Place Buy Stop',   side: 1,  rule: 'Must be above current price', cls: 'btn-buy-stop',   defPct: 0.002 },
    sell_stop:  { label: 'Place Sell Stop',  side: -1, rule: 'Must be below current price', cls: 'btn-sell-stop',  defPct: -0.002 }
  };

  function setPendingKind(kind) {
    pendingKind = kind;
    var meta = PEND_META[kind] || PEND_META.buy_limit;
    Array.prototype.forEach.call(document.querySelectorAll('.pend-btn'), function (b) {
      b.classList.toggle('on', b.dataset.kind === kind);
    });
    $('pendRuleHint').textContent = meta.rule;
    var pb = $('placePendingBtn');
    pb.className = 'btn btn-block btn-lg ' + meta.cls + (ordMode === 'pending' ? '' : ' hidden');
    var px = parseFloat($('limitPrice').value);
    pb.textContent = meta.label + (px > 0 ? ' @ $' + money(px, symTick(chartSymbol)) : '');
    if (currentRoom && currentRoom.price) {
      var d = symTick(chartSymbol);
      var cur = parseFloat($('limitPrice').value);
      var bad = !cur || (kind === 'buy_limit' && cur >= currentRoom.price) ||
        (kind === 'sell_limit' && cur <= currentRoom.price) ||
        (kind === 'buy_stop' && cur <= currentRoom.price) ||
        (kind === 'sell_stop' && cur >= currentRoom.price);
      if (bad) {
        $('limitPrice').value = (currentRoom.price * (1 + meta.defPct)).toFixed(d);
        pb.textContent = meta.label + ' @ $' + money(+$('limitPrice').value, d);
      }
    }
  }

  function setOrdMode(mode) {
    ordMode = mode;
    Array.prototype.forEach.call(document.querySelectorAll('.tt'), function (t) { t.classList.toggle('on', t.dataset.ord === mode); });
    $('pendingBox').classList.toggle('hidden', mode !== 'pending');
    $('marketBtns').classList.toggle('hidden', mode !== 'market');
    $('placePendingBtn').classList.toggle('hidden', mode !== 'pending');
    if (mode === 'pending') setPendingKind(pendingKind);
  }
  document.querySelectorAll('.tt').forEach(function (t) { t.onclick = function () { setOrdMode(t.dataset.ord); }; });
  document.querySelectorAll('.pend-btn').forEach(function (b) { b.onclick = function () { setPendingKind(b.dataset.kind); }; });
  $('pendOffsets').onclick = function (e) {
    var b = e.target.closest('.pct-chip');
    if (!b || !currentRoom || !currentRoom.price) return;
    var pct = parseFloat(b.dataset.pct);
    var d = symTick(chartSymbol);
    $('limitPrice').value = (currentRoom.price * (1 + pct)).toFixed(d);
    var meta = PEND_META[pendingKind];
    $('placePendingBtn').textContent = meta.label + ' @ $' + money(+$('limitPrice').value, d);
  };
  $('limitPrice').addEventListener('input', function () {
    var meta = PEND_META[pendingKind];
    var px = parseFloat(this.value);
    $('placePendingBtn').textContent = meta.label + (px > 0 ? ' @ $' + money(px, symTick(chartSymbol)) : '');
  });
  setOrdMode('market');

  function readOrdSlTp() {
    var tp = parseFloat($('ordTp').value);
    var sl = parseFloat($('ordSl').value);
    return { tp: tp > 0 ? tp : null, sl: sl > 0 ? sl : null };
  }

  $('buyBtn').onclick = function () { trade(1); };
  $('sellBtn').onclick = function () { trade(-1); };
  $('qbBuy').onclick = function () { trade(1); };
  $('qbSell').onclick = function () { trade(-1); };
  $('placePendingBtn').onclick = function () { placePending(); };
  $('closePos').onclick = function () {
    s.emit('trade', 0, function (r) { if (r && r.error) toast(r.error, 'bad'); });
  };

  function trade(side) {
    var st = readOrdSlTp();
    s.emit('order', { side: side, kind: 'market', lots: getLots(), sl: st.sl, tp: st.tp }, function (r) {
      if (r && r.error) toast(r.error, 'bad');
      else { $('ordTp').value = ''; $('ordSl').value = ''; }
    });
  }

  function placePending() {
    var p = parseFloat($('limitPrice').value);
    if (!(p > 0)) { toast('Enter a valid trigger price.', 'bad'); return; }
    var meta = PEND_META[pendingKind] || PEND_META.buy_limit;
    var st = readOrdSlTp();
    s.emit('order', { side: meta.side, kind: pendingKind, price: p, lots: getLots(), sl: st.sl, tp: st.tp }, function (r) {
      if (r && r.error) toast(r.error, 'bad');
      else { toast(r.msg, 'good'); $('ordTp').value = ''; $('ordSl').value = ''; }
    });
  }

  function updatePosSlTpPreview(pos) {
    if (!pos) return;
    var ps = (symInfo(chartSymbol).pipSize) || 0.1;
    var tp = parseFloat($('posTp').value);
    var sl = parseFloat($('posSl').value);
    if (tp > 0) {
      var tpPnl = (tp - pos.entry) * pos.units * pos.side;
      var tpPips = ((tp - pos.entry) * pos.side) / ps;
      $('posTpEst').textContent = (tpPnl >= 0 ? '+$' : '-$') + money(Math.abs(tpPnl), 2) + ' · ' + (tpPips >= 0 ? '+' : '') + tpPips.toFixed(1) + ' pips';
    } else $('posTpEst').textContent = '';
    if (sl > 0) {
      var slPnl = (sl - pos.entry) * pos.units * pos.side;
      var slPips = ((sl - pos.entry) * pos.side) / ps;
      $('posSlEst').textContent = (slPnl >= 0 ? '+$' : '-$') + money(Math.abs(slPnl), 2) + ' · ' + (slPips >= 0 ? '+' : '') + slPips.toFixed(1) + ' pips';
    } else $('posSlEst').textContent = '';
  }
  $('posTp').addEventListener('input', function () { if (currentRoom && currentRoom.pos) updatePosSlTpPreview(currentRoom.pos); });
  $('posSl').addEventListener('input', function () { if (currentRoom && currentRoom.pos) updatePosSlTpPreview(currentRoom.pos); });
  $('saveSltp').onclick = function () {
    var tp = parseFloat($('posTp').value);
    var sl = parseFloat($('posSl').value);
    s.emit('sltp', { tp: tp > 0 ? tp : null, sl: sl > 0 ? sl : null }, function (r) {
      if (r && r.error) toast(r.error, 'bad');
      else toast(r.msg || 'SL / TP updated.', 'good');
    });
  };

  s.on('filled', function (m) {
    var labels = { market: 'Filled', buy_limit: 'Buy Limit filled', sell_limit: 'Sell Limit filled', buy_stop: 'Buy Stop triggered', sell_stop: 'Sell Stop triggered' };
    var lotTxt = m.lots ? ' ' + Number(m.lots).toFixed(2) + ' lots' : '';
    toast((labels[m.kind] || 'Filled') + ' — ' + (m.side > 0 ? 'Long' : 'Short') + lotTxt + ' at $' + money(m.price, symTick(chartSymbol)), 'good');
  });
  s.on('orderRejected', function (m) {
    toast('Order rejected: ' + (m.reason || 'Insufficient margin'), 'bad');
  });
  s.on('closed', function (m) {
    var pos = m.pnl >= 0;
    toast(m.reason + ' hit at $' + money(m.price, symTick(chartSymbol)) + ' (' + (pos ? '+$' : '-$') + money(Math.abs(m.pnl), 2) + ')', pos ? 'good' : 'bad');
  });
  s.on('out', function () {
    toast('You were liquidated — equity dropped below $5,000.', 'bad');
  });

  function renderGameStats(st) {
    if (!st) return;
    var up = st.ch >= 0;
    var d = symTick(chartSymbol);
    var txt = (up ? '▲ ' : '▼ ') + Math.abs(st.ch).toFixed(2) + '%';
    var c = $('sCh');
    c.textContent = txt;
    c.className = up ? 'up' : 'down';
    var hc = $('gCh');
    if (hc) {
      hc.textContent = txt + ' (24h)';
      hc.className = 'ch ' + (up ? 'up' : 'down');
    }
    $('sHi').textContent = '$' + money(st.hi, d);
    $('sLo').textContent = '$' + money(st.lo, d);
    $('sVol').textContent = '$' + shortMoney(st.v);
  }

  function renderPosition(r) {
    var body = $('posBody'), tag = $('posTag'), sltpBox = $('posSltp'), d = symTick(r.symbol);
    if (!r.pos) {
      lastPosKey = '';
      tag.className = 'tag flat'; tag.textContent = 'Flat';
      body.innerHTML = '<div class="pos-empty"><span class="pi">◇</span>No open position</div>';
      sltpBox.classList.add('hidden');
      $('closePos').disabled = true;
      $('closePos').textContent = 'Close position';
      GRChart.setPositionOverlay(null);
      return;
    }
    var long = r.pos.side > 0;
    tag.className = 'tag ' + (long ? 'long' : 'short');
    tag.textContent = long ? 'Long' : 'Short';
    var px = r.price || r.pos.entry;
    var notional = r.pos.units * px;
    var pnlCls = r.pnl > 0 ? 'up' : (r.pnl < 0 ? 'down' : '');
    var pct = r.cash ? (r.pnl / r.cash) * 100 : 0;
    var liqLoss = Math.max(0, r.cash - r.startCash / 2);
    var liqPx = long ? r.pos.entry - liqLoss / r.pos.units : r.pos.entry + liqLoss / r.pos.units;
    var info = symInfo(r.symbol);
    var lotStr = r.pos.lots ? Number(r.pos.lots).toFixed(2) + ' lots (' : '';
    var unitStr = r.pos.units.toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' ' + info.lotUnit + (r.pos.lots ? ')' : '');
    var pips = ((px - r.pos.entry) * r.pos.side) / (info.pipSize || 0.1);
    var mLvl = (r.marginLevel !== null && r.marginLevel !== undefined) ? money(r.marginLevel, 1) + '%' : '—';
    body.innerHTML =
      '<div class="kv"><span>Entry / Mark</span><b>$' + money(r.pos.entry, d) + ' / $' + money(px, d) + '</b></div>' +
      '<div class="kv"><span>Volume</span><b>' + lotStr + unitStr + '</b></div>' +
      '<div class="kv"><span>Pip move</span><b class="' + pnlCls + '">' + (pips >= 0 ? '+' : '') + pips.toFixed(1) + ' pips</b></div>' +
      '<div class="kv"><span>Margin</span><b>$' + money(r.pos.margin || r.margin || 0, 2) + '</b></div>' +
      '<div class="kv"><span>Free margin</span><b>$' + money(r.freeMargin !== undefined ? r.freeMargin : r.equity, 2) + '</b></div>' +
      '<div class="kv"><span>Margin level</span><b>' + mLvl + '</b></div>' +
      '<div class="kv"><span>Stop out</span><b class="down">' + (liqPx > 0 ? '$' + money(liqPx, d) : '—') + '</b></div>' +
      '<div class="kv"><span>Balance / Equity</span><b>$' + money(r.cash, 2) + ' / $' + money(r.equity, 2) + '</b></div>' +
      '<div class="pnl-big"><span class="lb">Floating P&amp;L</span>' +
      '<span class="vl ' + pnlCls + '">' + signed(r.pnl, 2) + ' <small style="font-size:.62rem">' +
      (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%</small></span></div>';

    sltpBox.classList.remove('hidden');
    var key = r.pos.entry + '|' + (r.pos.sl || '') + '|' + (r.pos.tp || '');
    if (key !== lastPosKey) {
      lastPosKey = key;
      if (document.activeElement !== $('posTp')) $('posTp').value = r.pos.tp || '';
      if (document.activeElement !== $('posSl')) $('posSl').value = r.pos.sl || '';
    }
    updatePosSlTpPreview(r.pos);

    $('closePos').disabled = r.state !== 'live';
    $('closePos').textContent = 'Close position (' + (r.pnl >= 0 ? '+$' : '-$') + money(Math.abs(r.pnl), 2) + ')';

    GRChart.setPositionOverlay({
      side: r.pos.side, entry: r.pos.entry, units: r.pos.units, lots: r.pos.lots || 0,
      pnl: r.pnl, sl: r.pos.sl, tp: r.pos.tp, price: px, cash: r.cash
    });
  }

  function renderTrades(trades) {
    var card = $('historyCard'), box = $('tradesList'), d = symTick(chartSymbol);
    if (!trades || !trades.length) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    $('histCount').textContent = trades.length;
    box.innerHTML = '';
    trades.forEach(function (tr) {
      var up = tr.pnl >= 0;
      var row = el('div', 'trade-row');
      row.innerHTML =
        '<div class="tr-l"><span class="tag ' + (tr.side > 0 ? 'long' : 'short') + '">' + (tr.side > 0 ? 'L' : 'S') + '</span>' +
        '<div><div class="tr-rsn">' + escapeHtml(tr.reason || 'Closed') + '</div>' +
        '<div class="tr-px">' + money(tr.entry, d) + ' → ' + money(tr.exit, d) + '</div></div></div>' +
        '<div class="tr-r ' + (up ? 'up' : 'down') + '">' + (up ? '+$' : '-$') + money(Math.abs(tr.pnl), 2) + '</div>';
      box.appendChild(row);
    });
  }

  function renderBoard(r) {
    var ol = $('board');
    $('lbCount').textContent = r.board.length + (r.board.length === 1 ? ' trader' : ' traders');
    ol.innerHTML = '';
    var max = Math.max.apply(null, r.board.map(function (b) { return b.equity; }).concat([r.startCash]));
    r.board.forEach(function (b, i) {
      var li = el('li', (i === 0 ? 'gold ' : i === 1 ? 'silver ' : i === 2 ? 'bronze ' : '') +
        (b.id === r.me ? 'me ' : '') + (b.out ? 'out' : ''));
      var pct = ((b.equity - r.startCash) / r.startCash) * 100;
      li.innerHTML =
        '<span class="rank">' + (i + 1) + '</span>' +
        '<span class="nm">' + escapeHtml(b.name) + (b.out ? ' <small>eliminated</small>' : '') + '</span>' +
        '<span style="text-align:right"><span class="eq ' + (pct >= 0 ? 'up' : 'down') + '">$' + money(b.equity, 2) + '</span>' +
        '<span class="eq-pct ' + (pct >= 0 ? 'up' : 'down') + '" style="display:block">' +
        (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%</span></span>' +
        '<span class="bar" style="width:' + Math.max(0, Math.min(100, (b.equity / max) * 100)) + '%"></span>';
      ol.appendChild(li);
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderOrders(orders, markPrice) {
    var box = $('ordersList'), d = symTick(chartSymbol);
    GRChart.setOrderOverlays(orders || []);
    box.innerHTML = '';
    if (!orders || !orders.length) return;
    var names = { buy_limit: 'Buy Limit', sell_limit: 'Sell Limit', buy_stop: 'Buy Stop', sell_stop: 'Sell Stop' };
    var head = el('div', '', '<div style="font-size:.7rem;letter-spacing:.12em;text-transform:uppercase;color:var(--mute-2);font-weight:700;margin-bottom:2px">Pending orders (' + orders.length + ')</div>');
    box.appendChild(head);
    orders.forEach(function (o) {
      var kind = o.kind || (o.side > 0 ? 'buy_limit' : 'sell_limit');
      var dist = markPrice ? (((o.price - markPrice) / markPrice) * 100) : 0;
      var sltp = '';
      if (o.tp || o.sl) {
        sltp = '<div class="osltp">' +
          (o.tp ? '<span class="up">TP $' + money(o.tp, d) + '</span>' : '') +
          (o.sl ? '<span class="down">SL $' + money(o.sl, d) + '</span>' : '') +
          '</div>';
      }
      var lotBadge = o.lots ? ' ' + Number(o.lots).toFixed(2) : '';
      var row = el('div', 'order-row');
      row.innerHTML = '<span class="tag ' + kind + '">' + (names[kind] || kind) + lotBadge + '</span>' +
        '<span class="op">@ $' + money(o.price, d) + '</span>' +
        '<span class="odist">' + (dist >= 0 ? '+' : '') + dist.toFixed(2) + '%</span>' +
        '<button class="btn btn-ghost btn-sm ox">Cancel</button>' + sltp;
      row.querySelector('.ox').onclick = function () { s.emit('cancel', o.id); };
      box.appendChild(row);
    });
  }

  var prevGamePrice = null;
  s.on('room', function (r) {
    currentRoom = r;
    if (!chartSymbol || chartSymbol !== r.symbol) {
      ensureChart(r.symbol, chartInterval);
      subscribe(r.symbol, chartInterval);
    }
    currentRoomCode = r.code;
    currentCash = r.cash;
    updateOrderEst();
    gameState = r.state;
    gameLeft = r.left;
    var info = symInfo(r.symbol);
    $('gName').textContent = r.name;
    $('gPair').textContent = r.pair || info.pair || r.symbol.replace('USDT', '/USDT');
    $('gIcon').textContent = info.icon || '?';
    $('gRoomChip').textContent = 'Room ' + r.code + ' ⧉';
    var stateChip = $('gStateChip');
    stateChip.textContent = r.state === 'lobby' ? 'Waiting for host'
      : r.state === 'live' ? 'Live' : 'Battle over';
    stateChip.className = 'chip state-' + r.state;

    var pEl = $('gPrice');
    if (r.price) {
      var tick = info.tick || 2;
      var txt = '$' + money(r.price, tick);
      if (prevGamePrice !== null && r.price !== prevGamePrice) {
        pEl.classList.remove('flash-up', 'flash-down');
        void pEl.offsetWidth;
        pEl.classList.add(r.price > prevGamePrice ? 'flash-up' : 'flash-down');
      }
      prevGamePrice = r.price;
      pEl.textContent = txt;
    }

    var existingStart = $('startBtn');
    if (r.state === 'lobby' && r.host) {
      if (!existingStart) {
        var sb = el('button', 'btn btn-register btn-sm', '<span class="btn-ico">✦</span>Start battle');
        sb.id = 'startBtn';
        var timerEl = $('gTimer');
        timerEl.parentNode.insertBefore(sb, timerEl);
        sb.onclick = function () { s.emit('start'); };
      }
    } else if (existingStart) {
      existingStart.remove();
    }

    var mine = r.board.filter(function (x) { return x.id === r.me; })[0];
    var isOut = mine && mine.out;
    var banner = $('gameBanner');
    if (r.state === 'lobby') {
      banner.className = 'game-banner';
      banner.innerHTML = '<span>Share code <b class="mono">' + escapeHtml(r.code) + '</b> with friends (' +
        r.board.length + ' trader' + (r.board.length === 1 ? '' : 's') + ' ready). ' +
        (r.host ? 'Click <b>Start battle</b> whenever everyone is in.' : 'Waiting for the host to start.') + '</span>';
    } else if (r.state === 'done') {
      var draw = r.board[1] && r.board[1].out === r.board[0].out && r.board[1].equity.toFixed(2) === r.board[0].equity.toFixed(2);
      banner.className = 'game-banner win';
      banner.innerHTML = draw
        ? '<span>Battle over — <b>it is a draw at the top!</b> Final equity: <b class="mono">$' + money(r.board[0].equity, 2) + '</b></span>'
        : '<span>Battle over — <b>' + escapeHtml(r.board[0].name) + ' wins</b> with <b class="mono">$' + money(r.board[0].equity, 2) + '</b>!</span>';
    } else if (isOut) {
      banner.className = 'game-banner out';
      banner.innerHTML = '<span><b>You were liquidated.</b> Watch the rest of the battle play out on the live chart.</span>';
    } else {
      banner.className = 'game-banner hidden';
      banner.innerHTML = '';
    }

    var canTrade = r.state === 'live' && !isOut && !r.pos;
    $('buyBtn').disabled = !canTrade;
    $('sellBtn').disabled = !canTrade;
    $('placePendingBtn').disabled = !canTrade;
    if (r.price) {
      var qd = symTick(r.symbol);
      $('buySub').textContent = '$' + money(r.price, qd);
      $('sellSub').textContent = '$' + money(r.price, qd);
      $('qbBuyPx').textContent = money(r.price, qd);
      $('qbSellPx').textContent = money(r.price, qd);
    }
    $('quickBar').classList.toggle('hidden', !canTrade);

    renderGameStats((window.__stats || {})[r.symbol]);
    renderPosition(r);
    renderBoard(r);
    renderOrders(r.orders, r.price);
    renderTrades(r.trades);
    updateTimer();
  });

  function updateTimer() {
    var t = $('gTimer');
    if (gameState === 'lobby') { t.textContent = '--:--'; t.classList.remove('urgent'); return; }
    if (gameState === 'done') { t.textContent = 'ENDED'; t.classList.remove('urgent'); return; }
    var total = Math.max(0, Math.ceil(gameLeft / 1000));
    var days = Math.floor(total / 86400);
    var hrs = Math.floor((total % 86400) / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    var pad = function (n) { return String(n).padStart(2, '0'); };
    if (days > 0) t.textContent = days + 'd ' + pad(hrs) + ':' + pad(mins) + ':' + pad(secs);
    else if (hrs > 0) t.textContent = hrs + ':' + pad(mins) + ':' + pad(secs);
    else t.textContent = mins + ':' + pad(secs);
    t.classList.toggle('urgent', total <= 30);
  }
  setInterval(function () {
    if (gameState === 'live' && gameLeft > 0) { gameLeft -= 250; updateTimer(); }
  }, 250);

  $('leaveRoom').onclick = function () {
    s.emit('leave');
    location.reload();
  };

  /* ---------------- boot ---------------- */
  buildLobbyCards();
  setAuthMode('signup');
  connect();

  heroTimer = setInterval(function () {
    heroIdx = (heroIdx + 1) % SYMBOLS.length;
    renderHero();
  }, 5000);

  window.addEventListener('resize', function () {
    renderHero();
    renderLobbyCards(window.__stats || {});
  });
})();
