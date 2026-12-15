/**
 * backtest-breakouts.js  (v5)
 * بک‌تست مستقل و حرفه‌ای بریک‌اوت MTF و بریک‌اوت ۲
 * - دارای فیلترهای اختیاری «تأیید روند ماکرو» و «مومنتوم کندل شکست» (پیش‌فرض فعال و تیک‌خورده)
 * - دکمه دسترسی مستقیم روی هدر جدول‌های بریک‌اوت
 * - بدون دکمه در نوار بالای چارت
 */
(function () {
  'use strict';
  if (window.__BREAKOUT_BACKTESTER) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curChartTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '5m');
  const SPLIT = [0.5, 0.3, 0.2];
  const WINDOW = 220;

  // فیلترهای کیفی انتخابی (به‌صورت پیش‌فرض تیک‌خورده)
  let optMacroFilter = true;
  let optMomentumFilter = true;

  let lastStats = null, lastSig = '', running = false;

  function getBars() {
    if (typeof D === 'undefined' || !D || !D.c || !D.c.length) return [];
    const out = new Array(D.c.length);
    for (let i = 0; i < D.c.length; i++) {
      out[i] = {
        ms: D.ms[i],
        time: Math.floor(D.ms[i] / 1000),
        o: D.o[i], h: D.h[i], l: D.l[i], c: D.c[i]
      };
    }
    return out;
  }

  function calcEma(bars, len) {
    const n = bars.length;
    const ema = new Float64Array(n);
    if (n < len) return ema;
    let s = 0;
    for (let i = 0; i < len; i++) s += bars[i].c;
    ema[len - 1] = s / len;
    const k = 2 / (len + 1);
    for (let i = len; i < n; i++) ema[i] = bars[i].c * k + ema[i - 1] * (1 - k);
    return ema;
  }

  function activeEngine() {
    const s = (typeof strat !== 'undefined') ? strat : '';
    if (s === 'mtf' && window.__SPRINGBOARD && window.__SPRINGBOARD._core) {
      const c = window.__SPRINGBOARD.cfg ? window.__SPRINGBOARD.cfg() : {};
      return { type: 'mtf', label: 'بریک‌اوت MTF', core: window.__SPRINGBOARD._core, maxChase: (c && c.maxChase) || 0.4, cfgSig: JSON.stringify(c) };
    }
    if (s === 'b2' && window.__BRK2 && window.__BRK2._core) {
      const c = window.__BRK2.cfg();
      let mc = 0.4;
      try { mc = window.__BRK2._core.effP(c[c.mode], c.sens).maxChase; } catch (e) {}
      return { type: 'b2_' + c.mode, label: 'بریک‌اوت ۲ (' + (c.mode === 'large' ? 'بزرگ' : 'متوسط') + ')', core: window.__BRK2._core, maxChase: mc, cfgSig: JSON.stringify(c) };
    }
    return null;
  }

  async function walkForward(eng, bars) {
    const trades = [];
    const used = new Set();
    let box = null, tr = null;
    const n = bars.length;
    const first = 40;

    // محاسبه روند ماکرو برای فیلتر ترند
    const macroEma = optMacroFilter ? calcEma(bars, 50) : null;

    for (let i = first; i < n; i++) {
      const bar = bars[i];
      if (i % 40 === 0) await new Promise(r => setTimeout(r, 0));

      if (tr) {
        const L = tr.dir > 0;
        const hit = p => L ? bar.h >= p : bar.l <= p;
        const stopHit = L ? bar.l <= tr.sl : bar.h >= tr.sl;
        if (stopHit) {
          tr.exit = tr.sl; tr.closed = true; tr.exitIdx = i;
          trades.push(tr); tr = null;
        } else {
          let moved = true;
          while (moved && tr.stage < 3) {
            moved = false;
            const tp = tr.tp[tr.stage];
            if (hit(tp)) {
              tr.stage++; moved = true;
              if (tr.stage === 1) tr.nextSl = tr.entry;
              if (tr.stage === 2) tr.nextSl = tr.tp[0];
            }
          }
          if (tr.stage === 3) { tr.exit = tr.tp[2]; tr.closed = true; tr.exitIdx = i; trades.push(tr); tr = null; }
          else if (tr.nextSl != null) { tr.sl = tr.nextSl; tr.nextSl = null; }
        }
        if (tr) continue;
      }

      const lo = Math.max(0, i - WINDOW + 1);
      const win = bars.slice(lo, i + 1);
      try { box = eng.core.pickBox(box, win); } catch (e) { box = null; }
      if (!box || box.fb) continue;

      const c = bar.c;
      const dir = c > box.boxTop ? 1 : (c < box.boxBottom ? -1 : 0);
      if (!dir) continue;
      const key = box.boxTop + '_' + box.boxBottom + '_' + box.endTime;
      if (used.has(key)) continue;

      const H = box.boxHeight;
      const t = dir > 0 ? [box.targetUp1, box.targetUp2, box.targetUp3] : [box.targetDn1, box.targetDn2, box.targetDn3];
      const edge = dir > 0 ? box.boxTop : box.boxBottom;
      let spent = false;
      for (let k = box.endIdx + 1; k < win.length - 1; k++) { if (dir > 0 ? win[k].h >= t[0] : win[k].l <= t[0]) { spent = true; break; } }
      const late = dir * (c - t[0]) >= 0 || dir * (c - edge) > eng.maxChase * H || spent;
      used.add(key);
      if (late) continue;

      // فیلتر ۱: تأیید روند ماکرو (تایم‌فریم بالاتر)
      if (optMacroFilter && macroEma && macroEma[i]) {
        if (dir > 0 && c < macroEma[i]) continue; // در روند نزولی ماکرو خرید نمی‌کند
        if (dir < 0 && c > macroEma[i]) continue; // در روند صعودی ماکرو فروش نمی‌کند
      }

      // فیلتر ۲: قدرت و مومنتوم کندل شکست
      if (optMomentumFilter) {
        const barRange = bar.h - bar.l;
        const bodyRange = Math.abs(bar.c - bar.o);
        if (barRange > 0) {
          const bodyRatio = bodyRange / barRange;
          if (bodyRatio < 0.45) continue; // کندل‌های ضعیف یا دوجی و سایه‌دار فیلتر می‌شوند
          // کندل باید در یک‌سوم بالا (برای خرید) یا یک‌سوم پایین (برای فروش) بسته شود
          if (dir > 0 && (bar.c - bar.l) / barRange < 0.65) continue;
          if (dir < 0 && (bar.h - bar.c) / barRange < 0.65) continue;
        }
      }

      const sl = dir > 0 ? box.boxBottom : box.boxTop;
      const risk = Math.abs(c - sl);
      if (!(risk > 0)) continue;
      tr = { dir, entryIdx: i, entry: c, sl, sl0: sl, risk, tp: t, stage: 0, nextSl: null, closed: false };
    }
    if (tr) trades.push(tr);
    return trades;
  }

  function resultR(t) {
    const rk = t.tp.map(p => Math.abs(p - t.entry) / t.risk);
    if (t.stage === 0) return -1;
    let r = 0;
    for (let k = 0; k < t.stage; k++) r += SPLIT[k] * rk[k];
    let rem = 0;
    for (let k = t.stage; k < 3; k++) rem += SPLIT[k];
    r += rem * ((t.dir > 0 ? t.exit - t.entry : t.entry - t.exit) / t.risk);
    return r;
  }

  function wilson(k, n) {
    if (!n) return 0;
    const z = 1.96, p = k / n, d = 1 + z * z / n;
    const c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return ((c + m) / d - (c - m) / d) / 2 * 100;
  }

  function summarize(trades, eng, barsCount, bars) {
    const closed = trades.filter(t => t.closed);
    const openCount = trades.length - closed.length;
    const total = closed.length;
    const base = { stratLabel: eng.label, symbol: curSym(), tf: curChartTf(), barsCount, openCount };
    if (!total) return Object.assign(base, { total: 0 });
    let t1 = 0, t2 = 0, t3 = 0, sl = 0, be = 0, win = 0, sumR = 0, gp = 0, gl = 0;
    closed.forEach(t => {
      const r = resultR(t); t.r = r; sumR += r;
      if (r > 0) { win++; gp += r; } else { gl += -r; }
      if (t.stage >= 1) t1++;
      if (t.stage >= 2) t2++;
      if (t.stage >= 3) t3++;
      if (t.stage === 0) sl++;
      else if (r <= 0.0001 && t.stage < 3) be++;
    });
    const pc = x => (x / total * 100).toFixed(1);
    const fmt = ms => { const d = new Date(ms); const z = v => String(v).padStart(2, '0'); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
    const last = closed.slice(-8).reverse().map(t => ({ when: fmt(bars[t.entryIdx].ms), dir: t.dir, entry: t.entry, stage: t.stage, r: t.r }));
    const longs = closed.filter(t => t.dir > 0), shorts = closed.filter(t => t.dir < 0);
    const avg = a => a.length ? (a.reduce((x, t) => x + t.r, 0) / a.length).toFixed(2) : '—';
    return Object.assign(base, {
      last, nLong: longs.length, nShort: shorts.length, avgLong: avg(longs), avgShort: avg(shorts),
      total, t1, t2, t3, sl, be, win,
      rateT1: pc(t1), rateT2: pc(t2), rateT3: pc(t3), rateSL: pc(sl),
      winRate: pc(win), ci: wilson(win, total).toFixed(1),
      avgR: (sumR / total).toFixed(2), totalR: sumR.toFixed(1),
      pf: gl > 0 ? (gp / gl).toFixed(2) : '∞'
    });
  }

  async function runBacktest() {
    const eng = activeEngine();
    if (!eng) return { error: 'تست فقط برای بریک‌اوت MTF و بریک‌اوت ۲ اجرا می‌شود.' };
    const bars = getBars();
    if (bars.length < 80) return { error: 'کندل کافی در چارت لود نشده است (حداقل ۸۰ کندل).' };
    const trades = await walkForward(eng, bars);
    const res = summarize(trades, eng, bars.length, bars);
    lastStats = res;
    return res;
  }

  function badgeColor(s) {
    if (!s || !s.total) return '#8b949e';
    const v = parseFloat(s.avgR);
    return v > 0.15 ? '#3fb950' : (v > 0 ? '#e3b341' : '#ff7b72');
  }

  function attachBadges() {
    // دکمه روی نوار بالای چارت حذف شد.
    const oldTop = $('bt-top-btn');
    if (oldTop) oldTop.remove();

    // برچسب روی هدر جدول‌های بریک‌اوت ۲ و MTF
    const mk = (gearId, id, ttl) => {
      const g = $(gearId);
      if (!g || !g.parentElement || $(id)) return;
      const b = document.createElement('button');
      b.id = id;
      b.style.cssText = 'padding:1px 5px;font-size:10px;font-weight:800;cursor:pointer;border-radius:3px;line-height:1.2;background:#21262d;border:1px solid #30363d;color:#8b949e;margin-left:3px;display:inline-flex;align-items:center;gap:2px';
      b.innerHTML = '📊 …';
      b.title = ttl;
      b.onclick = openModal;
      g.parentElement.insertBefore(b, g);
    };
    mk('b2-gear', 'b2-bt-badge', 'نتیجهٔ بک‌تست خودکار بریک‌اوت ۲');
    mk('sb-gear', 'sb-bt-badge', 'نتیجهٔ بک‌تست خودکار بریک‌اوت MTF');
  }

  function updateBadges(s) {
    const txt = s && s.total ? `📊 ${s.winRate}%` : '📊 —';
    const tip = s && s.barsCount ? `بررسی‌شده: ${s.barsCount} کندل · ${s.total || 0} معامله` : '';
    const col = badgeColor(s);

    ['b2-bt-badge', 'sb-bt-badge'].forEach(id => {
      const b = $(id); if (!b) return;
      b.style.color = col; b.innerHTML = txt; if (tip) b.title = tip;
    });
  }

  async function auto() {
    if (running) return;
    attachBadges();
    const eng = activeEngine();
    if (!eng || typeof D === 'undefined' || !D || !D.c || D.c.length < 80) return;
    const sig = [curSym(), curChartTf(), eng.type, D.c.length, D.c[D.c.length - 1], eng.cfgSig, optMacroFilter, optMomentumFilter].join('|');
    if (sig === lastSig) return;
    lastSig = sig;
    running = true;
    try { updateBadges(await runBacktest()); } catch (e) { console.error('backtest error', e); }
    running = false;
  }

  function ensureModal() {
    if ($('bt-modal')) return;
    const m = document.createElement('div');
    m.id = 'bt-modal';
    m.style.cssText = 'display:none;position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:92%;max-width:480px;max-height:85vh;overflow-y:auto;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px;color:#c9d1d9;z-index:10000;box-shadow:0 10px 30px rgba(0,0,0,.85);direction:rtl';
    document.body.appendChild(m);
    const b = document.createElement('div');
    b.id = 'bt-backdrop';
    b.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:9999';
    b.onclick = closeModal;
    document.body.appendChild(b);
  }

  async function openModal() {
    ensureModal();
    $('bt-modal').style.display = 'block'; $('bt-backdrop').style.display = 'block';
    if (!lastStats) {
      render(null);
      const res = await runBacktest();
      updateBadges(res);
      render(res);
    } else {
      render(lastStats);
    }
  }
  function closeModal() { const m = $('bt-modal'), b = $('bt-backdrop'); if (m) m.style.display = 'none'; if (b) b.style.display = 'none'; }

  const fp = v => (v == null || !Number.isFinite(v)) ? '' : (Math.abs(v) >= 1000 ? v.toFixed(2) : (Math.abs(v) >= 10 ? v.toFixed(3) : v.toFixed(4)));

  function bar(label, pct, count, col) {
    return `<div style="margin-bottom:9px">
      <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px"><span style="color:#c9d1d9">${label}</span><span style="direction:ltr;font-weight:800;color:${col}">${pct}% <span style="color:#6e7681;font-weight:500">(${count})</span></span></div>
      <div style="height:7px;background:#21262d;border-radius:4px;overflow:hidden"><div style="height:100%;width:${Math.min(100, pct)}%;background:${col};border-radius:4px"></div></div>
    </div>`;
  }
  function tile(label, val, col) {
    return `<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:8px 6px;text-align:center"><div style="font-size:9.5px;color:#8b949e;margin-bottom:3px">${label}</div><div style="font-size:14px;font-weight:800;direction:ltr;color:${col || '#f0f6fc'}">${val}</div></div>`;
  }

  function render(s) {
    const m = $('bt-modal'); if (!m) return;
    let body = '';
    if (!s) body = '<div style="padding:24px;text-align:center;color:#8b949e;font-size:12px">⏳ در حال محاسبه…<br><span style="font-size:10px">استراتژی فعال باید بریک‌اوت MTF یا بریک‌اوت ۲ باشد</span></div>';
    else if (s.error) body = `<div style="padding:12px;background:rgba(248,81,73,.15);color:#ff7b72;border-radius:8px;font-size:11px">${s.error}</div>`;
    else if (!s.total) body = `<div style="padding:12px;background:rgba(210,153,34,.15);color:#e3b341;border-radius:8px;font-size:11px">معاملهٔ بسته‌شده‌ای با شرایط انتخابی پیدا نشد.<br>تعداد کندل بررسی‌شده: ${s.barsCount}</div>`;
    else {
      const avg = parseFloat(s.avgR);
      const col = avg > 0.15 ? '#3fb950' : (avg > 0 ? '#e3b341' : '#f85149');
      const verdict = avg > 0.15 ? 'سودده در این نمونه' : (avg > 0 ? 'مرزی (نزدیک سربه‌سر)' : 'زیان‌ده در این نمونه');
      const ring = `conic-gradient(${col} ${s.winRate}%, #21262d 0)`;
      const rows = s.last.map(t => {
        const rc = t.r > 0 ? '#3fb950' : '#f85149';
        return `<div style="display:grid;grid-template-columns:62px 40px 1fr 54px;gap:4px;font-size:10.5px;padding:5px 2px;border-bottom:1px solid #21262d;direction:ltr;align-items:center"><span style="color:#8b949e">${t.when}</span><span style="color:${t.dir > 0 ? '#3fb950' : '#f85149'};font-weight:700">${t.dir > 0 ? 'LONG' : 'SHORT'}</span><span style="color:#c9d1d9">${fp(t.entry)} · ${t.stage ? 'TP' + t.stage : 'SL'}</span><span style="text-align:right;color:${rc};font-weight:800">${t.r > 0 ? '+' : ''}${t.r.toFixed(2)}R</span></div>`;
      }).join('');

      body = `
      

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <span style="font-weight:800;color:#58a6ff;font-size:12px">${s.stratLabel}</span>
        <span style="font-size:10px;color:#e3b341;background:rgba(210,153,34,.15);padding:2px 8px;border-radius:10px;direction:ltr">${s.symbol} · ${s.tf}</span>
      </div>

      <div style="display:flex;align-items:center;gap:14px;background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px">
        <div style="width:92px;height:92px;border-radius:50%;background:${ring};display:flex;align-items:center;justify-content:center;flex:none">
          <div style="width:72px;height:72px;border-radius:50%;background:#161b22;display:flex-direction:column;display:flex;align-items:center;justify-content:center">
            <div style="font-size:19px;font-weight:900;color:${col};direction:ltr">${s.winRate}%</div>
            <div style="font-size:9px;color:#8b949e">وین‌ریت</div>
          </div>
        </div>
        <div style="flex:1;font-size:11px;line-height:1.9">
          <div style="color:${col};font-weight:800;font-size:12px">${verdict}</div>
          <div style="color:#c9d1d9"><b>${s.win}</b> برنده از <b>${s.total}</b> معامله</div>
          <div style="color:#8b949e">دقت آماری ±${s.ci}٪</div>
          <div style="color:#8b949e">کندل بررسی‌شده: <b style="color:#c9d1d9">${s.barsCount}</b></div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px">
        ${tile('میانگین R', s.avgR, col)}${tile('جمع R', s.totalR, parseFloat(s.totalR) >= 0 ? '#3fb950' : '#f85149')}${tile('Profit Factor', s.pf)}${tile('معاملات', s.total)}
      </div>

      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px">
        ${bar('استاپ قبل از TP1', s.rateSL, s.sl, '#f85149')}
        ${bar('رسیدن به TP1', s.rateT1, s.t1, '#2ea043')}
        ${bar('رسیدن به TP2', s.rateT2, s.t2, '#388bfd')}
        ${bar('رسیدن به TP3', s.rateT3, s.t3, '#a371f7')}
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px">
        ${tile('Long · ' + s.nLong + ' معامله · میانگین', s.avgLong + ' R', parseFloat(s.avgLong) > 0 ? '#3fb950' : '#f85149')}
        ${tile('Short · ' + s.nShort + ' معامله · میانگین', s.avgShort + ' R', parseFloat(s.avgShort) > 0 ? '#3fb950' : '#f85149')}
      </div>

      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:8px 10px;margin-bottom:10px">
        <div style="font-size:11px;font-weight:800;color:#c9d1d9;margin-bottom:4px">۸ معاملهٔ آخر (برای مقایسه با چارت)</div>
        ${rows}
      </div>

      <details style="font-size:10px;color:#8b949e;line-height:1.8"><summary style="cursor:pointer;color:#58a6ff">فرض‌های محاسبه</summary>ورود روی بسته‌شدن کندل شکست؛ استاپ پشت لبهٔ مقابل باکس؛ تارگت‌ها ۱×/۲×/۳× ارتفاع باکس از لبهٔ شکست؛ خروج ۵۰٪/۳۰٪/۲۰٪؛ پس از TP1 استاپ روی ورود و پس از TP2 روی TP1؛ اگر در یک کندل هم استاپ و هم تارگت لمس شود، استاپ حساب می‌شود. کارمزد و اسلیپیج لحاظ نشده است.${s.openCount ? ' ' + s.openCount + ' معاملهٔ باز از آمار حذف شد.' : ''}</details>`;
    }

        const filterHtml = `
      <div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:10px;margin-bottom:12px;font-size:11px">
        <div style="font-weight:bold;color:#f0f6fc;margin-bottom:6px">فیلترهای انتخابی ورود معامله:</div>
        <div style="margin-bottom:6px">
          <label style="cursor:pointer;display:flex;align-items:center;gap:6px">
            <input type="checkbox" id="bt-chk-macro" ${optMacroFilter ? 'checked' : ''}>
            <span>تأیید روند ماکرو (هم‌جهت با تایم‌فریم بالاتر)</span>
          </label>
        </div>
        <div>
          <label style="cursor:pointer;display:flex;align-items:center;gap:6px">
            <input type="checkbox" id="bt-chk-mom" ${optMomentumFilter ? 'checked' : ''}>
            <span>مومنتوم کندل شکست (بدنه پرقدرت و کلوز قوی)</span>
          </label>
        </div>
      </div>
    `;
    m.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #30363d;padding-bottom:10px;margin-bottom:12px"><b style="color:#f0f6fc;font-size:13px">📊 بک‌تست خودکار بریک‌اوت</b><button id="bt-close-x" style="background:#21262d;border:1px solid #30363d;border-radius:6px;color:#8b949e;font-size:14px;cursor:pointer;padding:2px 8px">✕</button></div>${filterHtml}${body}`;
    $('bt-close-x').onclick = closeModal;

    // اتصال رویداد تیک‌باکس‌ها برای محاسبه مجدد آنی
    const chkMacro = $('bt-chk-macro');
    if (chkMacro) {
      chkMacro.onchange = async () => {
        optMacroFilter = chkMacro.checked;
        lastSig = '';
        render(null);
        const res = await runBacktest();
        updateBadges(res);
        render(res);
      };
    }

    const chkMom = $('bt-chk-mom');
    if (chkMom) {
      chkMom.onchange = async () => {
        optMomentumFilter = chkMom.checked;
        lastSig = '';
        render(null);
        const res = await runBacktest();
        updateBadges(res);
        render(res);
      };
    }
  }

  function init() { ensureModal(); attachBadges(); setInterval(auto, 1500); }
  if (document.readyState === 'complete' || document.readyState === 'interactive') init();
  else window.addEventListener('DOMContentLoaded', init);

  window.__BREAKOUT_BACKTESTER = { run: runBacktest, open: openModal, close: closeModal, getStats: () => lastStats };
})();
