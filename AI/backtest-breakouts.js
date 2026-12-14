/**
 * backtest-breakouts.js
 * ماژول مستقل بک‌تستر برای بریک‌اوت MTF و بریک‌اوت ۲ (متوسط و بزرگ)
 * کاملاً ماژولار و مجزا — بدون دستکاری در هسته استراتژی‌های اصلی.
 */
(function() {
  'use strict';

  // اگر قبلاً لود شده، دوباره اجرا نشود
  if (window.__BREAKOUT_BACKTESTER) return;

  const $ = id => document.getElementById(id);

  // تبدیل آرایه داده D به فرمت کندل‌های استاندارد
  function getBars() {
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

  // محاسبه ATR در یک اندیس مشخص
  function calcAtr(bars, k, n = 14) {
    if (k < n || k >= bars.length) return 0;
    let s = 0;
    for (let i = k - n + 1; i <= k; i++) {
      s += Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i-1].c), Math.abs(bars[i].l - bars[i-1].c));
    }
    return s / n;
  }

  // تشخیص باکس MTF (طول ۱۴ تا ۲۸، آرام‌ترین نسبت ارتفاع)
  function detectMtfBox(bars, endIndex) {
    const n = endIndex + 1;
    if (n < 35) return null;
    let best = null, minRel = Infinity;
    for (let len = 14; len <= 28; len++) {
      for (let end = n - 1; end >= Math.max(10 + len, n - 20); end--) {
        const start = end - len + 1;
        if (start < 10) continue;
        let hi = -Infinity, lo = Infinity;
        for (let k = start; k <= end; k++) {
          if (bars[k].h > hi) hi = bars[k].h;
          if (bars[k].l < lo) lo = bars[k].l;
        }
        const rv = hi - lo, mid = (hi + lo) / 2;
        if (mid <= 0 || rv <= 0) continue;
        const rel = rv / mid, tol = rv * 0.22;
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

  // تشخیص باکس B2 (متوسط یا بزرگ، همراه فیلتر ATR، سوینگ و ER)
  function detectB2Box(bars, endIndex, mode = 'medium') {
    const n = endIndex + 1;
    const P = mode === 'large'
      ? { minLen: 40, maxLen: 80, minAtr: 4.0, maxAtr: 12.0, minTouch: 3, minSwing: 4, tol: 0.22, maxEr: 0.40 }
      : { minLen: 20, maxLen: 40, minAtr: 2.5, maxAtr: 12.0, minTouch: 3, minSwing: 3, tol: 0.22, maxEr: 0.45 };

    if (n < P.minLen + 20) return null;
    const emax = n - 1;
    let best = null, bs = -Infinity;

    for (let ln = P.minLen; ln <= P.maxLen; ln += 2) {
      for (let e = emax; e >= Math.max(15 + ln, emax - 25); e -= 2) {
        const s = e - ln + 1;
        if (s < 10) continue;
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

  // موتور شبیه‌سازی معامله کندل به کندل
  function runBacktest(stratType = 'b2_medium', maxBars = 500) {
    const allBars = getBars();
    if (allBars.length < 60) {
      return { error: 'دادهٔ کندل کافی روی چارت لود نشده است (حداقل ۶۰ کندل لازم است).' };
    }

    const startIdx = Math.max(35, allBars.length - maxBars);
    const bars = allBars;
    const trades = [];

    let inTrade = false;
    let currentTrade = null;
    let lastBoxEnd = -1;

    for (let i = startIdx; i < bars.length; i++) {
      // اگر معامله باز است، وضعیت آن را با کندل جاری بررسی کن
      if (inTrade && currentTrade) {
        const cur = bars[i];
        const isLong = currentTrade.dir > 0;

        // بررسی برخورد به تارگت‌ها یا استاپ
        if (isLong) {
          // لمس تارگت ۱
          if (!currentTrade.hitT1 && cur.h >= currentTrade.tp1) {
            currentTrade.hitT1 = true;
            currentTrade.activeSl = currentTrade.entryPrice; // ریسک‌فری
          }
          // لمس تارگت ۲
          if (currentTrade.hitT1 && !currentTrade.hitT2 && cur.h >= currentTrade.tp2) {
            currentTrade.hitT2 = true;
            currentTrade.activeSl = currentTrade.tp1; // استاپ پشت T1
          }
          // لمس تارگت ۳
          if (currentTrade.hitT2 && !currentTrade.hitT3 && cur.h >= currentTrade.tp3) {
            currentTrade.hitT3 = true;
          }

          // برخورد به استاپ فعلی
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
            // معامله با لمس TP3 کامل بسته می‌شود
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
          // پوزیشن SHORT
          if (!currentTrade.hitT1 && cur.l <= currentTrade.tp1) {
            currentTrade.hitT1 = true;
            currentTrade.activeSl = currentTrade.entryPrice; // ریسک‌فری
          }
          if (currentTrade.hitT1 && !currentTrade.hitT2 && cur.l <= currentTrade.tp2) {
            currentTrade.hitT2 = true;
            currentTrade.activeSl = currentTrade.tp1; // استاپ پشت T1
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

        // اگر تا آخرین کندل بسته نشد
        if (i === bars.length - 1 && inTrade) {
          currentTrade.closed = false;
          currentTrade.exitReason = 'OPEN_NOW';
          trades.push(currentTrade);
          break;
        }
        continue;
      }

      // اگر در معامله نیستیم، جستجوی شکست رنج در کندل جاری i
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

      // محاسبه اهداف T1, T2, T3 بر اساس ارتفاع باکس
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

    // محاسبه آمار و خروجی
    return evaluateStats(trades, stratType, maxBars);
  }

  // محاسبهٔ سود، درصد برخورد و امید ریاضی R
  function evaluateStats(trades, stratType, barsCount) {
    const closedTrades = trades.filter(t => t.closed);
    const total = closedTrades.length;
    if (total === 0) {
      return {
        total: 0,
        message: 'هیچ معاملهٔ بسته‌شده‌ای در این بازه یافت نشد.',
        stratType,
        barsCount
      };
    }

    let hitT1Count = 0;
    let hitT2Count = 0;
    let hitT3Count = 0;
    let fullSlCount = 0;
    let totalR = 0;
    let longWins = 0, longTotal = 0;
    let shortWins = 0, shortTotal = 0;

    closedTrades.forEach(t => {
      if (t.dir > 0) longTotal++; else shortTotal++;

      if (t.hitT1) {
        hitT1Count++;
        if (t.dir > 0) longWins++; else shortWins++;
      }
      if (t.hitT2) hitT2Count++;
      if (t.hitT3) hitT3Count++;
      if (!t.hitT1 && (t.exitReason === 'FULL_SL' || !t.hitT2)) fullSlCount++;

      // محاسبه R بر اساس مدل استاندارد خروج پله‌ای (۵۰٪ روی T1، ۳۰٪ روی T2، ۲۰٪ روی T3)
      let rReturn = 0;
      if (!t.hitT1) {
        // ۱۰۰٪ حجم در استاپ خورد
        rReturn = -1.0;
      } else if (t.hitT1 && !t.hitT2) {
        // ۵۰٪ روی T1 سود شد (+۰.۵R) و ۵۰٪ باقیمانده روی نقطه ورود بدون سود/زیان بسته شد (۰R)
        rReturn = 0.5 * 1.0 + 0.5 * 0.0; // +0.5R
      } else if (t.hitT2 && !t.hitT3) {
        // ۵۰٪ روی T1 (+0.5R) + ۳۰٪ روی T2 (+0.6R) + ۲۰٪ باقیمانده روی استاپ تریل T1 بسته شد (+0.2R)
        rReturn = 0.5 * 1.0 + 0.3 * 2.0 + 0.2 * 1.0; // +1.3R
      } else if (t.hitT3) {
        // تمام پله‌ها با موفقیت تا T3 لمس شدند:
        // ۵۰٪ * 1R + ۳۰٪ * 2R + ۲۰٪ * 3R
        rReturn = 0.5 * 1.0 + 0.3 * 2.0 + 0.2 * 3.0; // +1.7R
      }
      t.rReturn = rReturn;
      totalR += rReturn;
    });

    const winRateT1 = ((hitT1Count / total) * 100).toFixed(1);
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
      winRateT1,
      rateT2,
      rateT3,
      slRate,
      totalR: totalR.toFixed(1),
      avgR,
      longWins,
      longTotal,
      shortWins,
      shortTotal,
      stratType,
      barsCount,
      trades: closedTrades.slice(-15) // آخرین ۱۵ معامله برای مشاهده نمونه
    };
  }

  // رابط کاربری (UI) پاپ‌آپ مستقل بک‌تست
  function createUI() {
    if ($('bt-btn-trigger')) return;

    // دکمه شناور لایو
    const btn = document.createElement('button');
    btn.id = 'bt-btn-trigger';
    btn.innerHTML = '📊 تست آماری بریک‌اوت';
    btn.style.cssText = `
      position: fixed;
      bottom: 12px;
      left: 12px;
      z-index: 9999;
      background: linear-gradient(135deg, #1f6feb, #238636);
      color: #fff;
      border: 1px solid rgba(255,255,255,0.25);
      border-radius: 6px;
      padding: 6px 12px;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(0,0,0,0.4);
      font-family: inherit;
    `;
    btn.onclick = openModal;
    document.body.appendChild(btn);

    // ساخت مدال تاریک
    const modal = document.createElement('div');
    modal.id = 'bt-modal';
    modal.style.cssText = `
      display: none;
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: 90%;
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
      box-shadow: 0 10px 30px rgba(0,0,0,0.8);
      direction: rtl;
    `;
    document.body.appendChild(modal);

    // پس‌زمینهٔ محوکننده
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

  function openModal() {
    renderModalContent();
    const m = $('bt-modal'), b = $('bt-backdrop');
    if (m && b) { m.style.display = 'block'; b.style.display = 'block'; }
  }

  function closeModal() {
    const m = $('bt-modal'), b = $('bt-backdrop');
    if (m && b) { m.style.display = 'none'; b.style.display = 'none'; }
  }

  function renderModalContent(stats = null) {
    const m = $('bt-modal');
    if (!m) return;

    let statsHtml = '';
    if (stats) {
      if (stats.error) {
        statsHtml = `<div style="padding:10px;background:rgba(248,81,73,0.15);color:#ff7b72;border-radius:6px;margin-top:12px;font-size:11px">${stats.error}</div>`;
      } else if (stats.total === 0) {
        statsHtml = `<div style="padding:10px;background:rgba(210,153,34,0.15);color:#e3b341;border-radius:6px;margin-top:12px;font-size:11px">${stats.message || 'معامله‌ای ثبت نشد.'}</div>`;
      } else {
        const stratName = stats.stratType === 'mtf' ? 'بریک‌اوت MTF' : (stats.stratType === 'b2_large' ? 'بریک‌اوت ۲ (بزرگ)' : 'بریک‌اوت ۲ (متوسط)');
        statsHtml = `
          <div style="margin-top:14px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px">
            <div style="font-weight:800;color:#58a6ff;font-size:12px;margin-bottom:8px">📈 نتایج تست روی ${stats.total} معامله (${stratName})</div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;margin-bottom:10px">
              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #2ea043">
                <div style="color:#8b949e;font-size:10px">وین‌ریت پایه (لمس TP1)</div>
                <div style="font-size:16px;font-weight:800;color:#3fb950">${stats.winRateT1}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.hitT1Count} از ${stats.total} معامله</div>
              </div>

              <div style="background:#0d1117;padding:8px;border-radius:6px;border-left:3px solid #f85149">
                <div style="color:#8b949e;font-size:10px">برخورد مستقیم به استاپ (SL)</div>
                <div style="font-size:16px;font-weight:800;color:#ff7b72">${stats.slRate}%</div>
                <div style="color:#8b949e;font-size:9.5px">${stats.fullSlCount} از ${stats.total} معامله</div>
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

            <div style="background:#0d1117;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:11px;display:flex;justify-content:space-between">
              <span><b>امید ریاضی هر معامله (R):</b></span>
              <span style="color:${parseFloat(stats.avgR) >= 0 ? '#3fb950' : '#f85149'};font-weight:800;direction:ltr">${stats.avgR} R</span>
            </div>

            <div style="background:#0d1117;padding:8px 10px;border-radius:6px;font-size:11px;display:flex;justify-content:space-between">
              <span><b>مجموع برایند کل سود (R):</b></span>
              <span style="color:${parseFloat(stats.totalR) >= 0 ? '#3fb950' : '#f85149'};font-weight:800;direction:ltr">${stats.totalR} R</span>
            </div>
          </div>
        `;
      }
    }

    m.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #30363d;padding-bottom:10px;margin-bottom:12px">
        <b style="color:#f0f6fc;font-size:13px">📊 ماژول تست آماری بریک‌اوت‌ها (وین‌ریت و TP/SL)</b>
        <button id="bt-close-x" style="background:transparent;border:none;color:#8b949e;font-size:16px;cursor:pointer">✕</button>
      </div>

      <div style="font-size:11px;color:#8b949e;margin-bottom:12px;line-height:1.5">
        این ابزار بدون تغییر کد اصلی، شکست رنج‌های آرام و نرخ رسیدن به اهداف TP1 تا TP3 و استاپ‌لاس را طبق مدل خروج پله‌ای ۵۰-۳۰-۲۰ بررسی می‌کند.
      </div>

      <div style="margin-bottom:10px">
        <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;color:#c9d1d9">انتخاب استراتژی:</label>
        <select id="bt-strat-sel" style="width:100%;background:#161b22;color:#f0f6fc;border:1px solid #30363d;border-radius:6px;padding:6px;font-size:11px">
          <option value="b2_medium">بریک‌اوت ۲ · حالت متوسط (پیش‌فرض)</option>
          <option value="b2_large">بریک‌اوت ۲ · حالت بزرگ</option>
          <option value="mtf">بریک‌اوت MTF (باکس سریع)</option>
        </select>
      </div>

      <div style="margin-bottom:14px">
        <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;color:#c9d1d9">تعداد کندل‌های گذشته برای تست:</label>
        <select id="bt-bars-sel" style="width:100%;background:#161b22;color:#f0f6fc;border:1px solid #30363d;border-radius:6px;padding:6px;font-size:11px">
          <option value="300">۳۰۰ کندل اخیر</option>
          <option value="500" selected>۵۰۰ کندل اخیر</option>
          <option value="1000">۱۰۰۰ کندل اخیر</option>
          <option value="2000">حداکثر داده موجود</option>
        </select>
      </div>

      <button id="bt-run-btn" style="width:100%;background:#238636;color:#fff;border:none;border-radius:6px;padding:8px;font-size:12px;font-weight:800;cursor:pointer">
        🚀 اجرای بک‌تست
      </button>

      <div id="bt-results-container">
        ${statsHtml}
      </div>
    `;

    $('bt-close-x').onclick = closeModal;
    $('bt-run-btn').onclick = () => {
      const strat = $('bt-strat-sel').value;
      const bars = parseInt($('bt-bars-sel').value, 10) || 500;
      $('bt-run-btn').textContent = '⏳ در حال محاسبه...';
      setTimeout(() => {
        const res = runBacktest(strat, bars);
        renderModalContent(res);
      }, 50);
    };
  }

  // آماده‌سازی اتوماتیک پس از لود شدن صفحه
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    createUI();
  } else {
    window.addEventListener('DOMContentLoaded', createUI);
  }

  // اکسپورت کنترلر سراسری
  window.__BREAKOUT_BACKTESTER = {
    run: runBacktest,
    open: openModal,
    close: closeModal
  };
})();
