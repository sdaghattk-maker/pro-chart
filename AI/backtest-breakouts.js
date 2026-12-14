/**
 * backtest-breakouts.js
 * ماژول مستقل و اتوماتیک بک‌تستر برای بریک‌اوت MTF و بریک‌اوت ۲ (متوسط و بزرگ)
 * - اجرای اتوماتیک تست با تغییر استراتژی، نماد یا تایم‌فریم روی حداکثر دیتای موجود
 * - نمایش زندهٔ برچسب وین‌ریت روی هدر جدول کنار دکمه تنظیمات ⚙
 * - باز شدن پنجره ریز آمار و جزئیات با یک کلیک روی برچسب
 */
(function() {
  'use strict';

  if (window.__BREAKOUT_BACKTESTER) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curChartTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '5m');

  let lastCalculatedStats = null;
  let lastAutoSig = '';
  let isAutoRunning = false;

  // دریافت کندل‌های لودشده فعلی از متغیر D
  function getBarsFromD() {
    if (typeof D === 'undefined' || !D || !D.c || !D.c.length) return [];
    const n = D.c.length;
    const bars = [];
    for (let i = 0; i < n; i++) {
      bars.push({
        idx: i,
        time: Math.floor(D.ms[i] / 1000),
        o: D.o[i],
        h: D.h[i],
        l: D.l[i],
        c: D.c[i],
        v: D.v ? D.v[i] : 0
      });
    }
    return bars;
  }

  // واکشی داده کندل‌ها برای تایم‌فریم مشخص
  async function fetchTfBars(symbol, tfVal, count) {
    if (tfVal === 'current' || tfVal === curChartTf()) {
      const b = getBarsFromD();
      return b.slice(-count);
    }

    try {
      const path = `/api/v3/klines?symbol=${symbol}&interval=${tfVal}&limit=${Math.min(1000, Math.max(100, count))}`;
      let data = null;
      if (typeof jget === 'function') {
        data = await jget(path);
      } else {
        const res = await fetch('https://api.binance.com' + path);
        data = res.ok ? await res.json() : null;
      }

      if (data && data.length) {
        return data.map((r, i) => ({
          idx: i,
          time: Math.floor(r[0] / 1000),
          o: +r[1],
          h: +r[2],
          l: +r[3],
          c: +r[4],
          v: +r[5]
        }));
      }
    } catch (e) {
      console.error('Fetch TF Bars Error:', e);
    }

    return getBarsFromD().slice(-count);
  }

  // محاسبه ATR
  function calcAtr(bars, k, n = 14) {
    if (k < n || k >= bars.length) return 0;
    let s = 0;
    for (let i = k - n + 1; i <= k; i++) {
      s += Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i-1].c), Math.abs(bars[i].l - bars[i-1].c));
    }
    return s / n;
  }

  // تشخیص رنج باکس MTF (سریع: ۱۴ تا ۲۸ کندل)
  function detectMtfBox(bars, endIndex) {
    const n = endIndex + 1;
    if (n < 30) return null;
    let best = null, minRel = Infinity;
    for (let len = 14; len <= 28; len++) {
      for (let end = n - 1; end >= Math.max(10 + len, n - 22); end--) {
        const start = end - len + 1;
        if (start < 10) continue;
        let hi = -Infinity, lo = Infinity;
        for (let k = start; k <= end; k++) {
          if (bars[k].h > hi) hi = bars[k].h;
          if (bars[k].l < lo) lo = bars[k].l;
        }
        const rv = hi - lo, mid = (hi + lo) / 2;
        if (mid <= 0 || rv <= 0) continue;
        const rel = rv / mid, tol = rv * 0.24;
        let tT = 0, bT = 0;
        for (let k = start; k <= end; k++) {
          if (bars[k].h >= hi - tol) tT++;
          if (bars[k].l <= lo + tol) bT++;
        }
        if (tT >= 2 && bT >= 2 && rel < minRel) {
          minRel = rel;
          best = { start, end, top: hi, bot: lo, H: rv };
        }
      }
    }
    return best;
  }

  // تشخیص باکس بریک‌اوت ۲ (متوسط و بزرگ همراه فیلترهای استاندارد)
  function detectB2Box(bars, endIndex, mode = 'medium') {
    const n = endIndex + 1;
    const P = mode === 'large'
      ? { minLen: 35, maxLen: 85, minAtr: 3.2, maxAtr: 14.0, minTouch: 2, minSwing: 3, tol: 0.24, maxEr: 0.50 }
      : { minLen: 18, maxLen: 42, minAtr: 2.0, maxAtr: 14.0, minTouch: 2, minSwing: 3, tol: 0.24, maxEr: 0.50 };

    if (n < P.minLen + 15) return null;
    const emax = n - 1;
    let best = null, bs = -Infinity;

    for (let ln = P.minLen; ln <= P.maxLen; ln += 2) {
      for (let e = emax; e >= Math.max(12 + ln, emax - 30); e -= 2) {
        const s = e - ln + 1;
        if (s < 8) continue;
        let hi = -Infinity, lo = Infinity, path = 0;
        for (let k = s; k <= e; k++) {
          if (bars[k].h > hi) hi = bars[k].h;
          if (bars[k].l < lo) lo = bars[k].l;
          if (k > s) path += Math.abs(bars[k].c - bars[k-1].c);
        }
        const H = hi - lo, a = calcAtr(bars, e, 14);
        if (!(a > 0) || H < P.minAtr * a || H > P.maxAtr * a) continue;
        const er = path > 0 ? Math.abs(bars[e].c - bars[s].c) / path : 1;
        if (er > P.maxEr) continue;

        const tol = H * P.tol;
        let tT = 0, bT = 0, last = 0, sw = 0;
        for (let k = s; k <= e; k++) {
          const t = bars[k].h >= hi - tol, u = bars[k].l <= lo + tol;
          if (t) tT++; if (u) bT++;
          const z = t && u ? 0 : t ? 1 : u ? -1 : 0;
          if (z !== 0) { if (last !== 0 && z !== last) sw++; last = z; }
        }
        if (tT < P.minTouch || bT < P.minTouch || sw < P.minSwing) continue;
        const sc = Math.min(sw, 8) + Math.min(tT, bT) * 0.5 + ln / 10 - er * 2;
        if (sc > bs) { bs = sc; best = { start: s, end: e, top: hi, bot: lo, H }; }
      }
    }
    return best;
  }

  // شبیه‌سازی معامله و محاسبه وین‌ریت
  async function runBacktest(stratType = 'b2_medium', maxBars = 1000, tfVal = 'current') {
    const symbol = curSym();
    const effectiveTf = (tfVal === 'current') ? curChartTf() : tfVal;
    const bars = await fetchTfBars(symbol, tfVal, maxBars);

    if (!bars || bars.length < 40) {
      return { error: 'دادهٔ کندل کافی برای این تایم‌فریم دریافت نشد (حداقل ۴۰ کندل لازم است).' };
    }

    const startIdx = Math.max(30, bars.length - maxBars);
    const trades = [];

    let inTrade = false;
    let currentTrade = null;
    let lastBoxEnd = -1;

    for (let i = startIdx; i < bars.length; i++) {
      if (inTrade && currentTrade) {
        const cur = bars[i];
        const isLong = currentTrade.dir > 0;

        if (isLong) {
          if (!currentTrade.hitT1 && cur.h >= currentTrade.tp1) {
            currentTrade.hitT1 = true;
            currentTrade.activeSl = currentTrade.entryPrice; // ریسک‌فری
          }
          if (currentTrade.hitT1 && !currentTrade.hitT2 && cur.h >= currentTrade.tp2) {
            currentTrade.hitT2 = true;
            currentTrade.activeSl = currentTrade.tp1; // قفل پشت T1
          }
          if (currentTrade.hitT2 && !currentTrade.hitT3 && cur.h >= currentTrade.tp3) {
            currentTrade.hitT3 = true;
          }

          if (cur.l <= currentTrade.activeSl) {
            currentTrade.closed = true;
            currentTrade.exitIndex = i;
            currentTrade.exitPrice = currentTrade.activeSl;
            currentTrade.exitReason = currentTrade.hitT2 ? 'SL_TRAIL_T1' : currentTrade.hitT1 ? 'BE_STOP' : 'FULL_SL';
            inTrade = false;
            trades.push(currentTrade);
            currentTrade = null;
            continue;
          } else if (currentTrade.hitT3) {
            currentTrade.closed = true;
            currentTrade.exitIndex = i;
            currentTrade.exitPrice = currentTrade.tp3;
            currentTrade.exitReason = 'FULL_TP3';
            inTrade = false;
            trades.push(currentTrade);
            currentTrade = null;
            continue;
          }
        } else {
          if (!currentTrade.hitT1 && cur.l <= currentTrade.tp1) {
            currentTrade.hitT1 = true;
            currentTrade.activeSl = currentTrade.entryPrice;
          }
          if (currentTrade.hitT1 && !currentTrade.hitT2 && cur.l <= currentTrade.tp2) {
            currentTrade.hitT2 = true;
            currentTrade.activeSl = currentTrade.tp1;
          }
          if (currentTrade.hitT2 && !currentTrade.hitT3 && cur.l <= currentTrade.tp3) {
            currentTrade.hitT3 = true;
          }

          if (cur.h >= currentTrade.activeSl) {
            currentTrade.closed = true;
            currentTrade.exitIndex = i;
            currentTrade.exitPrice = currentTrade.activeSl;
            currentTrade.exitReason = currentTrade.hitT2 ? 'SL_TRAIL_T1' : currentTrade.hitT1 ? 'BE_STOP' : 'FULL_SL';
            inTrade = false;
            trades.push(currentTrade);
            currentTrade = null;
            continue;
          } else if (currentTrade.hitT3) {
            currentTrade.closed = true;
            currentTrade.exitIndex = i;
            currentTrade.exitPrice = currentTrade.tp3;
            currentTrade.exitReason = 'FULL_TP3';
            inTrade = false;
            trades.push(currentTrade);
            currentTrade = null;
            continue;
          }
        }

        if (i === bars.length - 1 && inTrade) {
          currentTrade.closed = false;
          currentTrade.exitReason = 'OPEN_NOW';
          trades.push(currentTrade);
          break;
        }
        continue;
      }

      let box = null;
      if (stratType === 'mtf') {
        box = detectMtfBox(bars, i - 1);
      } else if (stratType === 'b2_large') {
        box = detectB2Box(bars, i - 1, 'large');
      } else {
        box = detectB2Box(bars, i - 1, 'medium');
      }

      if (!box || box.end <= lastBoxEnd) continue;

      const c = bars[i].c;
      const isBreakUp = c > box.top;
      const isBreakDn = c < box.bot;

      if (!isBreakUp && !isBreakDn) continue;

      const dir = isBreakUp ? 1 : -1;
      const entryPrice = c;
      const initialSl = dir > 0 ? box.bot : box.top;
      const riskDist = Math.abs(entryPrice - initialSl);

      if (riskDist <= 0) continue;

      const tp1 = dir > 0 ? entryPrice + box.H * 1.0 : entryPrice - box.H * 1.0;
      const tp2 = dir > 0 ? entryPrice + box.H * 2.0 : entryPrice - box.H * 2.0;
      const tp3 = dir > 0 ? entryPrice + box.H * 3.0 : entryPrice - box.H * 3.0;

      lastBoxEnd = box.end;
      inTrade = true;
      currentTrade = {
        dir,
        entryIndex: i,
        entryTime: bars[i].time,
        entryPrice,
        initialSl,
        activeSl: initialSl,
        riskDist,
        tp1,
        tp2,
        tp3,
        boxH: box.H,
        hitT1: false,
        hitT2: false,
        hitT3: false,
        closed: false,
        exitReason: ''
      };
    }

    const evaluated = evaluateStats(trades, stratType, bars.length, effectiveTf, symbol);
    lastCalculatedStats = evaluated;
    return evaluated;
  }

  // محاسبه آمار و استخراج وین‌ریت
  function evaluateStats(trades, stratType, barsCount, effectiveTf, symbol) {
    const closedTrades = trades.filter(t => t.closed);
    const total = closedTrades.length;
    if (total === 0) {
      return {
        total: 0,
        message: 'هیچ معاملهٔ بسته‌شده‌ای در این بازه یافت نشد. می‌توانید تعداد کندل را افزایش دهید یا تایم‌فریم دیگری را انتخاب کنید.',
        stratType,
        barsCount,
        effectiveTf,
        symbol
      };
    }

    let hitT1Count = 0;
    let hitT2Count = 0;
    let hitT3Count = 0;
    let fullSlCount = 0;
    let totalR = 0;

    closedTrades.forEach(t => {
      if (t.hitT1) hitT1Count++;
      if (t.hitT2) hitT2Count++;
      if (t.hitT3) hitT3Count++;
      if (!t.hitT1 && (t.exitReason === 'FULL_SL' || !t.hitT2)) fullSlCount++;

      let rReturn = 0;
      if (!t.hitT1) {
        rReturn = -1.0;
      } else if (t.hitT1 && !t.hitT2) {
        rReturn = 0.5;
      } else if (t.hitT2 && !t.hitT3) {
        rReturn = 1.3;
      } else if (t.hitT3) {
        rReturn = 1.7;
      }
      t.rReturn = rReturn;
      totalR += rReturn;
    });

    const winRateVal = ((hitT1Count / total) * 100).toFixed(1);
    const rateT2 = ((hitT2Count / total) * 100).toFixed(1);
    const rateT3 = ((hitT3Count / total) * 100).toFixed(1);
    const slRate = ((fullSlCount / total) * 100).toFixed(1);
    const avgR = (totalR / total).toFixed(2);

    return {
      total,
      hitT1Count,
      hitT2Count,
      hitT3Count,
      fullSlCount,
      winRate: winRateVal,
      rateT2,
      rateT3,
      slRate,
      totalR: totalR.toFixed(1),
      avgR,
      stratType,
      barsCount,
      effectiveTf,
      symbol
    };
  }

  // متصل کردن دکمه‌ها و برچسب‌های زنده در هدر جدول‌ها
  function attachBadges() {
    // 1. برچسب روی جدول بریک‌اوت ۲ (کنار دکمه تنظیمات b2-gear)
    const b2Gear = $('b2-gear');
    if (b2Gear && b2Gear.parentElement && !$('b2-bt-badge')) {
      const btn = document.createElement('button');
      btn.id = 'b2-bt-badge';
      btn.style.cssText = 'padding:1px 5px;font-size:10px;font-weight:800;cursor:pointer;border-radius:3px;line-height:1.2;background:#21262d;border:1px solid #30363d;color:#3fb950;margin-left:3px;display:inline-flex;align-items:center;gap:2px';
      btn.innerHTML = '📊 —';
      btn.title = 'وین‌ریت و تست اتوماتیک بریک‌اوت ۲ (کلیک برای مشاهده)';
      btn.onclick = openModal;
      b2Gear.parentElement.insertBefore(btn, b2Gear);
    }

    // 2. برچسب روی جدول بریک‌اوت MTF (کنار دکمه تنظیمات sb-gear)
    const sbGear = $('sb-gear');
    if (sbGear && sbGear.parentElement && !$('sb-bt-badge')) {
      const btn = document.createElement('button');
      btn.id = 'sb-bt-badge';
      btn.style.cssText = 'padding:1px 5px;font-size:10px;font-weight:800;cursor:pointer;border-radius:3px;line-height:1.2;background:#21262d;border:1px solid #30363d;color:#3fb950;margin-left:3px;display:inline-flex;align-items:center;gap:2px';
      btn.innerHTML = '📊 —';
      btn.title = 'وین‌ریت و تست اتوماتیک بریک‌اوت MTF (کلیک برای مشاهده)';
      btn.onclick = openModal;
      sbGear.parentElement.insertBefore(btn, sbGear);
    }

    // 3. همچنین در نوار ابزار سمت چپ (#tools)
    const tb = $('tools');
    if (tb && !$('bt-tool-btn')) {
      const btn = document.createElement('button');
      btn.id = 'bt-tool-btn';
      btn.innerHTML = '📊';
      btn.title = 'تست وین‌ریت و آمار بریک‌اوت';
      btn.style.cssText = 'color:#58a6ff;font-size:16px;cursor:pointer;border-top:1px solid #30363d;margin-top:6px;padding-top:6px';
      btn.onclick = openModal;
      tb.appendChild(btn);
    }
  }

  // بروزرسانی رنگ و عدد برچسب هدر
  function updateHeaderBadges(stats) {
    if (!stats) return;
    const wr = stats.total > 0 ? `${stats.winRate}%` : '—';
    const col = stats.total === 0 ? '#8b949e' : (parseFloat(stats.winRate) >= 60 ? '#3fb950' : (parseFloat(stats.winRate) >= 45 ? '#e3b341' : '#ff7b72'));

    const b2Badge = $('b2-bt-badge');
    if (b2Badge) {
      b2Badge.style.color = col;
      b2Badge.innerHTML = `📊 ${wr}`;
    }

    const sbBadge = $('sb-bt-badge');
    if (sbBadge) {
      sbBadge.style.color = col;
      sbBadge.innerHTML = `📊 ${wr}`;
    }
  }

  // موتور اجرای اتوماتیک مداوم
  async function autoRunEngine() {
    if (isAutoRunning) return;
    attachBadges();

    const curS = (typeof strat !== 'undefined' && strat) ? strat : 'b2';
    if (curS !== 'b2' && curS !== 'mtf') return;

    if (typeof D === 'undefined' || !D || !D.c || D.c.length < 40) return;

    let subType = 'b2_medium';
    if (curS === 'mtf') {
      subType = 'mtf';
    } else if (window.__BRK2 && window.__BRK2.cfg && window.__BRK2.cfg().mode === 'large') {
      subType = 'b2_large';
    }

    const sig = `${curSym()}_${curChartTf()}_${curS}_${subType}_${D.c.length}_${D.c[D.c.length - 1]}`;
    if (sig === lastAutoSig) return;

    lastAutoSig = sig;
    isAutoRunning = true;

    try {
      // اجرای تست اتوماتیک روی حداکثر داده کندل‌های موجود چارت
      const res = await runBacktest(subType, D.c.length, 'current');
      updateHeaderBadges(res);
    } catch (e) {
      console.error('Auto backtest error:', e);
    } finally {
      isAutoRunning = false;
    }
  }

  function createUI() {
    attachBadges();

    if ($('bt-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'bt-modal';
    modal.style.cssText = `
      display: none;
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: 92%;
      max-width: 480px;
      max-height: 85vh;
      overflow-y: auto;
      background: #0d1117;
      border: 1px solid #30363d;
      border-radius: 10px;
      padding: 16px;
      color: #c9d1d9;
      font-family: inherit;
      z-index: 10000;
      box-shadow: 0 10px 30px rgba(0,0,0,0.85);
      direction: rtl;
    `;
    document.body.appendChild(modal);

    const backdrop = document.createElement('div');
    backdrop.id = 'bt-backdrop';
    backdrop.style.cssText = `
      display: none;
      position: fixed;
      top: 0; left: 0; width: 100%; height: 100%;
      background: rgba(0,0,0,0.65);
      z-index: 9999;
    `;
    backdrop.onclick = closeModal;
    document.body.appendChild(backdrop);
  }

  async function openModal() {
    const m = $('bt-modal'), b = $('bt-backdrop');
    if (m && b) { m.style.display = 'block'; b.style.display = 'block'; }

    // اگر قبلاً در پس‌زمینه محاسبه شده، فوراً نمایش بده
    if (lastCalculatedStats) {
      renderModalContent(lastCalculatedStats, false);
    } else {
      renderModalContent(null, true);
      const curS = (typeof strat !== 'undefined' && strat === 'mtf') ? 'mtf' : (window.__BRK2 && window.__BRK2.cfg().mode === 'large' ? 'b2_large' : 'b2_medium');
      const res = await runBacktest(curS, D ? D.c.length : 1000, 'current');
      renderModalContent(res, false);
      updateHeaderBadges(res);
    }
  }

  function closeModal() {
    const m = $('bt-modal'), b = $('bt-backdrop');
    if (m && b) { m.style.display = 'none'; b.style.display = 'none'; }
  }

  function renderModalContent(stats = null, loading = false) {
    const m = $('bt-modal');
    if (!m) return;

    let statsHtml = '';
    if (loading) {
      statsHtml = `
        <div style="margin-top:14px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:20px;text-align:center">
          <div style="font-size:14px;color:#58a6ff;font-weight:700">⏳ در حال محاسبه وین‌ریت و تحلیل اهداف...</div>
          <div style="font-size:11px;color:#8b949e;margin-top:6px">اسکن حداکثر کندل‌های موجود چارت</div>
        </div>
      `;
    } else if (stats) {
      if (stats.error) {
        statsHtml = `<div style="padding:10px;background:rgba(248,81,73,0.15);color:#ff7b72;border-radius:6px;margin-top:12px;font-size:11px">${stats.error}</div>`;
      } else if (stats.total === 0) {
        statsHtml = `<div style="padding:10px;background:rgba(210,153,34,0.15);color:#e3b341;border-radius:6px;margin-top:12px;font-size:11px">${stats.message}</div>`;
      } else {
        const stratName = stats.stratType === 'mtf' ? 'بریک‌اوت MTF' : (stats.stratType === 'b2_large' ? 'بریک‌اوت ۲ (بزرگ)' : 'بریک‌اوت ۲ (متوسط)');
        const winRateColor = parseFloat(stats.winRate) >= 60 ? '#3fb950' : (parseFloat(stats.winRate) >= 45 ? '#e3b341' : '#ff7b72');

        statsHtml = `
          <div style="margin-top:14px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px">
            <!-- بنر درشت وین‌ریت اصلی -->
            <div style="background:linear-gradient(135deg,rgba(46,160,67,0.22),rgba(56,139,253,0.18));border:1.5px solid #2ea043;border-radius:8px;padding:12px;text-align:center;margin-bottom:12px">
              <div style="font-size:12px;color:#8b949e;font-weight:700;margin-bottom:2px">🏆 وین‌ریت کل (WIN RATE)</div>
              <div style="font-size:28px;font-weight:900;color:${winRateColor};letter-spacing:-0.5px">${stats.winRate}%</div>
              <div style="font-size:11px;color:#c9d1d9;margin-top:2px"><b>${stats.hitT1Count} معامله برنده (لمس TP1)</b> از مجموع ${stats.total} شکست معتبر</div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <span style="font-weight:800;color:#58a6ff;font-size:12px">📊 ریز آمار اهداف (${stratName})</span>
              <span style="font-size:10px;color:#e3b341;background:rgba(210,153,34,0.15);padding:2px 6px;border-radius:4px">${stats.symbol} · ${stats.effectiveTf}</span>
            </div>

            <!-- جعبه‌های درصد برخورد به TP1, TP2, TP3 و استاپ -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;margin-bottom:10px">
              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #2ea043">
                <div style="color:#8b949e;font-size:10px">نرخ برد تا TP1 (سیو ۵۰٪)</div>
                <div style="font-size:15px;font-weight:800;color:#3fb950">${stats.winRate}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.hitT1Count} معامله موفق</div>
              </div>

              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #f85149">
                <div style="color:#8b949e;font-size:10px">نرخ باخت (استاپ کامل SL)</div>
                <div style="font-size:15px;font-weight:800;color:#ff7b72">${stats.slRate}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.fullSlCount} معامله باخت</div>
              </div>

              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #388bfd">
                <div style="color:#8b949e;font-size:10px">نرخ لمس تارگت ۲ (TP2)</div>
                <div style="font-size:14px;font-weight:800;color:#58a6ff">${stats.rateT2}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.hitT2Count} معامله</div>
              </div>

              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #a371f7">
                <div style="color:#8b949e;font-size:10px">نرخ لمس تارگت ۳ (TP3)</div>
                <div style="font-size:14px;font-weight:800;color:#d2a8ff">${stats.rateT3}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.hitT3Count} معامله</div>
              </div>
            </div>

            <!-- امید ریاضی و برایند سود -->
            <div style="background:#0d1117;padding:8px 10px;border-radius:6px;margin-bottom:6px;font-size:11px;display:flex;justify-content:space-between">
              <span><b>میانگین سود در هر معامله (امید ریاضی):</b></span>
              <span style="color:${parseFloat(stats.avgR) >= 0 ? '#3fb950' : '#f85149'};font-weight:800;direction:ltr">${stats.avgR} R</span>
            </div>

            <div style="background:#0d1117;padding:8px 10px;border-radius:6px;font-size:11px;display:flex;justify-content:space-between">
              <span><b>برایند مجموع سود (R):</b></span>
              <span style="color:${parseFloat(stats.totalR) >= 0 ? '#3fb950' : '#f85149'};font-weight:800;direction:ltr">${stats.totalR} R</span>
            </div>
          </div>
        `;
      }
    }

    const curTfName = curChartTf();
    const curActiveStrat = (typeof strat !== 'undefined' && strat === 'mtf') ? 'mtf' : (window.__BRK2 && window.__BRK2.cfg && window.__BRK2.cfg().mode === 'large' ? 'b2_large' : 'b2_medium');

    m.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #30363d;padding-bottom:10px;margin-bottom:12px">
        <b style="color:#f0f6fc;font-size:13px">📊 تست وین‌ریت و درصد برخورد به TP / SL</b>
        <button id="bt-close-x" style="background:transparent;border:none;color:#8b949e;font-size:16px;cursor:pointer">✕</button>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <div>
          <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;color:#c9d1d9">استراتژی:</label>
          <select id="bt-strat-sel" style="width:100%;background:#161b22;color:#f0f6fc;border:1px solid #30363d;border-radius:6px;padding:6px;font-size:11px">
            <option value="b2_medium" ${curActiveStrat === 'b2_medium' ? 'selected' : ''}>بریک‌اوت ۲ (متوسط)</option>
            <option value="b2_large" ${curActiveStrat === 'b2_large' ? 'selected' : ''}>بریک‌اوت ۲ (بزرگ)</option>
            <option value="mtf" ${curActiveStrat === 'mtf' ? 'selected' : ''}>بریک‌اوت MTF</option>
          </select>
        </div>

        <div>
          <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;color:#c9d1d9">تایم‌فریم تست:</label>
          <select id="bt-tf-sel" style="width:100%;background:#161b22;color:#f0f6fc;border:1px solid #30363d;border-radius:6px;padding:6px;font-size:11px">
            <option value="current" selected>تایم‌فریم فعلی (${curTfName})</option>
            <option value="1m">۱ دقیقه (1m)</option>
            <option value="3m">۳ دقیقه (3m)</option>
            <option value="5m">۵ دقیقه (5m)</option>
            <option value="15m">۱۵ دقیقه (15m)</option>
            <option value="30m">۳۰ دقیقه (30m)</option>
            <option value="1h">۱ ساعت (1h)</option>
            <option value="4h">۴ ساعت (4h)</option>
            <option value="1d">۱ روز (1d)</option>
          </select>
        </div>
      </div>

      <div style="margin-bottom:14px">
        <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;color:#c9d1d9">تعداد کندل‌های گذشته:</label>
        <select id="bt-bars-sel" style="width:100%;background:#161b22;color:#f0f6fc;border:1px solid #30363d;border-radius:6px;padding:6px;font-size:11px">
          <option value="1500" selected>حداکثر داده موجود چارت</option>
          <option value="1000">۱۰۰۰ کندل اخیر</option>
          <option value="500">۵۰۰ کندل اخیر</option>
          <option value="300">۳۰۰ کندل اخیر</option>
        </select>
      </div>

      <button id="bt-run-btn" style="width:100%;background:#238636;color:#fff;border:none;border-radius:6px;padding:8px;font-size:12px;font-weight:800;cursor:pointer">
        🔄 محاسبه دستی مجدد
      </button>

      <div id="bt-results-container">
        ${statsHtml}
      </div>
    `;

    $('bt-close-x').onclick = closeModal;
    $('bt-run-btn').onclick = async () => {
      const stratVal = $('bt-strat-sel').value;
      const tfVal = $('bt-tf-sel').value;
      const bars = parseInt($('bt-bars-sel').value, 10) || 1000;
      $('bt-run-btn').textContent = '⏳ در حال محاسبه...';
      $('bt-run-btn').disabled = true;

      const res = await runBacktest(stratVal, bars, tfVal);
      renderModalContent(res, false);
      updateHeaderBadges(res);
    };
  }

  // آماده‌سازی و راه‌اندازی مانیتور اتوماتیک
  function init() {
    createUI();
    setInterval(autoRunEngine, 1500);
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    init();
  } else {
    window.addEventListener('DOMContentLoaded', init);
  }

  window.__BREAKOUT_BACKTESTER = {
    run: runBacktest,
    open: openModal,
    close: closeModal,
    getStats: () => lastCalculatedStats
  };
})();
