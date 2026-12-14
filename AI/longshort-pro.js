/**
 * longshort-pro.js
 * پیاده‌سازی کامل و دقیق معماری LongShort PRO v2 مطابق با مستندات رسمی (longshortpro.io/docs)
 * - موتور همگرایی چندتایم‌فریمی (MTF Confluence Engine)
 * - فیلتر جهت / فیلتر کلان (Direction Filter & Global Filter)
 * - سیستم موقعیت تک‌معامله (Single-Position Trade State Machine) با بررسی کندل به کندل از کندل بعد از ورود
 * - اولویت استاپ در صورت برخورد هم‌زمان (SL-first on same-candle breach)
 * - رسم باکس‌های ناحیهٔ سود و زیان (SL/TP Zones) با امتداد داینامیک مطابق نسخهٔ TradingView
 */
(function() {
  'use strict';
  if (window.__LONGSHORT_PRO) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '1m');

  const LS_CFG_KEY = 'pc_lsp_cfg';
  const defCfg = () => ({
    preset: 'manual', // manual, base, gold_v1, gold_v2
    kLen: 14,
    kSmooth: 3,
    dSmooth: 3,
    oversold: 20,
    overbought: 80,
    tradingDir: 'both', // both, long, short
    // تایم‌فریم‌های همگرایی
    useTf1: true,
    useTf2: true,
    tf2: '5m',
    useTf3: false,
    tf3: '15m',
    // فیلتر روند
    enableDirectionFilter: true,
    filterTf: '1h',
    // مدیریت خروج
    enableExits: true,
    slPct: 0.5,
    tpPct: 1.0,
    showZones: true,
    maxStoredTrades: 30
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
  let filterState = 'BOTH'; // LONG_ONLY, SHORT_ONLY, BOTH
  let statsSummary = { total: 0, wins: 0, losses: 0, winRate: '0.0', profitFactor: '0.0', totalR: '0.0' };

  // محاسبه استاندارد استوکاستیک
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

  // واکشی داده‌های تایم‌فریم بالادست
  async function fetchMtfBars(symbol, targetTf) {
    if (!targetTf || targetTf === curTf()) return;
    try {
      const path = `/api/v3/klines?symbol=${symbol}&interval=${targetTf}&limit=160`;
      let data = null;
      if (typeof jget === 'function') data = await jget(path);
      else {
        const res = await fetch('https://api.binance.com' + path);
        data = res.ok ? await res.json() : null;
      }
      if (data && data.length) {
        mtfCache[targetTf] = data.map(r => ({
          time: Math.floor(r[0] / 1000),
          o: +r[1], h: +r[2], l: +r[3], c: +r[4]
        }));
      }
    } catch(e) {}
  }

  // ارزیابی فیلتر جهت (Direction Filter)
  function evalDirectionFilter(time) {
    if (!cfg.enableDirectionFilter) return 'BOTH';
    const fBars = mtfCache[cfg.filterTf];
    if (!fBars || fBars.length < 25) return 'BOTH';

    // یافتن آخرین کندل بسته تایم‌فریم فیلتر قبل از زمان معین
    let idx = -1;
    for (let i = fBars.length - 1; i >= 0; i--) {
      if (fBars[i].time <= time) { idx = i; break; }
    }
    if (idx < 5) return 'BOTH';

    const stoch = calcStoch(fBars, cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    const k = stoch.k[idx];
    const prevK = stoch.k[idx - 1];

    if (prevK <= 20 && k > 20) return 'LONG_ONLY';
    if (prevK >= 70 && k < 70) return 'SHORT_ONLY';
    if (k >= 80 || k <= 20) return 'BOTH';

    return 'BOTH';
  }

  // موتور اصلی معامله‌گری و شبیه‌سازی
  function runEngine() {
    if (!active || typeof D === 'undefined' || !D || !D.c || D.c.length < 40) return;
    const n = D.c.length;
    const bars = new Array(n);
    for (let i = 0; i < n; i++) {
      bars[i] = {
        idx: i,
        time: Math.floor(D.ms[i] / 1000),
        o: D.o[i], h: D.h[i], l: D.l[i], c: D.c[i]
      };
    }

    const curStoch = calcStoch(bars, cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    let stoch2 = null, stoch3 = null;
    if (cfg.useTf2 && mtfCache[cfg.tf2]) stoch2 = calcStoch(mtfCache[cfg.tf2], cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    if (cfg.useTf3 && mtfCache[cfg.tf3]) stoch3 = calcStoch(mtfCache[cfg.tf3], cfg.kLen, cfg.kSmooth, cfg.dSmooth);

    const trades = [];
    let activeTrade = null;
    const slDist = cfg.slPct / 100;
    const tpDist = cfg.tpPct / 100;

    for (let i = cfg.kLen + 5; i < n; i++) {
      const cur = bars[i];

      // ۱. مدیریت خروج پوزیشن باز (قانون مستندات: بررسی از کندل بعد از ورود آغاز می‌شود)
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

          // قانون رسمی داکیومنت LongShort PRO:
          // "If both levels fall within the range of one candle, the model counts SL first."
          if (hitStop) {
            activeTrade.closed = true;
            activeTrade.exitIdx = i;
            activeTrade.exitTime = cur.time;
            activeTrade.exitPrice = activeTrade.sl;
            activeTrade.result = 'LOSS';
            trades.push(activeTrade);
            activeTrade = null;
            // قانون رسمی: در همان کندلی که معامله بسته می‌شود، معامله جدید باز نمی‌شود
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
        // معامله همچنان باز است
        continue;
      }

      // ۲. در صورت نبود معاملهٔ باز، ارزیابی شرایط همگرایی ورود
      const k1 = curStoch.k[i], d1 = curStoch.d[i];
      const prevK1 = curStoch.k[i - 1], prevD1 = curStoch.d[i - 1];

      const crossUp = (prevK1 <= prevD1 && k1 > d1);
      const crossDn = (prevK1 >= prevD1 && k1 < d1);

      if (!crossUp && !crossDn) continue;

      // فیلتر وضعیت روند کلان
      const dirPermit = evalDirectionFilter(cur.time);

      // شرایط اکید همگرایی: K در تمامی تایم‌فریم‌های فعال باید زیر ۲0 (برای لانگ) یا بالای ۸0 (برای شورت) باشد
      const cond1Long = !cfg.useTf1 || (k1 < cfg.oversold || prevK1 < cfg.oversold);
      let cond2Long = true, cond3Long = true;

      if (cfg.useTf2 && stoch2 && stoch2.k.length) {
        const tf2Bars = mtfCache[cfg.tf2];
        let idx2 = -1;
        for (let b = tf2Bars.length - 1; b >= 0; b--) {
          if (tf2Bars[b].time <= cur.time) { idx2 = b; break; }
        }
        cond2Long = idx2 >= 0 ? stoch2.k[idx2] < cfg.oversold : false;
      }

      if (cfg.useTf3 && stoch3 && stoch3.k.length) {
        const tf3Bars = mtfCache[cfg.tf3];
        let idx3 = -1;
        for (let b = tf3Bars.length - 1; b >= 0; b--) {
          if (tf3Bars[b].time <= cur.time) { idx3 = b; break; }
        }
        cond3Long = idx3 >= 0 ? stoch3.k[idx3] < cfg.oversold : false;
      }

      const cond1Short = !cfg.useTf1 || (k1 > cfg.overbought || prevK1 > cfg.overbought);
      let cond2Short = true, cond3Short = true;

      if (cfg.useTf2 && stoch2 && stoch2.k.length) {
        const tf2Bars = mtfCache[cfg.tf2];
        let idx2 = -1;
        for (let b = tf2Bars.length - 1; b >= 0; b--) {
          if (tf2Bars[b].time <= cur.time) { idx2 = b; break; }
        }
        cond2Short = idx2 >= 0 ? stoch2.k[idx2] > cfg.overbought : false;
      }

      if (cfg.useTf3 && stoch3 && stoch3.k.length) {
        const tf3Bars = mtfCache[cfg.tf3];
        let idx3 = -1;
        for (let b = tf3Bars.length - 1; b >= 0; b--) {
          if (tf3Bars[b].time <= cur.time) { idx3 = b; break; }
        }
        cond3Short = idx3 >= 0 ? stoch3.k[idx3] > cfg.overbought : false;
      }

      // صدور سیگنال LONG
      if (crossUp && cond1Long && cond2Long && cond3Long && (dirPermit === 'BOTH' || dirPermit === 'LONG_ONLY')) {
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
      }
      // صدور سیگنال SHORT
      else if (crossDn && cond1Short && cond2Short && cond3Short && (dirPermit === 'BOTH' || dirPermit === 'SHORT_ONLY')) {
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
    filterState = evalDirectionFilter(bars[n - 1].time);

    // محاسبه آمار حساب آزمایشی (Model Account Table)
    const closed = trades.filter(t => t.closed);
    const wins = closed.filter(t => t.result === 'WIN').length;
    const losses = closed.filter(t => t.result === 'LOSS').length;
    const total = closed.length;
    const winRate = total > 0 ? ((wins / total) * 100).toFixed(1) : '0.0';

    const profitFactor = losses > 0 ? ((wins * (cfg.tpPct / cfg.slPct)) / losses).toFixed(2) : (wins > 0 ? '∞' : '0.0');
    const netR = (wins * (cfg.tpPct / cfg.slPct) - losses).toFixed(1);

    statsSummary = {
      total,
      wins,
      losses,
      winRate,
      profitFactor,
      totalR: netR
    };

    updateHUD(curStoch.k[n - 1], curStoch.d[n - 1]);
  }

  // ترسیم باکس‌های واقعی روی چارت مشابه TradingView
  function drawCanvas() {
    if (!active || !overlayCanvas || !overlayCtx || typeof chart === 'undefined' || !chart || typeof cs === 'undefined' || !cs) return;
    const ctx = overlayCtx, dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, overlayCanvas.width / dpr, overlayCanvas.height / dpr);

    if (!historicalTrades.length || !cfg.showZones) return;
    const ts = chart.timeScale();
    const n = D.c.length;
    const lastBarTime = Math.floor(D.ms[n - 1] / 1000);

    // نمایش ۲۰ معامله آخر
    const recents = historicalTrades.slice(-20);

    for (const trade of recents) {
      const xStart = ts.timeToCoordinate(trade.entryTime);
      if (xStart == null) continue;

      let xEnd = null;
      if (trade.closed && trade.exitTime) {
        xEnd = ts.timeToCoordinate(trade.exitTime);
      }
      if (xEnd == null) {
        // برای معامله باز: تا ۱۵ کندل به جلو امتداد می‌یابد
        const xNow = ts.timeToCoordinate(lastBarTime);
        xEnd = xNow != null ? xNow + 50 : xStart + 80;
      }

      const boxW = Math.max(16, xEnd - xStart);
      const yEntry = cs.priceToCoordinate(trade.entry);
      const ySL = cs.priceToCoordinate(trade.sl);
      const yTP = cs.priceToCoordinate(trade.tp);

      if (yEntry == null || ySL == null || yTP == null) continue;

      ctx.save();

      if (trade.dir > 0) {
        // LONG: سبز (TP) در بالا، قرمز (SL) در پایین
        const tpH = yEntry - yTP;
        const slH = ySL - yEntry;

        // باکس سود
        ctx.fillStyle = 'rgba(46, 160, 67, 0.20)';
        ctx.fillRect(xStart, yTP, boxW, tpH);
        ctx.strokeStyle = '#2ea043';
        ctx.lineWidth = 1;
        ctx.strokeRect(xStart, yTP, boxW, tpH);

        // باکس ضرر
        ctx.fillStyle = 'rgba(248, 81, 73, 0.20)';
        ctx.fillRect(xStart, yEntry, boxW, slH);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(xStart, yEntry, boxW, slH);

        // برچسب ورودی LONG
        ctx.fillStyle = '#2ea043';
        ctx.fillRect(xStart, yEntry - 14, 40, 14);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('LONG', xStart + 6, yEntry - 3);

        // نتیجه خروج
        if (trade.closed) {
          const isWin = trade.result === 'WIN';
          ctx.fillStyle = isWin ? '#3fb950' : '#f85149';
          ctx.font = 'bold 9px sans-serif';
          ctx.fillText(isWin ? `+${cfg.tpPct}%` : `-${cfg.slPct}%`, xEnd - 28, isWin ? yTP + 11 : ySL - 4);
        }
      } else {
        // SHORT: سبز (TP) در پایین، قرمز (SL) در بالا
        const tpH = yTP - yEntry;
        const slH = yEntry - ySL;

        // باکس سود
        ctx.fillStyle = 'rgba(46, 160, 67, 0.20)';
        ctx.fillRect(xStart, yEntry, boxW, tpH);
        ctx.strokeStyle = '#2ea043';
        ctx.lineWidth = 1;
        ctx.strokeRect(xStart, yEntry, boxW, tpH);

        // باکس ضرر
        ctx.fillStyle = 'rgba(248, 81, 73, 0.20)';
        ctx.fillRect(xStart, ySL, boxW, slH);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(xStart, ySL, boxW, slH);

        // برچسب ورودی SHORT
        ctx.fillStyle = '#f85149';
        ctx.fillRect(xStart, yEntry - 14, 44, 14);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('SHORT', xStart + 5, yEntry - 3);

        if (trade.closed) {
          const isWin = trade.result === 'WIN';
          ctx.fillStyle = isWin ? '#3fb950' : '#f85149';
          ctx.font = 'bold 9px sans-serif';
          ctx.fillText(isWin ? `+${cfg.tpPct}%` : `-${cfg.slPct}%`, xEnd - 28, isWin ? yTP - 4 : ySL + 11);
        }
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

  // پنل جدول و آمار (ACCOUNT TABLE HUD)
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
      width: 260px;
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
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>فاز ترند (فیلتر جهت):</span>
          <span id="lsp-dir-filter" style="font-weight:bold;color:#e3b341">--</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>پوزیشن فعال مدل:</span>
          <span id="lsp-pos-status" style="font-weight:bold;color:#8b949e">بدون پوزیشن</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>وین‌ریت مدل (Win Rate):</span>
          <span id="lsp-winrate" style="font-weight:bold;color:#3fb950;direction:ltr">0.0%</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>ضریب سودآوری (Profit Factor):</span>
          <span id="lsp-pf" style="font-weight:bold;direction:ltr">0.0</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10px;color:#8b949e;border-top:1px solid #21262d;padding-top:6px;margin-top:4px">
          <span>نسبت ریسک به ریوارد:</span>
          <span style="direction:ltr;color:#c9d1d9">1 : ${(cfg.tpPct / cfg.slPct).toFixed(1)}</span>
        </div>
      </div>
    `;

    host.appendChild(w);
    $('lsp-cfg-btn').onclick = openConfigModal;
    $('lsp-close-btn').onclick = () => setActive(false);
  }

  function updateHUD(kVal, dVal) {
    const fEl = $('lsp-dir-filter');
    if (fEl) {
      if (filterState === 'LONG_ONLY') fEl.innerHTML = `<span style="color:#3fb950">فقط لانگ (LONG ONLY)</span>`;
      else if (filterState === 'SHORT_ONLY') fEl.innerHTML = `<span style="color:#f85149">فقط شورت (SHORT ONLY)</span>`;
      else fEl.innerHTML = `<span style="color:#8b949e">دوطرفه (BOTH)</span>`;
    }

    const posEl = $('lsp-pos-status');
    if (posEl) {
      if (currentActiveTrade) {
        const isL = currentActiveTrade.dir > 0;
        posEl.innerHTML = `<span style="color:${isL ? '#3fb950' : '#f85149'}">${isL ? '🟢 LONG' : '🔴 SHORT'}</span> (${currentActiveTrade.entry.toFixed(2)})`;
      } else {
        posEl.innerHTML = `<span style="color:#8b949e">آماده (در انتظار سیگنال)</span>`;
      }
    }

    const wrEl = $('lsp-winrate');
    if (wrEl) wrEl.textContent = `${statsSummary.winRate}% (${statsSummary.wins} از ${statsSummary.total})`;

    const pfEl = $('lsp-pf');
    if (pfEl) pfEl.textContent = `${statsSummary.profitFactor} (${statsSummary.totalR} R)`;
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
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">مدیریت خروج (Manual Exit Settings):</div>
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
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">همگرایی تایم‌فریم‌ها (Multi-Timeframe):</div>
        <div style="margin-bottom:6px">
          <label style="cursor:pointer"><input type="checkbox" id="lsp-in-tf2" ${cfg.useTf2 ? 'checked' : ''}> تأیید تایم‌فریم ۲ (۵ دقیقه)</label>
        </div>
        <div>
          <label style="cursor:pointer"><input type="checkbox" id="lsp-in-tf3" ${cfg.useTf3 ? 'checked' : ''}> تأیید تایم‌فریم ۳ (۱۵ دقیقه)</label>
        </div>
      </div>

      <div style="background:#161b22;padding:10px;border-radius:6px;border:1px solid #21262d;margin-bottom:12px">
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">فیلتر جهت کلان (Direction Filter):</div>
        <div style="margin-bottom:6px">
          <label style="cursor:pointer"><input type="checkbox" id="lsp-in-dirfilter" ${cfg.enableDirectionFilter ? 'checked' : ''}> فعال‌سازی فیلتر جهت روند (تایم‌فریم ۱ ساعته)</label>
        </div>
      </div>

      <button id="lsp-save-btn" style="width:100%;background:#238636;color:#fff;border:none;padding:8px;border-radius:6px;font-weight:bold;font-size:12px;cursor:pointer">ذخیره و اعمال</button>
    `;

    const closeAll = () => { bd.style.display = 'none'; m.style.display = 'none'; };
    $('lsp-m-close').onclick = closeAll;
    $('lsp-save-btn').onclick = () => {
      cfg.slPct = parseFloat($('lsp-in-sl').value) || 0.5;
      cfg.tpPct = parseFloat($('lsp-in-tp').value) || 1.0;
      cfg.useTf2 = $('lsp-in-tf2').checked;
      cfg.useTf3 = $('lsp-in-tf3').checked;
      cfg.enableDirectionFilter = $('lsp-in-dirfilter').checked;
      try { localStorage.setItem(LS_CFG_KEY, JSON.stringify(cfg)); } catch(e) {}
      closeAll();
      if (active) {
        if (cfg.useTf2) fetchMtfBars(curSym(), cfg.tf2);
        if (cfg.useTf3) fetchMtfBars(curSym(), cfg.tf3);
        if (cfg.enableDirectionFilter) fetchMtfBars(curSym(), cfg.filterTf);
      }
    };
  }

  function setActive(v) {
    active = v;
    const w = $('lsp-dock-wrapper');
    if (w) w.style.display = v ? 'block' : 'none';

    if (v) {
      initCanvas();
      if (cfg.useTf2) fetchMtfBars(curSym(), cfg.tf2);
      if (cfg.useTf3) fetchMtfBars(curSym(), cfg.tf3);
      if (cfg.enableDirectionFilter) fetchMtfBars(curSym(), cfg.filterTf);
      requestAnimationFrame(renderLoop);
    } else {
      historicalTrades = [];
      currentActiveTrade = null;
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
    openCfg: openConfigModal,
    getStats: () => statsSummary
  };
})();
