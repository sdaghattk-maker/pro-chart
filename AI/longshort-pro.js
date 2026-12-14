/**
 * longshort-pro.js
 * پیاده‌سازی مستقل اندیکاتور LongShort PRO v2
 * - اسیلاتور استوکاستیک چندتایم‌فریمی (MTF Stochastic Confluence)
 * - باکس‌های ورود، حد ضرر (SL) و حد سود (TP) درصد ثابت یا بر اساس تنظیمات
 * - کنترل کامل از طریق پنل اختصاصی شناور روی چارت
 */
(function() {
  'use strict';
  if (window.__LONGSHORT_PRO) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '1m');

  const LS_CFG_KEY = 'pc_lsp_cfg';
  const defCfg = () => ({
    enabled: false,
    kLen: 14,
    kSmooth: 3,
    dSmooth: 3,
    oversold: 20,
    overbought: 80,
    useTf1: true,
    useTf2: true,
    tf2: '5m',
    useTf3: false,
    tf3: '15m',
    slPct: 0.5,
    tpPct: 1.0,
    enableExits: true
  });

  let cfg = defCfg();
  try {
    const saved = localStorage.getItem(LS_CFG_KEY);
    if (saved) cfg = Object.assign(defCfg(), JSON.parse(saved));
  } catch(e) {}

  let active = false;
  let overlayCanvas = null, overlayCtx = null;
  let mtfCache = {};
  let lastSignals = [];
  let currentTrade = null;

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

  // واکشی داده تایم‌فریم‌های فرعی
  async function fetchTfData(symbol, targetTf) {
    if (targetTf === curTf()) return;
    try {
      const path = `/api/v3/klines?symbol=${symbol}&interval=${targetTf}&limit=120`;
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

  // اجرای موتور تحلیل سیگنال‌ها
  function runEngine() {
    if (!active || typeof D === 'undefined' || !D || !D.c || D.c.length < 35) return;
    const n = D.c.length;
    const bars = [];
    for (let i = 0; i < n; i++) {
      bars.push({
        time: Math.floor(D.ms[i] / 1000),
        o: D.o[i], h: D.h[i], l: D.l[i], c: D.c[i]
      });
    }

    const curStoch = calcStoch(bars, cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    let stoch2 = null, stoch3 = null;
    if (cfg.useTf2 && mtfCache[cfg.tf2]) stoch2 = calcStoch(mtfCache[cfg.tf2], cfg.kLen, cfg.kSmooth, cfg.dSmooth);
    if (cfg.useTf3 && mtfCache[cfg.tf3]) stoch3 = calcStoch(mtfCache[cfg.tf3], cfg.kLen, cfg.kSmooth, cfg.dSmooth);

    const signals = [];
    for (let i = cfg.kLen + 5; i < n; i++) {
      const k1 = curStoch.k[i], d1 = curStoch.d[i];
      const prevK1 = curStoch.k[i - 1], prevD1 = curStoch.d[i - 1];

      const crossUp = prevK1 <= prevD1 && k1 > d1;
      const crossDn = prevK1 >= prevD1 && k1 < d1;

      // بررسی شرایط تایم‌فریم ۱
      const cond1Long = !cfg.useTf1 || (k1 < cfg.oversold || prevK1 < cfg.oversold);
      const cond1Short = !cfg.useTf1 || (k1 > cfg.overbought || prevK1 > cfg.overbought);

      // تایم‌فریم ۲
      let cond2Long = true, cond2Short = true;
      if (cfg.useTf2 && stoch2 && stoch2.k.length) {
        const lastK2 = stoch2.k[stoch2.k.length - 1];
        cond2Long = lastK2 < cfg.oversold + 15;
        cond2Short = lastK2 > cfg.overbought - 15;
      }

      // تایم‌فریم ۳
      let cond3Long = true, cond3Short = true;
      if (cfg.useTf3 && stoch3 && stoch3.k.length) {
        const lastK3 = stoch3.k[stoch3.k.length - 1];
        cond3Long = lastK3 < cfg.oversold + 15;
        cond3Short = lastK3 > cfg.overbought - 15;
      }

      if (crossUp && cond1Long && cond2Long && cond3Long) {
        const entry = bars[i].c;
        const sl = entry * (1 - cfg.slPct / 100);
        const tp = entry * (1 + cfg.tpPct / 100);
        signals.push({ idx: i, time: bars[i].time, dir: 1, entry, sl, tp });
      } else if (crossDn && cond1Short && cond2Short && cond3Short) {
        const entry = bars[i].c;
        const sl = entry * (1 + cfg.slPct / 100);
        const tp = entry * (1 - cfg.tpPct / 100);
        signals.push({ idx: i, time: bars[i].time, dir: -1, entry, sl, tp });
      }
    }

    lastSignals = signals;
    currentTrade = signals.length ? signals[signals.length - 1] : null;
    updateHUD(curStoch.k[n - 1], curStoch.d[n - 1]);
  }

  // رسم باکس‌ها و علائم روی Canvas
  function drawCanvas() {
    if (!active || !overlayCanvas || !overlayCtx || typeof chart === 'undefined' || !chart || typeof cs === 'undefined' || !cs) return;
    const ctx = overlayCtx, dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, overlayCanvas.width / dpr, overlayCanvas.height / dpr);

    if (!lastSignals.length) return;
    const ts = chart.timeScale();

    // رسم ۵ سیگنال آخر
    const recents = lastSignals.slice(-5);
    for (const sig of recents) {
      const x = ts.timeToCoordinate(sig.time);
      if (x == null) continue;

      const yEntry = cs.priceToCoordinate(sig.entry);
      const ySL = cs.priceToCoordinate(sig.sl);
      const yTP = cs.priceToCoordinate(sig.tp);

      if (yEntry == null || ySL == null || yTP == null) continue;

      const boxW = 80;
      ctx.save();

      if (sig.dir > 0) {
        // ناحیه ریوارد (سبز)
        ctx.fillStyle = 'rgba(46, 160, 67, 0.25)';
        ctx.fillRect(x, yTP, boxW, yEntry - yTP);
        ctx.strokeStyle = '#2ea043';
        ctx.strokeRect(x, yTP, boxW, yEntry - yTP);

        // ناحیه ریسک (قرمز)
        ctx.fillStyle = 'rgba(248, 81, 73, 0.25)';
        ctx.fillRect(x, yEntry, boxW, ySL - yEntry);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(x, yEntry, boxW, ySL - yEntry);

        // برچسب LONG
        ctx.fillStyle = '#2ea043';
        ctx.fillRect(x, yEntry - 14, 40, 14);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('LONG', x + 6, yEntry - 3);
      } else {
        // ناحیه ریوارد (سبز)
        ctx.fillStyle = 'rgba(46, 160, 67, 0.25)';
        ctx.fillRect(x, yEntry, boxW, yTP - yEntry);
        ctx.strokeStyle = '#2ea043';
        ctx.strokeRect(x, yEntry, boxW, yTP - yEntry);

        // ناحیه ریسک (قرمز)
        ctx.fillStyle = 'rgba(248, 81, 73, 0.25)';
        ctx.fillRect(x, ySL, boxW, yEntry - ySL);
        ctx.strokeStyle = '#f85149';
        ctx.strokeRect(x, ySL, boxW, yEntry - ySL);

        // برچسب SHORT
        ctx.fillStyle = '#f85149';
        ctx.fillRect(x, yEntry - 14, 44, 14);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('SHORT', x + 5, yEntry - 3);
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
      width: 250px;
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
          <button id="lsp-cfg-btn" style="background:#21262d;border:1px solid #30363d;color:#c9d1d9;border-radius:3px;cursor:pointer;padding:1px 5px">⚙</button>
          <button id="lsp-close-btn" style="background:transparent;border:none;color:#8b949e;cursor:pointer;margin-right:4px">✕</button>
        </div>
      </div>
      <div id="lsp-body" style="padding:10px">
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>وضعیت استوکاستیک:</span>
          <span id="lsp-stoch-val" style="font-weight:bold;direction:ltr">--</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>آخرین سیگنال:</span>
          <span id="lsp-last-sig" style="font-weight:bold">--</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span>ریسک / ریوارد:</span>
          <span style="font-weight:bold;color:#3fb950;direction:ltr">1 : ${(cfg.tpPct / cfg.slPct).toFixed(1)}</span>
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
      sEl.innerHTML = `K: <span style="color:#58a6ff">${kVal.toFixed(1)}</span> | D: <span style="color:#f85149">${dVal.toFixed(1)}</span>`;
    }
    const sigEl = $('lsp-last-sig');
    if (sigEl && currentTrade) {
      const isL = currentTrade.dir > 0;
      sigEl.innerHTML = `<span style="color:${isL ? '#3fb950' : '#f85149'}">${isL ? '▲ LONG' : '▼ SHORT'}</span> (${currentTrade.entry.toFixed(2)})`;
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
      m.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:90%;max-width:340px;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px;z-index:10001;direction:rtl;color:#c9d1d9;font-size:11px;box-shadow:0 10px 30px rgba(0,0,0,0.85);display:none';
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
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">مدیریت ریسک و خروج (Exit Settings):</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">حد ضرر Stop Loss (%):</label>
            <input id="lsp-in-sl" type="number" step="0.1" value="${cfg.slPct}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#ff7b72;padding:5px;border-radius:4px;font-weight:bold;direction:ltr">
          </div>
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">حد سود Take Profit (%):</label>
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
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:8px">تنظیمات استوکاستیک (Stochastic):</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">محدوده اشباع خرید:</label>
            <input id="lsp-in-ob" type="number" value="${cfg.overbought}" style="width:100%;background:#0d1117;border:1px solid #30363d;color:#fff;padding:5px;border-radius:4px;direction:ltr">
          </div>
          <div>
            <label style="display:block;font-size:10px;color:#8b949e;margin-bottom:3px">محدوده اشباع فروش:</label>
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
      cfg.useTf2 = $('lsp-in-tf2').checked;
      cfg.useTf3 = $('lsp-in-tf3').checked;
      try { localStorage.setItem(LS_CFG_KEY, JSON.stringify(cfg)); } catch(e) {}
      closeAll();
      if (active) {
        if (cfg.useTf2) fetchTfData(curSym(), cfg.tf2);
        if (cfg.useTf3) fetchTfData(curSym(), cfg.tf3);
      }
    };
  }

  function setActive(v) {
    active = v;
    const w = $('lsp-dock-wrapper');
    if (w) w.style.display = v ? 'block' : 'none';

    if (v) {
      initCanvas();
      if (cfg.useTf2) fetchTfData(curSym(), cfg.tf2);
      if (cfg.useTf3) fetchTfData(curSym(), cfg.tf3);
      requestAnimationFrame(renderLoop);
    } else {
      lastSignals = [];
      if (overlayCtx && overlayCanvas) {
        overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
    }
  }

  function init() {
    injectHUD();
    // همگام‌سازی با تغییر استراتژی در چارت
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
