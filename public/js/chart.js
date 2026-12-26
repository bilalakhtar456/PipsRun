/* ============================================================
   Gold Royale — Pro Chart (TradingView/Exness overlays + drag SL/TP/orders)
   with optional TradingView Embedded iframe toggle.
   Exposes window.GRChart
   ============================================================ */
(function (global) {
  'use strict';

  var LWC = global.LightweightCharts;
  var TV_WIDGET_SRC = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
  var TV_SYMBOLS = {
    PAXGUSDT: 'FXCM:XAUUSD',
    BTCUSDT: 'BINANCE:BTCUSDT',
    EURUSDT: 'FXCM:EURUSD'
  };
  var PIP_SIZES = {
    PAXGUSDT: 0.10,
    BTCUSDT: 1.00,
    EURUSDT: 0.0001
  };
  var TV_INTERVALS = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };
  var ORDER_COLORS = {
    buy_limit: '#3b9eff',
    sell_limit: '#f3b43c',
    buy_stop: '#0ecb81',
    sell_stop: '#f6465d'
  };
  var ORDER_TAGS = {
    buy_limit: 'BUY LIMIT',
    sell_limit: 'SELL LIMIT',
    buy_stop: 'BUY STOP',
    sell_stop: 'SELL STOP'
  };

  var C = {
    el: null,
    mode: 'lite',        // 'lite' (Pro Chart w/ on-chart PnL, SL/TP, drag) | 'tv' (TradingView embed)
    chart: null, series: null, vol: null,
    type: 'candles', interval: '1m', symbol: 'PAXGUSDT',
    last: null, bars: [], keep: [], prevClose: null,
    ready: false, onLegend: null, onDragModify: null,
    tvKey: '',
    // Overlay state
    posData: null,       // { side, entry, units, pnl, sl, tp, price, cash }
    ordersData: [],      // [{ id, kind, side, price, lev, sl, tp }]
    entryLine: null, tpLine: null, slLine: null,
    orderLines: {},      // id -> priceLine
    // Drag state
    dragging: null,      // { kind:'tp'|'sl'|'order', id?, price, line }
    listenersBound: false
  };

  var UP = '#0ecb81', DOWN = '#f6465d', GRID = '#1b2333', TEXT = '#8593ac';
  var UPVOL = 'rgba(14,203,129,.45)', DOWNVOL = 'rgba(246,70,93,.45)';

  function tick() { return C.symbol === 'EURUSDT' ? 4 : 2; }
  function fmt(v, d) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtSignedUsd(v) {
    if (v === null || v === undefined || isNaN(v)) return '$0.00';
    return (v >= 0 ? '+$' : '-$') + fmt(Math.abs(v), 2);
  }
  function fmtVol(v) {
    if (!v) return '—';
    var a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(2);
  }
  function clock(t) {
    var d = new Date(t * 1000);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function roundPrice(p) {
    var f = Math.pow(10, tick());
    return Math.round(p * f) / f;
  }
  function pipDelta(price, entry, side) {
    var ps = PIP_SIZES[C.symbol] || 0.10;
    return ((price - entry) * side) / ps;
  }
  function fmtPips(pips) {
    return (pips >= 0 ? '+' : '') + pips.toFixed(1) + ' pips';
  }

  /* ---------------- TradingView Embedded Widget ---------------- */
  function renderTV(force) {
    if (!C.el) return;
    var tvSym = TV_SYMBOLS[C.symbol] || ('BINANCE:' + C.symbol);
    var tvIv = TV_INTERVALS[C.interval] || '1';
    var key = tvSym + '|' + tvIv;
    if (!force && C.mode === 'tv' && C.tvKey === key && C.el.querySelector('.tradingview-widget-container')) return;
    C.tvKey = key;

    destroyLite();
    C.el.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.className = 'tradingview-widget-container';
    wrap.style.cssText = 'height:100%;width:100%';
    var inner = document.createElement('div');
    inner.className = 'tradingview-widget-container__widget';
    inner.style.cssText = 'height:100%;width:100%';
    wrap.appendChild(inner);

    var script = document.createElement('script');
    script.type = 'text/javascript';
    script.src = TV_WIDGET_SRC;
    script.async = true;
    script.textContent = JSON.stringify({
      autosize: true,
      symbol: tvSym,
      interval: tvIv,
      timezone: 'Etc/UTC',
      theme: 'dark',
      style: C.type === 'line' ? '2' : C.type === 'area' ? '3' : '1',
      locale: 'en',
      backgroundColor: '#0b101b',
      gridColor: 'rgba(33, 44, 65, 0.45)',
      hide_top_toolbar: false,
      hide_side_toolbar: false,
      hide_legend: false,
      allow_symbol_change: false,
      save_image: false,
      calendar: false,
      support_host: 'https://www.tradingview.com'
    });
    wrap.appendChild(script);
    C.el.appendChild(wrap);
    C.el.classList.add('tv-mode');
    C.el.classList.remove('lite-mode');
    if (C.onLegend) C.onLegend(null);
  }

  /* ---------------- Pro Chart (Lightweight Charts) ---------------- */
  function baseOptions() {
    return {
      layout: {
        background: { type: 'solid', color: '#0b101b' },
        textColor: TEXT,
        fontSize: 11,
        fontFamily: '"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace'
      },
      grid: {
        vertLines: { color: GRID, style: 1 },
        horzLines: { color: GRID, style: 1 }
      },
      rightPriceScale: { borderColor: '#212c41', scaleMargins: { top: 0.14, bottom: 0.22 }, entireTextOnly: true },
      timeScale: { borderColor: '#212c41', timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 8 },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: '#5f6d86', width: 1, style: 3, labelBackgroundColor: '#26324a' },
        horzLine: { color: '#5f6d86', width: 1, style: 3, labelBackgroundColor: '#26324a' }
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      localization: {
        locale: 'en-US',
        priceFormatter: function (p) { return fmt(p, tick()); }
      }
    };
  }

  function seriesOptions(kind) {
    if (kind === 'line') return {
      color: '#f3b43c', lineWidth: 2, priceLineVisible: true, priceLineColor: '#f3b43c',
      priceLineStyle: LWC.LineStyle.Dashed, lastValueVisible: true, crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4, crosshairMarkerBorderColor: '#f3b43c', crosshairMarkerBackgroundColor: '#0b101b'
    };
    if (kind === 'area') return {
      lineColor: '#f3b43c', topColor: 'rgba(243,180,60,.34)', bottomColor: 'rgba(243,180,60,0)',
      lineWidth: 2, priceLineVisible: true, priceLineColor: '#f3b43c', priceLineStyle: LWC.LineStyle.Dashed,
      crosshairMarkerVisible: true, crosshairMarkerRadius: 4
    };
    return {
      upColor: UP, downColor: DOWN, borderVisible: false,
      wickUpColor: UP, wickDownColor: DOWN,
      priceLineVisible: true, priceLineColor: '#8593ac', priceLineStyle: LWC.LineStyle.Dotted,
      lastValueVisible: true
    };
  }

  function clearAllLines() {
    if (!C.series) return;
    ['entryLine', 'tpLine', 'slLine'].forEach(function (k) {
      if (C[k]) { try { C.series.removePriceLine(C[k]); } catch (e) {} C[k] = null; }
    });
    for (var id in C.orderLines) {
      try { C.series.removePriceLine(C.orderLines[id]); } catch (e) {}
    }
    C.orderLines = {};
  }

  function destroyLite() {
    clearAllLines();
    if (C.chart) {
      try { C.chart.remove(); } catch (e) {}
      C.chart = null; C.series = null; C.vol = null;
    }
  }

  function posPnlAt(price) {
    if (!C.posData) return 0;
    return (price - C.posData.entry) * C.posData.units * C.posData.side;
  }

  function renderPositionLines() {
    if (C.mode !== 'lite' || !C.series) return;
    // If dragging TP/SL, don't overwrite that line until drag completes
    var dragKind = C.dragging ? C.dragging.kind : null;

    if (!C.posData) {
      if (C.entryLine) { try { C.series.removePriceLine(C.entryLine); } catch (e) {} C.entryLine = null; }
      if (C.tpLine && dragKind !== 'tp') { try { C.series.removePriceLine(C.tpLine); } catch (e) {} C.tpLine = null; }
      if (C.slLine && dragKind !== 'sl') { try { C.series.removePriceLine(C.slLine); } catch (e) {} C.slLine = null; }
      return;
    }

    var p = C.posData;
    var isLong = p.side > 0;
    var pnlCol = p.pnl >= 0 ? UP : DOWN;
    var pips = p.price ? pipDelta(p.price, p.entry, p.side) : 0;
    var entryTitle = (isLong ? 'BUY ' : 'SELL ') + (p.lots ? p.lots.toFixed(2) + ' · ' : '') + fmtSignedUsd(p.pnl) + ' (' + fmtPips(pips) + ')';

    var entryOpts = {
      price: p.entry, color: pnlCol, lineWidth: 2, lineStyle: LWC.LineStyle.Solid,
      axisLabelVisible: true, axisLabelColor: pnlCol, axisLabelTextColor: '#070a11',
      title: entryTitle
    };
    if (C.entryLine) C.entryLine.applyOptions(entryOpts);
    else C.entryLine = C.series.createPriceLine(entryOpts);

    // Take Profit line
    if (dragKind !== 'tp') {
      if (p.tp !== null && p.tp !== undefined && p.tp > 0) {
        var tpPnl = posPnlAt(p.tp);
        var tpPips = pipDelta(p.tp, p.entry, p.side);
        var tpOpts = {
          price: p.tp, color: UP, lineWidth: 1, lineStyle: LWC.LineStyle.Dashed,
          axisLabelVisible: true, axisLabelColor: '#0aa96a', axisLabelTextColor: '#ffffff',
          title: 'TP  ' + fmtSignedUsd(tpPnl) + ' (' + fmtPips(tpPips) + ')'
        };
        if (C.tpLine) C.tpLine.applyOptions(tpOpts);
        else C.tpLine = C.series.createPriceLine(tpOpts);
      } else if (C.tpLine) {
        try { C.series.removePriceLine(C.tpLine); } catch (e) {}
        C.tpLine = null;
      }
    }

    // Stop Loss line
    if (dragKind !== 'sl') {
      if (p.sl !== null && p.sl !== undefined && p.sl > 0) {
        var slPnl = posPnlAt(p.sl);
        var slPips = pipDelta(p.sl, p.entry, p.side);
        var slOpts = {
          price: p.sl, color: DOWN, lineWidth: 1, lineStyle: LWC.LineStyle.Dashed,
          axisLabelVisible: true, axisLabelColor: '#d32f42', axisLabelTextColor: '#ffffff',
          title: 'SL  ' + fmtSignedUsd(slPnl) + ' (' + fmtPips(slPips) + ')'
        };
        if (C.slLine) C.slLine.applyOptions(slOpts);
        else C.slLine = C.series.createPriceLine(slOpts);
      } else if (C.slLine) {
        try { C.series.removePriceLine(C.slLine); } catch (e) {}
        C.slLine = null;
      }
    }
  }

  function renderOrderLines() {
    if (C.mode !== 'lite' || !C.series) return;
    var activeIds = {};
    var orders = C.ordersData || [];
    for (var i = 0; i < orders.length; i++) {
      var o = orders[i];
      activeIds[o.id] = true;
      if (C.dragging && C.dragging.kind === 'order' && C.dragging.id === o.id) continue;
      var col = ORDER_COLORS[o.kind] || '#3b9eff';
      var lbl = (ORDER_TAGS[o.kind] || 'ORDER') + (o.lots ? '  ' + o.lots.toFixed(2) + ' lot' : '');
      var opts = {
        price: o.price, color: col, lineWidth: 1, lineStyle: LWC.LineStyle.LargeDashed,
        axisLabelVisible: true, axisLabelColor: col, axisLabelTextColor: '#070a11',
        title: lbl
      };
      if (C.orderLines[o.id]) C.orderLines[o.id].applyOptions(opts);
      else C.orderLines[o.id] = C.series.createPriceLine(opts);
    }
    for (var id in C.orderLines) {
      if (!activeIds[id]) {
        try { C.series.removePriceLine(C.orderLines[id]); } catch (e) {}
        delete C.orderLines[id];
      }
    }
  }

  /* ---------------- Interactive Dragging (TP / SL / Pending Orders) ---------------- */
  function hitTestLine(y) {
    if (C.mode !== 'lite' || !C.series) return null;
    var tol = 10;
    if (C.posData && C.posData.tp) {
      var tpY = C.series.priceToCoordinate(C.posData.tp);
      if (tpY !== null && Math.abs(y - tpY) <= tol) return { kind: 'tp', line: C.tpLine, price: C.posData.tp };
    }
    if (C.posData && C.posData.sl) {
      var slY = C.series.priceToCoordinate(C.posData.sl);
      if (slY !== null && Math.abs(y - slY) <= tol) return { kind: 'sl', line: C.slLine, price: C.posData.sl };
    }
    var orders = C.ordersData || [];
    for (var i = 0; i < orders.length; i++) {
      var o = orders[i];
      var oy = C.series.priceToCoordinate(o.price);
      if (oy !== null && Math.abs(y - oy) <= tol) {
        return { kind: 'order', id: o.id, order: o, line: C.orderLines[o.id], price: o.price };
      }
    }
    return null;
  }

  function localY(ev) {
    var rect = C.el.getBoundingClientRect();
    var clientY = ev.touches ? ev.touches[0].clientY : ev.clientY;
    return clientY - rect.top;
  }

  function bindDragListeners() {
    if (C.listenersBound || !C.el) return;
    C.listenersBound = true;

    C.el.addEventListener('pointerdown', function (ev) {
      if (C.mode !== 'lite' || !C.series || ev.button !== 0) return;
      var hit = hitTestLine(localY(ev));
      if (!hit || !hit.line) return;
      ev.preventDefault();
      ev.stopPropagation();
      C.dragging = hit;
      C.chart.applyOptions({ handleScroll: false, handleScale: false });
      C.el.style.cursor = 'ns-resize';
    }, true);

    window.addEventListener('pointermove', function (ev) {
      if (C.mode !== 'lite' || !C.series) return;
      var y = localY(ev);
      if (C.dragging) {
        var newP = C.series.coordinateToPrice(y);
        if (newP && newP > 0) {
          newP = roundPrice(newP);
          C.dragging.price = newP;
          var title = '';
          if (C.dragging.kind === 'tp') title = 'TP  ' + fmtSignedUsd(posPnlAt(newP)) + '  (drop)';
          else if (C.dragging.kind === 'sl') title = 'SL  ' + fmtSignedUsd(posPnlAt(newP)) + '  (drop)';
          else if (C.dragging.kind === 'order') title = (ORDER_TAGS[C.dragging.order.kind] || 'ORDER') + ' @ ' + fmt(newP, tick());
          C.dragging.line.applyOptions({ price: newP, title: title });
        }
        return;
      }
      var rect = C.el.getBoundingClientRect();
      if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
        C.el.style.cursor = hitTestLine(y) ? 'ns-resize' : '';
      }
    });

    window.addEventListener('pointerup', function () {
      if (!C.dragging) return;
      var d = C.dragging;
      C.dragging = null;
      if (C.chart) {
        C.chart.applyOptions({
          handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
          handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
        });
      }
      C.el.style.cursor = '';
      if (C.onDragModify) C.onDragModify({ kind: d.kind, id: d.id, price: d.price });
      renderPositionLines();
      renderOrderLines();
    });
  }

  function mountLite() {
    if (!C.el) return false;
    if (!LWC) {
      C.el.innerHTML = '<div class="empty-note">Chart engine failed to load.</div>';
      return false;
    }
    C.el.innerHTML = '';
    C.el.classList.remove('tv-mode');
    C.el.classList.add('lite-mode');
    C.tvKey = '';
    destroyLite();

    C.chart = LWC.createChart(C.el, baseOptions());
    C.vol = C.chart.addHistogramSeries({
      priceFormat: { type: 'volume' }, priceScaleId: '', lastValueVisible: false, priceLineVisible: false
    });
    C.chart.priceScale('').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    addSeries(C.type || 'candles');

    C.chart.subscribeCrosshairMove(function (param) {
      var s = param.seriesData && param.seriesData.get(C.series);
      var bar = null;
      if (s && s.open !== undefined) bar = s;
      else if (s && s.value !== undefined && C.bars) {
        for (var j = 0; j < C.bars.length; j++) {
          if (C.bars[j].time === param.time) { bar = C.bars[j]; break; }
        }
      }
      if (!bar) {
        if (C.last) paintLegend(C.last, C.prevClose);
        return;
      }
      var prev = null;
      for (var i = 0; i < C.bars.length; i++) {
        if (C.bars[i].time === bar.time) { prev = i > 0 ? C.bars[i - 1].close : null; break; }
      }
      paintLegend(bar, prev);
    });

    bindDragListeners();
    if (C.keep && C.keep.length) setDataLite(C.keep);
    renderPositionLines();
    renderOrderLines();
    return true;
  }

  function paintLegend(bar, prev) {
    if (!C.onLegend || C.mode !== 'lite') return;
    var chg = prev ? ((bar.close - prev) / prev) * 100 : 0;
    C.onLegend({ o: bar.open, h: bar.high, l: bar.low, c: bar.close, chg: prev ? chg : null, t: bar.time });
  }

  function toBar(c) { return { time: Math.floor(c.t / 1000), open: c.o, high: c.h, low: c.l, close: c.c }; }
  function toPoint(c) { return { time: Math.floor(c.t / 1000), value: c.c }; }
  function toVol(c) { return { time: Math.floor(c.t / 1000), value: c.v, color: c.c >= c.o ? UPVOL : DOWNVOL }; }
  function isLineType() { return C.type === 'line' || C.type === 'area'; }

  function addSeries(kind) {
    C.type = kind;
    if (C.series) {
      clearAllLines();
      C.chart.removeSeries(C.series);
      C.series = null;
    }
    if (kind === 'line') C.series = C.chart.addLineSeries(seriesOptions('line'));
    else if (kind === 'area') C.series = C.chart.addAreaSeries(seriesOptions('area'));
    else C.series = C.chart.addCandlestickSeries(seriesOptions('candles'));
    return C.series;
  }

  function setDataLite(candles) {
    if (!C.chart || !C.series) return;
    var bars = [], points = [], vols = [], prev = null;
    for (var i = 0; i < candles.length; i++) {
      bars.push(toBar(candles[i]));
      points.push(toPoint(candles[i]));
      vols.push(toVol(candles[i]));
      if (i > 0) prev = candles[i - 1].c;
    }
    C.bars = bars;
    C.series.setData(isLineType() ? points : bars);
    C.vol.setData(vols);
    C.prevClose = prev;
    C.last = bars.length ? bars[bars.length - 1] : null;
    if (C.last) paintLegend(C.last, prev);
    if (bars.length) C.chart.timeScale().fitContent();
  }

  /* ---------------- Public API ---------------- */
  function init(el) {
    C.el = el;
    C.ready = true;
    if (C.mode === 'tv') { renderTV(true); return true; }
    return mountLite();
  }

  function setMode(mode) {
    if (mode !== 'tv' && mode !== 'lite') return;
    C.mode = mode;
    if (!C.ready) return;
    if (mode === 'tv') renderTV(true);
    else mountLite();
  }

  function setData(candles) {
    C.keep = candles || [];
    if (C.mode === 'lite') {
      setDataLite(C.keep);
      renderPositionLines();
      renderOrderLines();
    }
  }

  function update(c) {
    if (!c) return;
    if (C.keep && C.keep.length && C.keep[C.keep.length - 1].t === c.t) C.keep[C.keep.length - 1] = c;
    else if (C.keep) C.keep.push(c);
    if (C.mode !== 'lite' || !C.chart || !C.series) return;
    var bar = toBar(c);
    if (C.last && bar.time < C.last.time) return;
    C.series.update(isLineType() ? toPoint(c) : bar);
    C.vol.update(toVol(c));
    C.prevClose = C.last ? C.last.close : null;
    if (C.bars && C.bars.length && C.bars[C.bars.length - 1].time === bar.time) C.bars[C.bars.length - 1] = bar;
    else (C.bars = C.bars || []).push(bar);
    C.last = bar;
    paintLegend(bar, C.prevClose);
  }

  function setType(kind) {
    C.type = kind;
    if (!C.ready) return;
    if (C.mode === 'tv') { renderTV(true); return; }
    addSeries(kind);
    if (C.keep) setDataLite(C.keep);
    renderPositionLines();
    renderOrderLines();
  }

  function setPositionOverlay(posData) {
    C.posData = posData || null;
    renderPositionLines();
  }

  function setOrderOverlays(orders) {
    C.ordersData = orders || [];
    renderOrderLines();
  }

  function setSymbol(sym) {
    C.symbol = sym;
    if (!C.ready) return;
    if (C.mode === 'tv') { renderTV(false); return; }
    if (C.chart) {
      C.chart.applyOptions({
        localization: {
          locale: 'en-US',
          priceFormatter: function (p) { return fmt(p, tick()); }
        }
      });
    }
  }

  function setInterval(iv) {
    C.interval = iv;
    if (!C.ready) return;
    if (C.mode === 'tv') renderTV(false);
  }

  function fit() { if (C.mode === 'lite' && C.chart) C.chart.timeScale().fitContent(); }
  function resize() { if (C.mode === 'lite' && C.chart && C.el) C.chart.resize(C.el.clientWidth, C.el.clientHeight); }

  global.GRChart = {
    init: init,
    setMode: setMode,
    mode: function () { return C.mode; },
    setData: setData,
    update: update,
    setType: setType,
    setEntryPrice: function (price) { setPositionOverlay(price ? { side: 1, entry: price, units: 0, pnl: 0, sl: null, tp: null, cash: 1 } : null); },
    setPositionOverlay: setPositionOverlay,
    setOrderOverlays: setOrderOverlays,
    setSymbol: setSymbol,
    setInterval: setInterval,
    fit: fit,
    resize: resize,
    type: function () { return C.type; },
    onLegend: function (fn) { C.onLegend = fn; },
    onDragModify: function (fn) { C.onDragModify = fn; },
    fmt: fmt, fmtVol: fmtVol, clock: clock
  };
})(window);
