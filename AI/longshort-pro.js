/**
 * longshort-pro.js
 * پیاده‌سازی حرفه‌ای LongShort PRO v2 با نمایش شفاف و قطعی سیگنال‌ها روی چارت
 * - ایجاد فلش و نشانگر روی کندل دقیق صدور سیگنال (Native Chart Markers)
 * - خطوط افقی قیمت ورود، حد سود و حد ضرر روی مقیاس قیمت (Native Price Lines)
 * - باکس‌های رنگی ریسک/ریوارد مطابق تریدینگ‌ویو (Canvas Shading)
 * - پنل وضعیت زنده شامل اطلاعات دقیق سیگنال جاری
 */
(function() {
  'use strict';
  if (window.__LONGSHORT_PRO) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '1m');
  const barTime = i => (typeof tOf === 'function') ? tOf(i) : (Math.floor(D.ms[i] / 1000) + (typeof TZ !== 'undefined' ? TZ : 0));

  const LS_CFG_KEY = 'pc_lsp_cfg';
  const defCfg = () => ({
    preset: 'manual',
    kLen: 14,
    kSmooth: 3,
    dSmooth: 3,
    oversold: 20,
    overbought: 80,
    useTf1: true,
    useTf2: false, // پیش‌فرض غیرفعال برای دسترسی سریع‌تر به سیگنال‌های چارت جاری
    tf2: '5m',
    useTf3: false,
    tf3: '15m',
    enableDirectionFilter: false, // پیش‌فرض فیلتر سبک تا کاربر فوراً سیگنال‌ها را ببیند
    filterTf: '1h',
    enableExits: true,
    slPct: 0.5,
    tpPct: 1.0,
    showZones: true,
    showMarkers: true,
    showLines: true
  });

  let cfg = defCfg();
  try {
    const saved = localStorage.getItem(LS_CFG_KEY);
    if (saved) cfg = Object.assign(defCfg(), JSON.parse(saved));
  } catch(e) {}

  let active = false;
  let overlayCanvas = null, overlayCtx = null;
  let mtfCache = {};
  let historicalTrades = [];
  let currentActiveTrade = null;
  let nativeLines = [];
  let lastMarkerSig = '';

  // محاسبه استوکاستیک
  function calcStoch(bars, kLen, kSmooth, dSmooth) {
    if (!bars || bars.length < kLen + kSmooth + dSmooth) return { k: [], d: [] };
    const n = bars.length;
    const rawK = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      if (i < kLen - 1) { rawK[i] = 50; continue; }
      let hi = -Infinity, lo = Infinity;
      for (let j = i - kLen + 1; j <= i; j++) {
        if (bars[j].h > hi) hi = bars[j].h;
        if (bars[j].l < lo) lo = bars[j].l;
      }
      const range = hi - lo;
      rawK[i] = range === 0 ? 50 : ((bars[i].c - lo) / range) * 100;
    }

    const k = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i < kSmooth - 1) { k[i] = rawK[i]; continue; }
      let s = 0;
      for (let j = i - kSmooth + 1; j <= i; j++) s += rawK[j];
      k[i] = s / kSmooth;
    }

    const d = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i < dSmooth - 1) { d[i] = k[i]; continue; }
      let s = 0;
      for (let j = i - dSmooth + 1; j <= i; j++) s += k[j];
      d[i] = s / dSmooth;
    }

    return { k, d };
  }

  // مدیریت خطوط قیمت (Price Lines)
  function clearLines() {
    if (typeof cs === 'undefined' || !cs) return;
    for (const l of nativeLines) {
      try { cs.removePriceLine(l); } catch(e) {}
    }
    nativeLines = [];
  }

  function updatePriceLines(trade) {
    clearLines();
    if (!cfg.showLines || !trade || trade.closed || typeof cs === 'undefined' || !cs) return;

    const isL = trade.dir > 0;
    // خط ورود
    nativeLines.push(cs.createPriceLine({
      price: trade.entry,
      color: '#58a6ff',
      lineWidth: 1,
      lineStyle: 2, // Dashed
      axisLabelVisible: true,
      title: `LSP ورود (${isL ? 'LONG' : 'SHORT'})`
    }));

    // خط حد سود
    nativeLines.push(cs.createPriceLine({
      price: trade.tp,
      color: '#2ea043',
      lineWidth: 1.5,
      lineStyle: 0, // Solid
      axisLabelVisible: true,
      title: `TP (+${cfg.tpPct}%)`
    }));

    // خط حد ضرر
    nativeLines.push(cs.createPriceLine({
      price: trade.sl,
      color: '#f85149',
      lineWidth: 1.5,
      lineStyle: 0, // Solid
      axisLabelVisible: true,
      title: `SL (-${cfg.slPct}%)`
    }));
  }

  // قرار دادن نشانگرهای سیگنال روی چارت (Markers)
  function updateChartMarkers(trades) {
    if (typeof cs === 'undefined' || !cs || !cfg.showMarkers) return;

    const sig = trades.map(t => `${t.entryIdx}_${t.dir}_${t.result}`).join('|');
    if (sig === lastMarkerSig) return;
    lastMarkerSig = sig;

    const markers = [];
    for (const t of trades) {
      const isL = t.dir > 0;
      markers.push({
        time: t.entryTime,
        position: isL ? 'belowBar' : 'aboveBar',
        color: isL ? '#2ea043' : '#f85149',
        shape: isL ? 'arrowUp' : 'arrowDown',
        text: isL ? '▲ LONG' : '▼ SHORT'
      });
    }

    try {
      cs.setMarkers(markers.sort((a, b) => a.time - b.time));
    } catch(e) {}
  }

  // موتور اصلی تحلیل و صدور سیگنال
  function runEngine() {
    if (!active || typeof D === 'undefined' || !D || !D.c || D.c.length < 35) return;
    const n = D.c.length;
    const bars = new Array(n);
    for (let i = 0; i < n; i++) {
      bars[i] = {
        idx: i,
        time: barTime(i),
        o: D.o[i], h: D.h[i], l: D.l[i], c: D.c[i]
      };
    }

    const curStoch = calcStoch(bars, cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    const trades = [];
    let activeTrade = null;
    const slDist = cfg.slPct / 100;
    const tpDist = cfg.tpPct / 100;

    for (let i = cfg.kLen + 3; i < n; i++) {
      const cur = bars[i];

      // ۱. اگر معامله‌ای باز است، وضعیت خروج را بررسی کن
      if (activeTrade) {
        if (i > activeTrade.entryIdx) {
          const isL = activeTrade.dir > 0;
          let hitStop = false, hitTarget = false;

          if (isL) {
            hitStop = cur.l <= activeTrade.sl;
            hitTarget = cur.h >= activeTrade.tp;
          } else {
            hitStop = cur.h >= activeTrade.sl;
            hitTarget = cur.l <= activeTrade.tp;
          }

          if (hitStop) {
            activeTrade.closed = true;
            activeTrade.exitIdx = i;
            activeTrade.exitTime = cur.time;
            activeTrade.exitPrice = activeTrade.sl;
            activeTrade.result = 'LOSS';
            trades.push(activeTrade);
            activeTrade = null;
            continue;
          } else if (hitTarget) {
            activeTrade.closed = true;
            activeTrade.exitIdx = i;
            activeTrade.exitTime = cur.time;
            activeTrade.exitPrice = activeTrade.tp;
            activeTrade.result = 'WIN';
            trades.push(activeTrade);
            activeTrade = null;
            continue;
          }
        }
        continue;
      }

      // ۲. بررسی صدور سیگنال جدید
      const k1 = curStoch.k[i], d1 = curStoch.d[i];
      const prevK1 = curStoch.k[i - 1], prevD1 = curStoch.d[i - 1];

      const crossUp = (prevK1 <= prevD1 && k1 > d1);
      const crossDn = (prevK1 >= prevD1 && k1 < d1);

      if (!crossUp && !crossDn) continue;

      const condLong = k1 < cfg.oversold || prevK1 < cfg.oversold;
      const condShort = k1 > cfg.overbought || prevK1 > cfg.overbought;

      if (crossUp && condLong) {
        const entry = cur.c;
        const sl = entry * (1 - slDist);
        const tp = entry * (1 + tpDist);
        activeTrade = {
          entryIdx: i,
          entryTime: cur.time,
          dir: 1,
          entry,
          sl,
          tp,
          closed: false,
          exitIdx: null,
          exitTime: null,
          result: 'OPEN'
        };
      } else if (crossDn && condShort) {
        const entry = cur.c;
        const sl = entry * (1 + slDist);
        const tp = entry * (1 - tpDist);
        activeTrade = {
          entryIdx: i,
          entryTime: cur.time,
          dir: -1,
          entry,
          sl,
          tp,
          closed: false,
          exitIdx: null,
          exitTime: null,
          result: 'OPEN'
        };
      }
    }

    if (activeTrade) trades.push(activeTrade);

    historicalTrades = trades;
    currentActiveTrade = (trades.length && !trades[trades.length - 1].closed) ? trades[trades.length - 1] : null;

    updateChartMarkers(trades);
    updatePriceLines(currentActiveTrade);
    updateHUD(curStoch.k[n - 1], curStoch.d[n - 1]);
  }

  // رسم باکس‌های ریسک و ریوارد روی Canvas
  function drawCanvas() {
    if (!active || !overlayCanvas || !overlayCtx || typeof chart === 'undefined' || !chart || typeof cs === 'undefined' || !cs) return;
    const ctx = overlayCtx, dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, overlayCanvas.width / dpr, overlayCanvas.height / dpr);

    if (!historicalTrades.length || !cfg.showZones) return;
    const ts = chart.timeScale();
    const n = D.c.length;
    const lastBarTime = barTime(n - 1);

    const recents = historicalTrades.slice(-25);

    for (const trade of recents) {
      const xStart = ts.timeToCoordinate(trade.entryTime);
      if (xStart == null) continue;

      let xEnd = null;
      if (trade.closed && trade.exitTime) {
        xEnd = ts.timeToCoordinate(trade.exitTime);
      }
      if (xEnd == null) {
        const xNow = ts.timeToCoordinate(lastBarTime);
        xEnd = xNow != null ? xNow + 50 : xStart + 80;
      }

      const boxW = Math.max(14, xEnd - xStart);
      const yEntry = cs.priceToCoordinate(trade.entry);
      const ySL = cs.priceToCoordinate(trade.sl);
      const yTP = cs.priceToCoordinate(trade.tp);

      if (yEntry == null || ySL == null || yTP == null) continue;

      ctx.save();

      if (trade.dir > 0) {
        const tpH = yEntry - yTP;
        const slH = ySL - yEntry;

        // ناحیه ریوارد سبز
        ctx.fillStyle = 'rgba(46, 160, 67, 0.22)';
        ctx.fillRect(xStart, yTP, boxW, tpH);
        ctx.strokeStyle = '#2ea043';
        ctx.lineWidth = 1;
        ctx.strokeRect(xStart, yTP, boxW, tpH);

        // ناحیه ریسک قرمز
        ctx.fillStyle = 'rgba(248, 81, 73, 0.22)';
        ctx.fillRect(xStart, yEntry, boxW, slH);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(xStart, yEntry, boxW, slH);

        // برچسب ورود
        ctx.fillStyle = '#2ea043';
        ctx.fillRect(xStart, yEntry - 13, 36, 13);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 8.5px sans-serif';
        ctx.fillText('LONG', xStart + 5, yEntry - 3);
      } else {
        const tpH = yTP - yEntry;
        const slH = yEntry - ySL;

        // ناحیه ریوارد سبز
        ctx.fillStyle = 'rgba(46, 160, 67, 0.22)';
        ctx.fillRect(xStart, yEntry, boxW, tpH);
        ctx.strokeStyle = '#2ea043';
        ctx.lineWidth = 1;
        ctx.strokeRect(xStart, yEntry, boxW, tpH);

        // ناحیه ریسک قرمز
        ctx.fillStyle = 'rgba(248, 81, 73, 0.22)';
        ctx.fillRect(xStart, ySL, boxW, slH);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(xStart, ySL, boxW, slH);

        // برچسب ورود
        ctx.fillStyle = '#f85149';
        ctx.fillRect(xStart, yEntry - 13, 40, 13);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 8.5px sans-serif';
        ctx.fillText('SHORT', xStart + 4, yEntry - 3);
      }

      ctx.restore();
    }
  }

  function renderLoop() {
    if (!active) return;
    try {
      runEngine();
      drawCanvas();
    } catch(e) {}
    requestAnimationFrame(renderLoop);
  }

  function initCanvas() {
    const chartEl = $('chart');
    if (!chartEl) return;
    let cv = $('lsp-overlay-canvas');
    if (!cv) {
      cv = document.createElement('canvas');
      cv.id = 'lsp-overlay-canvas';
      cv.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:5';
      chartEl.appendChild(cv);
    }
    overlayCanvas = cv;
    overlayCtx = cv.getContext('2d');
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
  }

  function resizeCanvas() {
    if (!overlayCanvas || !overlayCanvas.parentElement) return;
    const p = overlayCanvas.parentElement, dpr = window.devicePixelRatio || 1;
    overlayCanvas.width = p.clientWidth * dpr;
    overlayCanvas.height = p.clientHeight * dpr;
    overlayCanvas.style.width = p.clientWidth + 'px';
    overlayCanvas.style.height = p.clientHeight + 'px';
    if (overlayCtx) overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // پنل جدول و وضعیت سیگنال
  function injectHUD() {
    const host = $('mw') || $('cw') || $('chart');
    if (!host || $('lsp-dock-wrapper')) return;
    host.style.position = 'relative';

    const w = document.createElement('div');
    w.id = 'lsp-dock-wrapper';
    w.style.cssText = `
      position: absolute;
      right: 10px;
      bottom: 70px;
      z-index: 15;
      display: none;
      width: 270px;
      background: rgba(13, 17, 23, 0.95);
      border: 1px solid #30363d;
      border-radius: 8px;
      font: 11px Tahoma, sans-serif;
      color: #c9d1d9;
      box-shadow: 0 8px 24px rgba(0,0,0,0.7);
      direction: rtl;
    `;

    w.innerHTML = `
      <div id="lsp-hd" style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;background:#161b22;border-bottom:1px solid #30363d;border-radius:8px 8px 0 0">
        <b style="color:#58a6ff;font-size:11.5px">⚡ LongShort PRO v2</b>
        <div>
          <button id="lsp-cfg-btn" style="background:#21262d;border:1px solid #30363d;color:#c9d1d9;border-radius:3px;cursor:pointer;padding:1px 6px">⚙</button>
          <button id="lsp-close-btn" style="background:transparent;border:none;color:#8b949e;cursor:pointer;margin-right:4px">✕</button>
        </div>
      </div>
      <div id="lsp-body" style="padding:10px">
        <div style="background:#161b22;border-radius:6px;padding:8px;margin-bottom:8px;border:1px solid #21262d">
          <div style="font-size:10px;color:#8b949e;margin-bottom:2px">وضعیت سیگنال جاری:</div>
          <div id="lsp-pos-status" style="font-size:12px;font-weight:bold;color:#3fb950">--</div>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:5px">
          <span>تعداد کل سیگنال‌ها:</span>
          <span id="lsp-total-sigs" style="font-weight:bold;direction:ltr">0</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:5px">
          <span>استوکاستیک (K / D):</span>
          <span id="lsp-stoch-val" style="font-weight:bold;direction:ltr">--</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10px;color:#8b949e;border-top:1px solid #21262d;padding-top:6px;margin-top:4px">
          <span>تارگت / استاپ:</span>
          <span style="direction:ltr;color:#c9d1d9">TP: +${cfg.tpPct}% | SL: -${cfg.slPct}%</span>
        </div>
      </div>
    `;

    host.appendChild(w);
    $('lsp-cfg-btn').onclick = openConfigModal;
    $('lsp-close-btn').onclick = () => setActive(false);
  }

  function updateHUD(kVal, dVal) {
    const sEl = $('lsp-stoch-val');
    if (sEl && kVal != null) {
      sEl.innerHTML = `<span style="color:#58a6ff">${kVal.toFixed(1)}</span> / <span style="color:#f85149">${dVal.toFixed(1)}</span>`;
    }

    const posEl = $('lsp-pos-status');
    if (posEl) {
      if (currentActiveTrade) {
        const isL = currentActiveTrade.dir > 0;
        posEl.innerHTML = `<span style="color:${isL ? '#3fb950' : '#f85149'}">${isL ? '▲ سیگنال فعال LONG' : '▼ سیگنال فعال SHORT'}</span> در قیمت <b>${currentActiveTrade.entry.toFixed(2)}</b>`;
      } else {
        const last = historicalTrades.length ? historicalTrades[historicalTrades.length - 1] : null;
        if (last && last.closed) {
          const isWin = last.result === 'WIN';
          posEl.innerHTML = `<span style="color:#8b949e">آخرین سیگنال:</span> <b style="color:${isWin ? '#3fb950' : '#f85149'}">${last.dir > 0 ? 'LONG' : 'SHORT'} (${isWin ? 'موفق ✓' : 'استاپ ✗'})</b>`;
        } else {
          posEl.innerHTML = `<span style="color:#8b949e">در انتظار صدور سیگنال جدید...</span>`;
        }
      }
    }

    const totEl = $('lsp-total-sigs');
    if (totEl) {
      totEl.textContent = `${historicalTrades.length} سیگنال صادر شده`;
    }
  }

  function openConfigModal() {
    let bd = $('lsp-backdrop');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'lsp-backdrop';
      bd.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:10000;display:none';
      bd.onclick = () => { bd.style.display = 'none'; if ($('lsp-modal')) $('lsp-modal').style.display = 'none'; };
      document.body.appendChild(bd);
    }

    let m = $('lsp-modal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'lsp-modal';
      m.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:90%;max-width:360px;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px;z-index:10001;direction:rtl;color:#c9d1d9;font-size:11px;box-shadow:0 10px 30px rgba(0,0,0,0.85);display:none';
      document.body.appendChild(m);
    }

    bd.style.display = 'block';
    m.style.display = 'block';

    m.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:1px solid #30363d;padding-bottom:8px">
        <b style="color:#58a6ff;font-size:12px">⚡ تنظیمات LongShort PRO v2</b>
        <button id="lsp-m-close" style="background:#21262d;border:1px solid #30363d;color:#8b949e;cursor:pointer;border-radius:4px;padding:2px 7px;font-size:12px">✕</button>
      </div>

      <div style="background:#161b22;padding:10px;border-radius:6px;border:1px solid #21262d;margin-bottom:10px">
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">حد سود و ضرر درصدی:</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">Stop Loss (%):</label>
            <input id="lsp-in-sl" type="number" step="0.1" value="${cfg.slPct}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#ff7b72;padding:5px;border-radius:4px;font-weight:bold;direction:ltr">
          </div>
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">Take Profit (%):</label>
            <input id="lsp-in-tp" type="number" step="0.1" value="${cfg.tpPct}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#3fb950;padding:5px;border-radius:4px;font-weight:bold;direction:ltr">
          </div>
        </div>
      </div>

      <div style="background:#161b22;padding:10px;border-radius:6px;border:1px solid #21262d;margin-bottom:10px">
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">سطوح اشباع خرید و فروش:</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">اشباع خرید (SHORT):</label>
            <input id="lsp-in-ob" type="number" value="${cfg.overbought}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#fff;padding:5px;border-radius:4px;direction:ltr">
          </div>
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">اشباع فروش (LONG):</label>
            <input id="lsp-in-os" type="number" value="${cfg.oversold}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#fff;padding:5px;border-radius:4px;direction:ltr">
          </div>
        </div>
      </div>

      <button id="lsp-save-btn" style="width:100%;background:#238636;color:#fff;border:none;padding:8px;border-radius:6px;font-weight:bold;font-size:12px;cursor:pointer">ذخیره و اعمال</button>
    `;

    const closeAll = () => { bd.style.display = 'none'; m.style.display = 'none'; };
    $('lsp-m-close').onclick = closeAll;
    $('lsp-save-btn').onclick = () => {
      cfg.slPct = parseFloat($('lsp-in-sl').value) || 0.5;
      cfg.tpPct = parseFloat($('lsp-in-tp').value) || 1.0;
      cfg.overbought = parseFloat($('lsp-in-ob').value) || 80;
      cfg.oversold = parseFloat($('lsp-in-os').value) || 20;
      try { localStorage.setItem(LS_CFG_KEY, JSON.stringify(cfg)); } catch(e) {}
      closeAll();
      lastMarkerSig = '';
      runEngine();
    };
  }

  function setActive(v) {
    active = v;
    const w = $('lsp-dock-wrapper');
    if (w) w.style.display = v ? 'block' : 'none';

    if (v) {
      initCanvas();
      lastMarkerSig = '';
      requestAnimationFrame(renderLoop);
    } else {
      clearLines();
      if (typeof cs !== 'undefined' && cs) {
        try { cs.setMarkers([]); } catch(e) {}
      }
      historicalTrades = [];
      currentActiveTrade = null;
      lastMarkerSig = '';
      if (overlayCtx && overlayCanvas) {
        overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
    }
  }

  function init() {
    injectHUD();
    const origModeSync = window.modeSync;
    if (typeof modeSync === 'function') {
      window.modeSync = function() {
        origModeSync && origModeSync.apply(this, arguments);
        if (typeof strat !== 'undefined') {
          setActive(strat === 'lsp');
        }
      };
    }
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    init();
  } else {
    window.addEventListener('DOMContentLoaded', init);
  }

  window.__LONGSHORT_PRO = {
    setActive,
    isActive: () => active,
    cfg: () => cfg,
    openCfg: openConfigModal
  };
})();
