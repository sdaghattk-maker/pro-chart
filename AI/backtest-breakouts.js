/**
 * backtest-breakouts.js  (v6 — بازپخش خودِ موتور)
 * هیچ منطق ورودی در این فایل بازنویسی نشده است. هر کندل گذشته دقیقاً از مسیر همان موتور چارت عبور می‌کند:
 *   pickBox -> شمارش کانفیدنس MTF -> مومنتوم -> evalEntry
 * (از طریق __SPRINGBOARD._core.replay و __BRK2._core.replay). این فایل فقط:
 *   ۱) کندل‌های تاریخی تایم‌فریم‌های دیگر را برای کانفیدنس می‌گیرد،
 *   ۲) ورودی‌های صادرشدهٔ موتور را می‌شمارد،
 *   ۳) معامله را با همان قانون TP/SL موتور دنبال می‌کند و آمار می‌گیرد.
 */
(function () {
  'use strict';
  if (window.__BREAKOUT_BACKTESTER) return;

  const $ = id => document.getElementById(id);
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const curChartTf = () => (typeof tf !== 'undefined' && tf) ? tf : (($('tf') && $('tf').value) || '1m');
  const TF_MS = { '1m': 6e4, '3m': 18e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '6h': 216e5, '8h': 288e5, '12h': 432e5, '1d': 864e5 };
  const SPLIT = [0.5, 0.3, 0.2];
  const MAX_PAGES = 120;
  const WARMUP = 300;

  let lastStats = null, lastSig = '', running = false, lastRaw = null, incMap = {}, forceL = null, persistSuppress = false;
  const preCache = {};
  const opt = { mid: true, macro: true, mom: null };
  const OPT_KEY = 'pc_bt_opt';
  try { const o = JSON.parse(localStorage.getItem(OPT_KEY) || 'null'); if (o) { if (typeof o.mid === 'boolean') opt.mid = o.mid; if (typeof o.macro === 'boolean') opt.macro = o.macro; if (o.mom == null || typeof o.mom === 'number') opt.mom = o.mom == null ? null : o.mom; } } catch (e) {}
  function saveOpt() { try { localStorage.setItem(OPT_KEY, JSON.stringify({ mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom })); } catch (e) {} }
  const curSig = eng => [curSym(), curChartTf(), eng.type, D.c.length, D.ms[D.ms.length - 1], eng.cfgSig].join('|');
  const seriesCache = {};

  function activeEngine() {
    const s = (typeof strat !== 'undefined') ? strat : '';
    if (s === 'mtf' && window.__SPRINGBOARD && window.__SPRINGBOARD._core && window.__SPRINGBOARD._core.replay) {
      return { type: 'mtf', label: 'بریک‌اوت MTF', core: window.__SPRINGBOARD._core, cfgSig: JSON.stringify(window.__SPRINGBOARD.cfg()) };
    }
    if (s === 'b2' && window.__BRK2 && window.__BRK2._core && window.__BRK2._core.replay) {
      const c = window.__BRK2.cfg();
      return { type: 'b2_' + c.mode, label: 'بریک‌اوت ۲ (' + (c.mode === 'large' ? 'بزرگ' : 'متوسط') + ')', core: window.__BRK2._core, cfgSig: JSON.stringify(c) };
    }
    return null;
  }

  function baseSrc() {
    if (typeof D === 'undefined' || !D || !D.c || !D.c.length) return null;
    return { ms: D.ms.slice(), o: D.o.slice(), h: D.h.slice(), l: D.l.slice(), c: D.c.slice(), v: D.v ? D.v.slice() : D.c.map(() => 0) };
  }

  function baseStepMs(src) {
    const m = TF_MS[curChartTf()];
    if (m) return m;
    const n = src.ms.length, a = [];
    for (let i = Math.max(1, n - 7); i < n; i++) a.push(src.ms[i] - src.ms[i - 1]);
    a.sort((x, y) => x - y);
    return a[a.length >> 1] || 6e4;
  }

  async function httpKlines(path) {
    if (typeof jget === 'function') return await jget(path);
    const r = await fetch('https://api.binance.com' + path);
    return r.ok ? await r.json() : null;
  }

  async function getSeries(symbol, tfk, fromMs, toMs, ctx) {
    const key = symbol + '|' + tfk, tms = TF_MS[tfk];
    let c = seriesCache[key];
    const push = (arr, cut) => { for (const k of ['ms', 'o', 'h', 'l', 'c']) c[k].length = cut; for (const r of arr) { c.ms.push(r[0]); c.o.push(+r[1]); c.h.push(+r[2]); c.l.push(+r[3]); c.c.push(+r[4]); } };
    // همان الگوی دریافت چارت: صفحه‌های ۱۰۰۰تایی، پشت سر هم، فقط با limit و endTime (بدون startTime و بدون درخواست موازی)
    if (c && c.ms.length && c.reqFrom <= fromMs && c.ms[0] <= fromMs + tms) {
      const need = Math.ceil((toMs - c.ms[Math.max(0, c.ms.length - 2)]) / tms) + 2;
      if (need <= 1000) {
        const d = await httpKlines(`/api/v3/klines?symbol=${symbol}&interval=${tfk}&limit=${need}&endTime=${toMs}`);
        if (ctx) ctx.tick(1);
        if (d && d.length) { let cut = c.ms.length; while (cut > 0 && c.ms[cut - 1] >= d[0][0]) cut--; push(d, cut); }
        return c;
      }
    }
    c = seriesCache[key] = { reqFrom: fromMs, ms: [], o: [], h: [], l: [], c: [] };
    let end = toMs, pages = 0; const chunks = [];
    while (pages++ < MAX_PAGES) {
      if (ctx && performance.now() > ctx.deadline) { ctx.cut = true; break; }
      const d = await httpKlines(`/api/v3/klines?symbol=${symbol}&interval=${tfk}&limit=1000&endTime=${end}`);
      if (ctx) ctx.tick(1);
      if (!d || !d.length) break;
      chunks.unshift(d);
      if (d[0][0] <= fromMs || d.length < 1000) break;
      end = d[0][0] - 1;
    }
    push([].concat(...chunks).filter(r => r[0] >= fromMs - tms), 0);
    return c;
  }

  function ub(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= x) lo = m + 1; else hi = m; } return lo; }
  function lb(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; }

  function makeMtfAt(src, step, series, MTF_BARS) {
    return function (tfk, i) {
      const s = series[tfk]; if (!s || !s.ms.length) return null;
      const tms = TF_MS[tfk], cutoff = src.ms[i] + step;
      const idx = ub(s.ms, cutoff - 1) - 1;
      if (idx < 0) return null;
      const st = Math.max(0, idx - (MTF_BARS - 1)), out = [];
      for (let j = st; j <= idx; j++) out.push({ time: Math.floor(s.ms[j] / 1000), o: s.o[j], h: s.h[j], l: s.l[j], c: s.c[j] });
      const last = out[out.length - 1];
      if (s.ms[idx] + tms > cutoff) {
        const jb = lb(src.ms, s.ms[idx]);
        if (jb <= i) {
          let hh = -Infinity, ll = Infinity;
          for (let k = jb; k <= i; k++) { if (src.h[k] > hh) hh = src.h[k]; if (src.l[k] < ll) ll = src.l[k]; }
          last.h = hh; last.l = ll; last.c = src.c[i];
        }
      }
      return out;
    };
  }

  function lockTpOf(eng) {
    if (forceL) return forceL;
    try { const api = eng.type === 'mtf' ? window.__SPRINGBOARD : window.__BRK2; const v = api && api.cfg ? +api.cfg().lockTp : 3; return [1, 2, 3].includes(v) ? v : 3; } catch (e) { return 3; }
  }

  function boxKey(b) { return b ? (b.startTime + '_' + b.endTime + '_' + b.boxTop + '_' + b.boxBottom) : ''; }

  function advance(tr, bar) {
    const L = tr.dir > 0, hit = p => L ? bar.h >= p : bar.l <= p;
    let moved = false;
    if (tr.stage < 1 && hit(tr.tp[0])) { tr.stage = 1; tr.sl = tr.entry; moved = true; }
    if (tr.stage === 1 && hit(tr.tp[1])) { tr.stage = 2; tr.sl = tr.tp[0]; moved = true; }
    if (tr.stage === 2 && hit(tr.tp[2])) { tr.stage = 3; tr.closed = true; tr.exit = tr.tp[2]; tr.by = 'tp3'; return; }
    if (L ? bar.l <= tr.sl : bar.h >= tr.sl) { tr.closed = true; tr.exit = tr.sl; tr.by = 'stop'; tr.amb = moved; }
  }

  function resultR(t) {
    let r = 0;
    for (let k = 0; k < t.stage; k++) r += SPLIT[k] * Math.abs(t.tp[k] - t.entry) / t.risk;
    let rem = 0; for (let k = t.stage; k < 3; k++) rem += SPLIT[k];
    return r + rem * ((t.dir > 0 ? t.exit - t.entry : t.entry - t.exit) / t.risk);
  }

  function wilson(k, n) {
    if (!n) return 0;
    const z = 1.96, p = k / n, d = 1 + z * z / n;
    const c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return ((c + m) / d - (c - m) / d) / 2 * 100;
  }

  function simulate(src, steps, fromIdx, TIMEOUT_BARS, flt) {
    const trades = []; let tr = null, noRisk = 0, stale = 0, dup = 0, filtered = 0;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (tr && i > tr.entryIdx) {
        advance(tr, { h: src.h[i], l: src.l[i] });
        if (!tr.closed && i - tr.entryIdx >= TIMEOUT_BARS) { tr.closed = true; tr.exit = src.c[i]; tr.by = 'timeout'; }
        if (tr.closed) { tr.exitIdx = i; trades.push(tr); tr = null; }
      }
      if (s.isNew && s.entry && s.box) {
        if (tr) { dup++; continue; }
        if (i < fromIdx) continue;
        if (flt) {
          const e = s.entry, long = e.dir > 0;
          const momOk = flt.mom == null || e.mom == null || (long ? e.mom >= flt.mom : e.mom <= 100 - flt.mom);
          if ((flt.mid && !e.mid) || (flt.macro && !e.macro) || !momOk) { filtered++; continue; }
        }
        const dir = s.entry.dir, box = s.box, price = s.entry.price;
        const sl = dir > 0 ? box.boxBottom : box.boxTop, risk = Math.abs(price - sl);
        if (!(risk > 0)) { noRisk++; continue; }
        const tp = dir > 0 ? [box.targetUp1, box.targetUp2, box.targetUp3] : [box.targetDn1, box.targetDn2, box.targetDn3];
        if (s.lock === false) stale++;
        tr = { dir, entryIdx: i, entry: price, sl, sl0: sl, risk, tp, stage: 0, closed: false, boxKey: boxKey(box), H: Math.abs(box.boxTop - box.boxBottom) };
      }
    }
    if (tr) trades.push(tr);
    return { trades, noRisk, stale, dup, filtered };
  }

  function summarize(sim, eng, info) {
    const closed = sim.trades.filter(t => t.closed), total = closed.length;
    const base = Object.assign({ stratLabel: eng.label, symbol: curSym(), tf: curChartTf(), openCount: sim.trades.length - total }, info, { stale: sim.stale, dup: sim.dup, noRisk: sim.noRisk, filtered: sim.filtered });
    if (!total) return Object.assign(base, { total: 0 });
    let t1 = 0, t2 = 0, t3 = 0, sl = 0, win = 0, sumR = 0, gp = 0, gl = 0, amb = 0, byTimeout = 0;
    closed.forEach(t => {
      const r = resultR(t); t.r = r; sumR += r;
      if (r > 0) { win++; gp += r; } else gl += -r;
      if (t.stage >= 1) t1++; if (t.stage >= 2) t2++; if (t.stage >= 3) t3++;
      if (t.stage === 0) sl++;
      if (t.amb) amb++; if (t.by === 'timeout') byTimeout++;
    });
    const pc = x => (x / total * 100).toFixed(1);
    const fmt = ms => { const d = new Date(ms), z = v => String(v).padStart(2, '0'); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
    const longs = closed.filter(t => t.dir > 0), shorts = closed.filter(t => t.dir < 0);
    const avg = a => a.length ? (a.reduce((x, t) => x + t.r, 0) / a.length).toFixed(2) : '—';
    const last = closed.slice(-8).reverse().map(t => ({ when: fmt(info.ms[t.entryIdx]), dir: t.dir, entry: t.entry, stage: t.stage, r: t.r, by: t.by }));
    return Object.assign(base, {
      last, nLong: longs.length, nShort: shorts.length, avgLong: avg(longs), avgShort: avg(shorts),
      total, t1, t2, t3, sl, win, amb, byTimeout,
      rateT1: pc(t1), rateT2: pc(t2), rateT3: pc(t3), rateSL: pc(sl),
      winRate: pc(win), ci: wilson(win, total).toFixed(1),
      avgR: (sumR / total).toFixed(2), totalR: sumR.toFixed(1), pf: gl > 0 ? (gp / gl).toFixed(2) : '∞'
    });
  }

  async function runBacktest(onProgress) {
    const eng = activeEngine();
    if (!eng) return { error: 'تست فقط برای بریک‌اوت MTF و بریک‌اوت ۲ اجرا می‌شود.' };
    const runKey = ctxKey(eng), runSig = (typeof D !== 'undefined' && D && D.c) ? curSig(eng) : '';
    const runSym = curSym(), runTf = curChartTf();
    const alive = () => { const e = activeEngine(); return !!e && ctxKey(e) === runKey; };
    const src = baseSrc();
    if (src && src.c.length && src.ms[src.ms.length - 1] + baseStepMs(src) > Date.now()) { for (const k of Object.keys(src)) src[k].pop(); }
    if (!src || src.c.length < 80) return { error: 'کندل کافی در چارت لود نشده است (حداقل ۸۰ کندل).' };
    const MTF_BARS = eng.core.limits.mtfBars;
    const loaded = src.c.length; let pre = 0;
    if (onProgress) onProgress('دریافت کندل‌های گرم‌کردن…');
    try {
      const pk = runSym + '|' + runTf + '|' + src.ms[0];
      let dd = preCache[pk];
      if (!dd) { dd = await httpKlines(`/api/v3/klines?symbol=${runSym}&interval=${runTf}&endTime=${src.ms[0] - 1}&limit=${WARMUP}`); if (dd && dd.length) preCache[pk] = dd; }
      if (dd && dd.length) {
        const keep = dd.filter(r => r[0] < src.ms[0]);
        if (keep.length) {
          pre = keep.length;
          src.ms = keep.map(r => r[0]).concat(src.ms); src.o = keep.map(r => +r[1]).concat(src.o); src.h = keep.map(r => +r[2]).concat(src.h);
          src.l = keep.map(r => +r[3]).concat(src.l); src.c = keep.map(r => +r[4]).concat(src.c); src.v = keep.map(r => +r[5]).concat(src.v);
        }
      }
    } catch (e) { pre = 0; }
    if (!alive()) return { aborted: true };
    const n = src.c.length, step = baseStepMs(src), af = runTf, symbol = runSym;
    const specs = eng.core.MTF_SPECS.map(x => x.tf).filter(x => x !== af);
    const series = {}; let fromIdx = 0, capped = false;
    const budget = window.__BT_FETCH_BUDGET_MS || 90000, tStart = performance.now();
    let totalReq = 0; for (const t of specs) if (TF_MS[t]) totalReq += Math.min(MAX_PAGES, Math.ceil((src.ms[n - 1] + step - (src.ms[0] - (MTF_BARS + 5) * TF_MS[t])) / (1000 * TF_MS[t])));
    const ctx = { deadline: tStart + budget, cut: false, doneReq: 0, tick(k) { this.doneReq += k; if (onProgress) onProgress(`دریافت داده تایم‌فریم‌ها: ${Math.min(this.doneReq, totalReq)} از ${totalReq} درخواست · ${Math.round((performance.now() - tStart) / 1000)} ثانیه`); } };
    const failed = [];
    for (let q = 0; q < specs.length; q++) {
      const t = specs[q]; if (!TF_MS[t]) continue;
      const s = await getSeries(symbol, t, src.ms[0] - (MTF_BARS + 5) * TF_MS[t], src.ms[n - 1] + step, ctx);
      series[t] = s;
      if (!alive()) return { aborted: true };
      if (!s.ms.length) { fromIdx = n; capped = true; failed.push(t); }
      else if (s.ms[0] > src.ms[0] - (MTF_BARS + 5) * TF_MS[t] + TF_MS[t]) {
        capped = true;
        fromIdx = Math.max(fromIdx, Math.min(n, lb(src.ms, s.ms[0] + MTF_BARS * TF_MS[t] - step)));
      }
    }
    const warm = pre >= 250 ? pre : (loaded >= 700 ? WARMUP : Math.floor(loaded * 0.4));
    fromIdx = Math.max(fromIdx, warm);
    if (onProgress) onProgress('بازپخش موتور روی کندل‌ها…');
    const tFetch = Math.round((performance.now() - tStart) / 100) / 10, t0 = performance.now();
    const mtfAt = makeMtfAt(src, step, series, MTF_BARS); let steps = [], rs = null, pos = 0, reused = 0;
    const ckey = [symbol, af, eng.type, eng.cfgSig, lockTpOf(eng), src.ms[0]].join('|'); const inc = incMap[ckey];
    if (!window.__BT_NOCACHE && inc && inc.ckey === ckey && inc.nSteps <= n && inc.src.ms[inc.nSteps - 1] === src.ms[inc.nSteps - 1] && inc.src.c[inc.nSteps - 1] === src.c[inc.nSteps - 1]) {
      steps = inc.steps.slice(); rs = inc.rs; pos = inc.nSteps; reused = pos;
    }
    while (pos < n) {
      if (!alive()) return { aborted: true };
      const tc = performance.now(); let to = pos;
      while (to < n && (to === pos || performance.now() - tc < 30)) { window.__BT_LOCK = forceL; let r; try { r = eng.core.replayChunk(src, mtfAt, to, to + 10, rs); } finally { window.__BT_LOCK = null; } rs = r.rs; for (const x of r.out) steps.push(x); to += 10; }
      pos = Math.min(to, n);
      if (onProgress) onProgress(`بازپخش موتور: ${Math.round(pos / n * 100)}٪`);
      await new Promise(r => setTimeout(r, 0));
    }
    incMap[ckey] = { ckey, src, steps, rs, nSteps: n }; { const ks = Object.keys(incMap); if (ks.length > 6) delete incMap[ks[0]]; }
    const info = { sym: runSym, tfk: runTf, engType: eng.type, lockTp: lockTpOf(eng), reused, newSteps: n - reused, timeoutBars: eng.core.limits.timeout, barsCount: loaded, pre, failed, cut: ctx.cut, evalFrom: fromIdx, evalBars: n - fromIdx, warm, t1ms: src.ms[Math.min(fromIdx, n - 1)], t2ms: src.ms[n - 1], entries: steps.filter(s => s.isNew).length, capped, ms: src.ms, ms_run: Math.round(performance.now() - t0), tFetch, tReplay: Math.round((performance.now() - t0) / 100) / 10 };
    lastRaw = { src, steps, fromIdx, eng, info };
    saveCtx(runKey, eng, lastRaw, runSig);
    lastSig = runSig;
    return recompute();
  }

  function momBase() {
    const eng = activeEngine(); if (!eng) return 75;
    const api = eng.type === 'mtf' ? window.__SPRINGBOARD : window.__BRK2;
    const c = api && api.cfg ? api.cfg() : null;
    return (c && c.momThresh) || 75;
  }
  function quickStats(sim) {
    const closed = sim.trades.filter(t => t.closed), n = closed.length;
    if (!n) return { n: 0 };
    let w = 0, sum = 0, gp = 0, gl = 0, ext = 0;
    closed.forEach(t => { const r = resultR(t); sum += r; ext += t.H > 0 ? Math.max(0, t.risk / t.H - 1) : 0; if (r > 0) { w++; gp += r; } else gl += -r; });
    return { n, wr: (w / n * 100).toFixed(1), avgR: (sum / n).toFixed(2), pf: gl > 0 ? (gp / gl).toFixed(2) : '∞', ci: Math.round(wilson(w, n) / 2), ext: (ext / n * 100).toFixed(0) };
  }

  // ذخیرهٔ آمار برای نمایش روی چارت: دقیقاً همان نتیجه‌ای که پنجره نشان می‌دهد (با همان فیلترها)
  const BRK_LS_KEY = 'pc_brk_stats';
  let lastPersistSig = '', lastPersistWhy = '';

  // ===== دفتر معاملات تجمعی (Ledger): آمار با ادغام معاملات بسته‌شده ساخته می‌شود و با کاهش/افزایش کندل یا رفرش پاک نمی‌شود =====
  const LED_VER = 1;
  function ledSig(cfgSig, flt) {
    let c = {}; try { c = JSON.parse(cfgSig || '{}') || {}; } catch (e) { c = { raw: cfgSig }; }
    delete c.lockTp;
    Object.keys(c).forEach(k => { if (/^(show|pin|audio|gold|label|collapsed|maxShow|scaleUi|dock|tl)/i.test(k)) delete c[k]; });
    const o = {}; Object.keys(c).sort().forEach(k => { o[k] = c[k]; });
    return JSON.stringify([LED_VER, o, !!flt.mid, !!flt.macro, flt.mom == null ? null : flt.mom]);
  }
  // trades: [[entryMs, dir, stage, r, by], ...]  (فقط معاملات بسته‌شده)
  function ledMerge(old, win, sig, resetFirst) {
    const now = Date.now();
    if (!win || !win.trades) return old || null;
    const w = { from: win.from, to: win.to, trades: win.trades.slice().sort((a, b) => a[0] - b[0]) };
    if (!old || resetFirst || old.sig !== sig || !old.trades || !old.trades.length) {
      return { sig, from: w.from, to: w.to, trades: w.trades, runs: 1, at: now, resets: (old && old.sig !== sig && !resetFirst) ? ((old.resets || 0) + 1) : 0 };
    }
    // فاصلهٔ پوشش‌داده‌نشده بین دو بازه ← ادغام جعلی ممنوع؛ بازهٔ جدید جایگزین می‌شود
    const gap = w.from > old.to + (win.step || 0) * 2 || w.to < old.from - (win.step || 0) * 2;
    if (gap) return { sig, from: w.from, to: w.to, trades: w.trades, runs: 1, at: now, resets: (old.resets || 0) + 1 };
    const seen = new Set(old.trades.map(t => t[0] + '|' + t[1]));
    const merged = old.trades.slice();
    let added = 0;
    w.trades.forEach(t => { const k = t[0] + '|' + t[1]; if (!seen.has(k)) { seen.add(k); merged.push(t); added++; } });
    merged.sort((a, b) => a[0] - b[0]);
    if (!added && Math.min(old.from, w.from) === old.from && Math.max(old.to, w.to) === old.to) return old;
    return { sig, from: Math.min(old.from, w.from), to: Math.max(old.to, w.to), trades: merged, runs: (old.runs || 1) + 1, at: now, added, resets: old.resets || 0 };
  }
  function ledStats(led, wilsonFn) {
    const T = led.trades, total = T.length;
    if (!total) return { n: 0 };
    let t1 = 0, t2 = 0, t3 = 0, sl = 0, win = 0, nl = 0;
    T.forEach(t => { if (t[1] > 0) nl++; if (t[2] >= 1) t1++; if (t[2] >= 2) t2++; if (t[2] >= 3) t3++; if (t[2] === 0) sl++; if (t[3] > 0) win++; });
    const p = x => +(x / total * 100).toFixed(1);
    return { n: total, up: p(nl), t1: p(t1), t2: p(t2), t3: p(t3), sl: p(sl), win: p(win), ci: wilsonFn ? +wilsonFn(t1, total).toFixed(1) : 0, from: led.from, to: led.to, bars: led.bars || 0 };
  }
  const ledResetSet = new Set(), ledAdded = {};
  let lastRenderArgs = null, detTp = 0, lastSkipWhy = '';

  const TPSEL_KEY = 'pc_bt_tpsel';
  function getSel() {
    try { const a = JSON.parse(localStorage.getItem(TPSEL_KEY) || 'null'); if (Array.isArray(a)) { const b = [1, 2, 3].filter(x => a.includes(x)); if (b.length) return b; } } catch (e) {}
    return [1, 2, 3];
  }
  function setSel(a) { try { localStorage.setItem(TPSEL_KEY, JSON.stringify(a)); } catch (e) {} }
  function persistOther(raw) {
    const { src, steps, fromIdx, eng, info } = raw;
    const flt = { mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom };
    const sim = simulate(src, steps, fromIdx, eng.core.limits.timeout, flt);
    const res = summarize(sim, eng, info); res.sim = sim;
    persistStats(res, raw);
  }
  // اجرای همه‌یا‌هیچ برای TPهای انتخاب‌شده؛ تا همهٔ اجراها کامل نشوند چیزی ذخیره نمی‌شود
  async function runSelected(onProgress) {
    const eng0 = activeEngine(); if (!eng0) return runBacktest(onProgress);
    const sel = getSel(), act = lockTpOf(eng0);
    const selOk = sel; lastSkipWhy = '';
    sel.forEach(l => ledResetSet.add(l));
    const order = selOk.includes(act) ? [act].concat(selOk.filter(x => x !== act)) : selOk.slice();
    const runs = []; let first = null;
    persistSuppress = true;
    try {
      for (const l of order) {
        forceL = l;
        const r = await runBacktest(t => onProgress && onProgress((order.length > 1 ? 'TP' + l + ' (' + (runs.length + 1) + '/' + order.length + '): ' : '') + t));
        forceL = null;
        if (!r || r.aborted || r.error) { ledResetSet.clear(); return r; }
        const raw = lastRaw, inf = raw.info;
        if ((inf.failed && inf.failed.length) || inf.cut) { ledResetSet.clear(); persistSuppress = false; lastPersistWhy = 'دریافت داده برای TP' + l + ' کامل نبود؛ هیچ‌یک از آمارها تغییر نکرد.'; return r; }
        runs.push({ l, raw }); if (!first) first = r;
      }
    } finally { forceL = null; persistSuppress = false; }
    const eng = activeEngine();
    lastRaw = runs[0].raw;
    if (eng) saveCtx(ctxKey(eng), eng, lastRaw, lastSig);
    for (let i = 0; i < runs.length; i++) { try { persistOther(runs[i].raw); } catch (e) {} }
    return recompute();
  }
  function tpTable(x) {
    const S = window.__BRK_STATS, z = v => String(v).padStart(2, '0');
    const f = ms => { const d = new Date(ms); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
    const base = x.sym + '|' + x.tfk + '|' + x.engType + '|L';
    const rows = [1, 2, 3].map(l => { const st = S && S.get ? S.get(base + l) : null; return { l, st: (st && st.led && st.n > 0) ? st : null }; });
    if (!rows.some(r => r.st)) return '<div style="padding:12px;text-align:center;color:#8b949e;font-size:12px;line-height:1.8;background:#161b22;border:1px solid #21262d;border-radius:8px;margin-bottom:8px">هنوز بک‌تستی برای ' + x.sym + ' · ' + x.tfk + ' ذخیره نشده است.<br>برای شروع «🗑 از صفر» را بزنید (محاسبه خودکار انجام نمی‌شود).</div>';
    const mx = Math.max.apply(null, rows.filter(r => r.st).map(r => r.st.led.to));
    const mbar = (p, c, old) => `<div style="position:relative;background:#21262d;border-radius:3px;height:15px"><div style="height:100%;width:${Math.min(100, p)}%;background:${c};border-radius:3px;opacity:${old ? .4 : 1}"></div><span style="position:absolute;inset:0;font-size:9.5px;line-height:15px;color:#fff;font-weight:700;direction:ltr;text-align:center">${Math.round(p)}</span></div>`;
    const olds = [];
    const tr = rows.map(r => {
      if (!r.st) return `<tr><td style="text-align:left;padding:5px 2px;color:#6e7681;white-space:nowrap">⚪ TP${r.l}</td><td colspan="5" style="color:#6e7681;font-size:10px">ذخیره نشده</td></tr>`;
      const st = r.st, old = st.led.to < mx, cur = r.l === x.lockTp;
      if (old) olds.push('TP' + r.l + ' تا ' + f(st.led.to));
      const T = st.led.trades, avg = T.reduce((a, t) => a + (+t[3] || 0), 0) / (T.length || 1);
      const lamp = avg > 0.15 ? '🟢' : (avg > 0 ? '🟡' : '🔴');
      const bg = cur ? 'background:#12233d;' : '', bl = cur ? 'border-left:3px solid #1f6feb;' : '';
      return `<tr style="${bg}${old ? 'color:#6e7681' : ''}" title="${f(st.led.from)} → ${f(st.led.to)} · میانگین R ${avg.toFixed(2)}"><td style="text-align:left;padding:5px 2px;white-space:nowrap;${bl}">${lamp}<b>TP${r.l}</b>${cur ? '◀' : ''}${old ? '⏱' : ''}<span style="color:#8b949e;font-size:9px"> ${st.n}</span></td><td><b>${Math.round(st.win)}</b></td><td>${mbar(st.t1, '#3fb950', old)}</td><td>${mbar(st.t2, '#e3b341', old)}</td><td>${mbar(st.t3, '#58a6ff', old)}</td><td>${mbar(st.sl, '#f85149', old)}</td></tr>`;
    }).join('');
    const cov = rows.filter(r => r.st)[0].st.led;
    return '<table style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0 2px;direction:ltr;font-size:11px;text-align:center"><colgroup><col style="width:25%"><col style="width:11%"><col style="width:16%"><col style="width:16%"><col style="width:16%"><col style="width:16%"></colgroup><tr style="color:#8b949e;font-size:10px"><th style="text-align:left">TP · n</th><th>Win%</th><th style="color:#3fb950">T1%</th><th style="color:#e3b341">T2%</th><th style="color:#58a6ff">T3%</th><th style="color:#f85149">SL%</th></tr>' + tr + '</table>' +
      '<div style="margin:4px 0 8px;font-size:9.5px;color:#8b949e;line-height:1.7">🟢 سودده · 🟡 مرزی · 🔴 زیان‌ده · ◀ TP چارت · <span style="direction:ltr;display:inline-block">' + f(cov.from) + ' → ' + f(mx) + '</span>' + (olds.length ? '<br><span style="color:#e3b341">⏱ قدیمی‌تر: ' + olds.join(' · ') + '</span>' : '') + '</div>';
  }
  function statusLine(x, s, stale) {
    const S = window.__BRK_STATS, minN = (S && S.minN) ? S.minN() : 30;
    const st = S && S.get ? S.get(x.sym + '|' + x.tfk + '|' + x.engType + '|L' + x.lockTp) : null;
    let t;
    if (st && st.n) t = 'ℹ️ چارت از <b>TP' + x.lockTp + '</b> می‌خواند · ' + st.n + ' معامله · ' + (st.n >= minN ? '<span style="color:#3fb950">درصدها روی چارت نمایش داده می‌شوند</span>' : '<span style="color:#f85149">کمتر از حداقل ' + minN + ' → روی چارت فاصلهٔ قیمت دیده می‌شود</span>');
    else t = '<span style="color:#e3b341">' + (lastPersistWhy || 'برای TP' + x.lockTp + ' آماری ذخیره نشده است.') + '</span>';
    if (lastSkipWhy) t += '<br><span style="color:#e3b341">⚠️ ' + lastSkipWhy + '</span>';
    if (stale) t += '<br><span style="color:#e3b341">⚠️ کندل جدید آمده؛ برای محاسبهٔ دوباره «🗑 از صفر» را بزنید.</span>';
    return '<div style="background:#161b22;border:1px solid #30363d;border-radius:8px;padding:6px 9px;font-size:10.5px;line-height:1.7;margin-bottom:8px">' + t + '</div>';
  }
  function ledLabel(s) {
    try {
      const S = window.__BRK_STATS; if (!S || !s || !s.sym) return '';
      const z = v => String(v).padStart(2, '0'), f = ms => { const d = new Date(ms); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
      const base = s.sym + '|' + s.tfk + '|' + s.engType + '|L';
      const sts = [1, 2, 3].map(l => ({ l, st: S.get(base + l) })).filter(x => x.st && x.st.led);
      if (!sts.length) return '';
      const mx = Math.max.apply(null, sts.map(x => x.st.led.to));
      return '<br>🏷 آمار تجمعی: ' + sts.map(x => `<span style="color:${x.st.led.to < mx ? '#6e7681' : '#3fb950'}">TP${x.l}: تا ${f(x.st.led.to)} · ${x.st.led.trades.length} معامله${x.st.led.to < mx ? ' (قدیمی‌تر)' : ''}</span>`).join(' | ');
    } catch (e) { return ''; }
  }
  function fltKeyOf(flt) { return (flt.mid ? 'M' : 'm') + (flt.macro ? 'H' : 'h') + '|' + (flt.mom == null ? '-' : flt.mom); }
  let lastSwitchWhy = '';
  function ledsOf(st) { return st ? (st.leds || ((st.led && st.flt) ? { [fltKeyOf(st.flt)]: st.led } : {})) : {}; }
  // بعد از رفرش (بدون اجرای تازه): با عوض شدن فیلتر، دفتر ذخیره‌شدهٔ همان ترکیب فیلتر روی چارت می‌آید
  function switchStored() {
    const eng = activeEngine(), S = window.__BRK_STATS; if (!eng || !S || !S.get) return;
    const fk = fltKeyOf({ mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom });
    const flt = { mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom }, missing = [];
    [1, 2, 3].forEach(l => {
      const key = curSym() + '|' + curChartTf() + '|' + eng.type + '|L' + l, st = S.get(key); if (!st) return;
      const leds = ledsOf(st), led = leds[fk];
      if (led && led.trades && led.trades.length) S.set(key, Object.assign(ledStats(led, wilson), { led, leds, flt }, st.prevEng ? { prevEng: st.prevEng } : {}));
      else missing.push(l);
    });
    lastSwitchWhy = missing.length ? ('برای این ترکیب فیلتر، دفتر ذخیره‌شده‌ای برای ' + missing.map(l => 'TP' + l).join('، ') + ' نیست؛ برای ساخت آن «🗑 از صفر» را بزنید. روی چارت هنوز آمار ترکیب قبلی دیده می‌شود.') : '';
  }
  function combosTable(xx) {
    try {
      const S = window.__BRK_STATS, st = S && S.get ? S.get(xx.sym + '|' + xx.tfk + '|' + xx.engType + '|L' + xx.lockTp) : null, leds = ledsOf(st), ks = Object.keys(leds);
      if (!ks.length) return '';
      const cur = fltKeyOf({ mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom });
      const lab = k => { const m = /^(.)(.)\|(.*)$/.exec(k); return m ? ('میانی ' + (m[1] === 'M' ? '✓' : '✗') + ' · بالا ' + (m[2] === 'H' ? '✓' : '✗') + ' · مومنتوم ' + (m[3] === '-' ? 'پایه' : m[3] + '%')) : k; };
      return '<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:10px;text-align:center;direction:rtl"><thead><tr style="color:#8b949e"><th style="text-align:right;padding:2px">دفترهای ذخیره‌شدهٔ TP' + xx.lockTp + '</th><th>معامله</th><th>TP1</th><th>Win</th></tr></thead><tbody>' + ks.map(k => { const s0 = ledStats(leds[k], wilson); return '<tr style="' + (k === cur ? 'background:#1c2230;' : '') + 'border-top:1px solid #21262d"><td style="text-align:right;padding:3px 2px;color:' + (k === cur ? '#58a6ff' : '#c9d1d9') + '">' + lab(k) + (k === cur ? ' ●' : '') + '</td><td>' + s0.n + '</td><td style="direction:ltr">' + s0.t1 + '%</td><td style="direction:ltr">' + s0.win + '%</td></tr>'; }).join('') + '</tbody></table>';
    } catch (e) { return ''; }
  }
  function engSigOf(cfgSig) { return ledSig(cfgSig, { mid: 0, macro: 0, mom: null }); }
  // mode: 'run' = اجرای صریح «از صفر»؛ 'switch' = فقط عوض شدن فیلتر (دفتر هر ترکیب فیلتر جداست و هیچ دفتری پاک نمی‌شود)
  function persistStats(res, raw, mode) {
    const info = raw && raw.info;
    if (persistSuppress || !res || !info || !info.sym) return;
    const L = info.lockTp || 3;
    const key = info.sym + '|' + info.tfk + '|' + info.engType + '|L' + L;
    const S0 = window.__BRK_STATS;
    const prevSt = S0 && S0.get ? S0.get(key) : null;
    const flt = { mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom };
    const fk = fltKeyOf(flt), esig = engSigOf(raw.eng && raw.eng.cfgSig), sig = esig + '#' + fk;
    const put = st => {
      const s2 = JSON.stringify([key, st]);
      if (s2 === lastPersistSig) return;
      lastPersistSig = s2;
      const S = window.__BRK_STATS;
      if (S && S.set) S.set(key, st);
      else { try { const o = JSON.parse(localStorage.getItem(BRK_LS_KEY) || '{}'); o[key] = Object.assign({ ts: Date.now() }, st); localStorage.setItem(BRK_LS_KEY, JSON.stringify(o)); } catch (e) {} }
    };
    // دفترهای هر ترکیب فیلتر؛ دفترهای با تنظیمات موتور دیگر به پشتیبان می‌روند (پاک نمی‌شوند)
    let leds = {}, prevEng = prevSt && prevSt.prevEng ? prevSt.prevEng : null;
    if (prevSt && prevSt.leds) Object.keys(prevSt.leds).forEach(k => { leds[k] = prevSt.leds[k]; });
    if (prevSt && prevSt.led && prevSt.led.sig && !Object.keys(leds).length) { const m = /#(.*)$/.exec(prevSt.led.sig); if (m) leds[m[1]] = prevSt.led; }
    const foreign = Object.keys(leds).filter(k => leds[k].esig && leds[k].esig !== esig);
    if (foreign.length) { prevEng = { at: Date.now(), leds: {} }; foreign.forEach(k => { prevEng.leds[k] = leds[k]; delete leds[k]; }); }
    const oldLed = leds[fk] && (leds[fk].esig === esig || !leds[fk].esig) ? leds[fk] : null;
    const finish = (led, extra) => {
      led.esig = esig; led.sig = sig; leds[fk] = led;
      const out = Object.assign(ledStats(led, wilson), { led, leds, flt }, extra || {});
      if (prevEng) out.prevEng = prevEng;
      put(out);
    };
    ledAdded[L] = 0;
    const reset = mode !== 'switch' && ledResetSet.has(L); if (mode !== 'switch') ledResetSet.delete(L);
    if (mode === 'switch' && oldLed) { lastPersistWhy = ''; finish(oldLed); return; }
    const incomplete = (info.failed && info.failed.length) || info.cut;
    if (incomplete) {
      lastPersistWhy = 'دریافت داده کامل نبود؛ آمار ذخیرهٔ قبلی دست‌نخورده ماند.';
      if (!prevSt) put({ n: 0 });
      return;
    }
    const closed = (res.sim && res.sim.trades ? res.sim.trades : []).filter(t => t.closed);
    const trades = closed.map(t => [info.ms[t.entryIdx], t.dir, t.stage, +(+t.r).toFixed(3), t.by || '', +(+t.entry).toPrecision(8)]);
    const step = info.ms.length > 1 ? info.ms[info.ms.length - 1] - info.ms[info.ms.length - 2] : 0;
    if (!trades.length) {
      if (oldLed && !reset) {
        const m0 = ledMerge(oldLed, { from: res.t1ms, to: res.t2ms, trades: [], step }, sig, false);
        lastPersistWhy = 'در این پنجره معاملهٔ جدیدی بسته نشد؛ آمار قبلی حفظ و بازهٔ پوشش جلو برده شد.';
        if (m0 && m0.trades.length) { m0.bars = Math.round((m0.to - m0.from) / (step || 1)) + 1; finish(m0); }
        return;
      }
      lastPersistWhy = 'با فیلترهای فعلی هیچ معاملهٔ بسته‌ای نیست.';
      if (reset) delete leds[fk];
      if (!Object.keys(leds).length) put({ n: 0 }); else put(Object.assign({ n: 0, leds, flt }, prevEng ? { prevEng } : {}));
      return;
    }
    const led = ledMerge(oldLed, { from: res.t1ms, to: res.t2ms, trades, step }, sig, reset);
    led.bars = Math.round((led.to - led.from) / (step || 1)) + 1;
    ledAdded[L] = (led.added != null) ? led.added : trades.length;
    lastPersistWhy = '';
    finish(led);
  }

  function recompute() {
    if (!lastRaw) return null;
    const { src, steps, fromIdx, eng, info } = lastRaw;
    const flt = { mid: opt.mid, macro: opt.macro, mom: opt.mom == null ? null : opt.mom };
    const sim = simulate(src, steps, fromIdx, eng.core.limits.timeout, flt);
    const res = summarize(sim, eng, info);
    res.steps = steps; res.sim = sim; res.opt = Object.assign({ momBase: momBase() }, opt);
    {
      const mom = opt.mom == null ? null : opt.mom;
      res.variants = [['بدون فیلتر', false, false], ['فقط میانی', true, false], ['فقط بالا', false, true], ['هر دو', true, true]].map(v => Object.assign({ label: v[0], on: v[1] === opt.mid && v[2] === opt.macro }, quickStats(simulate(src, steps, fromIdx, eng.core.limits.timeout, { mid: v[1], macro: v[2], mom }))));
    }
    { const e2 = activeEngine(); res.outdated = !!(e2 && typeof D !== 'undefined' && D && D.c && lastSig !== curSig(e2)); }
    lastStats = res;
    return res;
  }

  const store = new Map();
  let badgeKey = '';
  const ctxKey = eng => [curSym(), curChartTf(), eng.type, eng.cfgSig].join('|');
  function saveCtx(key, eng, raw, sig) {
    store.delete(key); store.set(key, { raw, sig, at: Date.now() });
    while (store.size > 16) store.delete(store.keys().next().value);
  }
  function restoreCtx(eng) {
    const e = store.get(ctxKey(eng)); if (!e) return null;
    lastRaw = e.raw; lastSig = e.sig; const r = recompute(); if (r) r.cachedAt = e.at; return r;
  }
  function syncBadge(force) {
    const eng = activeEngine();
    const k = (eng && typeof D !== 'undefined' && D && D.c && D.c.length) ? ctxKey(eng) : '';
    if (!force && k === badgeKey) return;
    badgeKey = k;
    if (!k) { lastStats = null; lastRaw = null; lastSig = ''; updateBadges(null); return; }
    const r = restoreCtx(eng);
    if (r) updateBadges(r); else { lastStats = null; lastRaw = null; lastSig = ''; updateBadges(null); }
  }

  function badgeColor(s) { if (!s || !s.total) return '#8b949e'; const v = parseFloat(s.avgR); return v > 0.15 ? '#3fb950' : (v > 0 ? '#e3b341' : '#ff7b72'); }

  function attachBadges() {
    const oldTop = $('bt-top-btn'); if (oldTop) oldTop.remove();
    const mk = (gearId, id, ttl) => {
      const g = $(gearId); if (!g || !g.parentElement || $(id)) return;
      const b = document.createElement('button');
      b.id = id;
      b.style.cssText = 'padding:1px 5px;font-size:10px;font-weight:800;cursor:pointer;border-radius:3px;line-height:1.2;background:#21262d;border:1px solid #30363d;color:#8b949e;margin-left:3px;display:inline-flex;align-items:center;gap:2px';
      b.innerHTML = '📊 محاسبه'; b.title = ttl + ' (با کلیک آمار ذخیره‌شده نمایش داده می‌شود؛ محاسبهٔ جدید فقط با دکمه‌های پنجره)'; b.onclick = openModal;
      g.parentElement.insertBefore(b, g);
    };
    mk('b2-gear', 'b2-bt-badge', 'بک‌تست خودکار بریک‌اوت ۲');
    mk('sb-gear', 'sb-bt-badge', 'بک‌تست خودکار بریک‌اوت MTF');
  }

  function storedFor(eng) {
    const S = window.__BRK_STATS; if (!S || !S.get || !eng) return null;
    const st = S.get(curSym() + '|' + curChartTf() + '|' + eng.type + '|L' + lockTpOf(eng));
    return (st && st.n > 0) ? st : null;
  }
  function stStale(st) {
    try {
      const nn = D.ms.length, stepMs = nn > 1 ? (D.ms[nn - 1] - D.ms[nn - 2]) : 0;
      if (st.to && stepMs > 0) return ((D.ms[nn - 1] - st.to) / stepMs) > Math.max(50, 0.25 * (st.bars || 200));
      if (st.ts) return (Date.now() - st.ts) > 12 * 3600e3;
    } catch (e) {}
    return false;
  }

  function updateBadges(s) {
    const eng = activeEngine();
    // بعد از لود صفحه نتیجهٔ درون‌حافظه نیست؛ آمار ذخیره‌شده نشان داده می‌شود (قدیمی = خاکستری)
    const st0 = s ? null : storedFor(eng);
    const old0 = st0 ? stStale(st0) : false;
    const stL = eng ? storedFor(eng) : null;
    const txt = stL ? `📊 ${stL.win}%` : (s && s.total ? `📊 ${s.winRate}%` : (s ? '📊 —' : (st0 ? `📊 ${st0.win}%` : '📊 محاسبه')));
    const tip = stL ? `تجمعی: ${stL.n} معامله · TP1 ${stL.t1}٪ · Win ${stL.win}٪${stStale(stL) ? ' · قدیمی (برای محاسبهٔ دوباره «از صفر» را بزنید)' : ''}` : s && s.evalBars ? `بررسی‌شده: ${s.evalBars} کندل · ${s.total || 0} معامله` : (st0 ? `ذخیره‌شده: ${st0.n} معامله · TP1 ${st0.t1}٪${old0 ? ' · قدیمی (برای محاسبهٔ دوباره «از صفر» را بزنید)' : ''}` : '');
    const col = stL ? (stStale(stL) ? '#6e7681' : '#c9d1d9') : (st0 ? (old0 ? '#6e7681' : '#c9d1d9') : badgeColor(s));
    const mine = eng ? (eng.type === 'mtf' ? 'sb-bt-badge' : 'b2-bt-badge') : '';
    ['b2-bt-badge', 'sb-bt-badge'].forEach(id => {
      const b = $(id); if (!b) return;
      if (id === mine) { b.style.color = col; b.innerHTML = txt; if (tip) b.title = tip; }
      else { b.style.color = '#8b949e'; b.innerHTML = '📊 محاسبه'; }
    });
  }

  function ensureModal() {
    if ($('bt-modal')) return;
    const m = document.createElement('div');
    m.id = 'bt-modal';
    m.style.cssText = 'display:none;position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:92%;max-width:480px;max-height:85vh;overflow-y:auto;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px;color:#c9d1d9;z-index:10000;box-shadow:0 10px 30px rgba(0,0,0,.85);direction:rtl';
    document.body.appendChild(m);
    const b = document.createElement('div');
    b.id = 'bt-backdrop'; b.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:9999'; b.onclick = closeModal;
    document.body.appendChild(b);
  }
  async function openModal() {
    ensureModal();
    $('bt-modal').style.display = 'block'; $('bt-backdrop').style.display = 'block';
    const eng = activeEngine();
    if (eng && typeof D !== 'undefined' && D && D.c && D.c.length) {
      if (badgeKey !== ctxKey(eng)) syncBadge(true);
      if (lastStats && !lastStats.error && lastStats.stratLabel === eng.label) { render(lastStats); return; }
    }
    if (!eng) { render({ error: 'تست فقط برای بریک‌اوت MTF و بریک‌اوت ۲ اجرا می‌شود.' }); return; }
    render(null, null, 'stored');
  }
  async function calcNow() {
    const eng = activeEngine();
    if (running) { render(null, 'در حال محاسبه…'); return; }
    render(null, 'در حال آماده‌سازی…');
    running = true;
    const key0 = eng ? ctxKey(eng) : '';
    try {
      const r = await runSelected(t => render(null, t));
      const e2 = activeEngine();
      if (r && r.aborted) { syncBadge(true); if (lastStats && !lastStats.error) render(lastStats); else closeModal(); }
      else if (r && !r.error && e2 && ctxKey(e2) === key0) { lastSig = store.has(key0) ? store.get(key0).sig : lastSig; badgeKey = key0; r.outdated = false; updateBadges(r); render(r); }
      else if (r && r.error) { render(r); }
      else { syncBadge(true); if (lastStats) render(lastStats); else render(null, 'تایم‌فریم یا استراتژی عوض شد؛ نتیجه برای مورد قبلی ذخیره شد.'); }
    } catch (e) { render({ error: String(e && e.message || e) }); }
    finally { running = false; }
  }
  function closeModal() { const m = $('bt-modal'), b = $('bt-backdrop'); if (m) m.style.display = 'none'; if (b) b.style.display = 'none'; }

  const fdt = ms => { const d = new Date(ms), z = v => String(v).padStart(2, '0'); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
  const fp = v => (v == null || !Number.isFinite(v)) ? '' : (Math.abs(v) >= 1000 ? v.toFixed(2) : (Math.abs(v) >= 10 ? v.toFixed(3) : v.toFixed(4)));
  const bar = (label, pct, count, col) => `<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px"><span>${label}</span><span style="direction:ltr;font-weight:800;color:${col}">${pct}% <span style="color:#6e7681;font-weight:500">(${count})</span></span></div><div style="height:7px;background:#21262d;border-radius:4px;overflow:hidden"><div style="height:100%;width:${Math.min(100, pct)}%;background:${col}"></div></div></div>`;
  const tile = (label, val, col) => `<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:8px 6px;text-align:center"><div style="font-size:9.5px;color:#8b949e;margin-bottom:3px">${label}</div><div style="font-size:14px;font-weight:800;direction:ltr;color:${col || '#f0f6fc'}">${val}</div></div>`;

    const ledDetail = (x) => {
      const S0 = window.__BRK_STATS, base = x.sym + '|' + x.tfk + '|' + x.engType + '|L';
      const avail = [1, 2, 3].filter(l => { const q = S0 && S0.get ? S0.get(base + l) : null; return q && q.led && q.led.trades && q.led.trades.length; });
      if (!avail.length) return '';
      const sel = avail.includes(detTp) ? detTp : (avail.includes(x.lockTp) ? x.lockTp : avail[0]);
      const led = S0.get(base + sel).led, T = led.trades, total = T.length;
      let win = 0, sumR = 0, gp = 0, gl = 0, t1 = 0, t2 = 0, t3 = 0, sl = 0, nL = 0, nS = 0, sL = 0, sS = 0, to = 0;
      T.forEach(t => { const r = +t[3] || 0; sumR += r; if (r > 0) { win++; gp += r; } else gl += -r; if (t[2] >= 1) t1++; if (t[2] >= 2) t2++; if (t[2] >= 3) t3++; if (t[2] === 0) sl++; if (t[4] === 'timeout') to++; if (t[1] > 0) { nL++; sL += r; } else { nS++; sS += r; } });
      const pc = v => (v / total * 100).toFixed(1), wr = pc(win), avg = sumR / total;
      const col = avg > 0.15 ? '#3fb950' : (avg > 0 ? '#e3b341' : '#f85149');
      const verdict = avg > 0.15 ? 'سودده در این نمونه' : (avg > 0 ? 'مرزی (نزدیک سربه‌سر)' : 'زیان‌ده در این نمونه');
      const tabs = avail.map(l => `<button class="bt-dettab" data-l="${l}" style="cursor:pointer;border-radius:6px;padding:3px 10px;font-size:11px;font-weight:700;border:1px solid ${l === sel ? '#1f6feb' : '#30363d'};background:${l === sel ? '#12233d' : 'transparent'};color:${l === sel ? '#fff' : '#8b949e'}">TP${l}</button>`).join(' ');
      const rows = T.slice(-8).reverse().map(t => { const r = +t[3] || 0; return `<div style="display:grid;grid-template-columns:62px 40px 1fr 54px;gap:4px;font-size:10.5px;padding:5px 2px;border-bottom:1px solid #21262d;direction:ltr"><span style="color:#8b949e">${fdt(t[0])}</span><span style="color:${t[1] > 0 ? '#3fb950' : '#f85149'};font-weight:700">${t[1] > 0 ? 'LONG' : 'SHORT'}</span><span>${t[5] ? fp(+t[5]) + ' · ' : ''}${t[2] ? 'TP' + t[2] : 'SL'}${t[4] === 'timeout' ? ' · زمان' : ''}</span><span style="text-align:right;color:${r > 0 ? '#3fb950' : '#f85149'};font-weight:800">${r > 0 ? '+' : ''}${r.toFixed(2)}R</span></div>`; }).join('');
      return `<div style="display:flex;align-items:center;gap:6px;margin-bottom:10px;flex-wrap:wrap"><span style="font-size:11px;color:#8b949e">آمار تجمعی:</span>${tabs}<span style="font-size:10px;color:#6e7681;direction:ltr;margin-right:auto">${fdt(led.from)} → ${fdt(led.to)}</span></div>
      <div style="display:flex;align-items:center;gap:14px;background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px"><div style="width:92px;height:92px;border-radius:50%;background:conic-gradient(${col} ${wr}%, #21262d 0);display:flex;align-items:center;justify-content:center;flex:none"><div style="width:72px;height:72px;border-radius:50%;background:#161b22;display:flex;flex-direction:column;align-items:center;justify-content:center"><div style="font-size:19px;font-weight:900;color:${col};direction:ltr">${wr}%</div><div style="font-size:9px;color:#8b949e">وین‌ریت</div></div></div><div style="flex:1;font-size:11px;line-height:1.9"><div style="color:${col};font-weight:800;font-size:12px">${verdict}</div><div><b>${win}</b> برنده از <b>${total}</b> معامله</div><div style="color:#8b949e">دقت آماری ±${(wilson(win, total) / 1).toFixed(1)}٪</div><div style="color:#8b949e">${led.runs || 1} اجرا ادغام شده</div></div></div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px">${tile('میانگین R', avg.toFixed(2), col)}${tile('جمع R', sumR.toFixed(1), sumR >= 0 ? '#3fb950' : '#f85149')}${tile('Profit Factor', gl > 0 ? (gp / gl).toFixed(2) : '∞')}${tile('معاملات', total)}</div>
      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px">${bar('استاپ قبل از TP1', pc(sl), sl, '#f85149')}${bar('رسیدن به TP1', pc(t1), t1, '#2ea043')}${bar('رسیدن به TP2', pc(t2), t2, '#388bfd')}${bar('رسیدن به TP3', pc(t3), t3, '#a371f7')}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px">${tile('Long · ' + nL + ' معامله · میانگین', (nL ? sL / nL : 0).toFixed(2) + ' R', sL > 0 ? '#3fb950' : '#f85149')}${tile('Short · ' + nS + ' معامله · میانگین', (nS ? sS / nS : 0).toFixed(2) + ' R', sS > 0 ? '#3fb950' : '#f85149')}</div>
      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:8px 10px"><div style="font-size:11px;font-weight:800;margin-bottom:4px">۸ معاملهٔ آخر</div>${rows}</div>`;
    };

  function render(s, msg, mode) {
    const m = $('bt-modal'); if (!m) return;
    lastRenderArgs = [s, msg, mode];
    const eng0 = activeEngine();
    const stored0 = (!s && mode === 'stored' && eng0) ? { sym: curSym(), tfk: curChartTf(), engType: eng0.type, lockTp: lockTpOf(eng0) } : null;
    const stale = !!(s && !s.error && s.total !== undefined && eng0 && typeof D !== 'undefined' && D && D.c && lastSig && lastSig !== curSig(eng0));
    let body = '', diag = '';
    if (!s && stored0) body = '';
    else if (!s) body = `<div style="padding:24px;text-align:center;color:#8b949e;font-size:12px">⏳ ${msg || 'در حال محاسبه…'}</div>`;
    else if (s.error) body = `<div style="padding:12px;background:rgba(248,81,73,.15);color:#ff7b72;border-radius:8px;font-size:11px">${s.error}</div>`;
    else if (!s.total && s.failed && s.failed.length) body = `<div style="padding:12px;background:rgba(248,81,73,.15);color:#ff7b72;border-radius:8px;font-size:11px">دریافت داده‌ٔ تایم‌فریم ${s.failed.join('، ')} از Binance ممکن نشد (شبکه، فیلتر یا زمان). بدون آن‌ها کانفیدنس قابل محاسبه نیست؛ دوباره امتحان کنید.</div>`;
    else if (!s.total) body = `<div style="padding:12px;background:rgba(210,153,34,.15);color:#e3b341;border-radius:8px;font-size:11px">در ${s.evalBars} کندل بررسی‌شده موتور ${s.entries} سیگنال صادر کرد.${s.filtered ? ' <b>' + s.filtered + '</b> سیگنال با فیلترهای فعال بالا حذف شد؛ برای دیدن همهٔ سیگنال‌های چارت تیک‌ها را بردارید.' : ' هیچ‌کدام تا پایان بازه به معاملهٔ بسته نرسید.'}</div>`;
    else {
      const avg = parseFloat(s.avgR), col = avg > 0.15 ? '#3fb950' : (avg > 0 ? '#e3b341' : '#f85149');
      const verdict = avg > 0.15 ? 'سودده در این نمونه' : (avg > 0 ? 'مرزی (نزدیک سربه‌سر)' : 'زیان‌ده در این نمونه');
      const rows = s.last.map(t => `<div style="display:grid;grid-template-columns:62px 40px 1fr 54px;gap:4px;font-size:10.5px;padding:5px 2px;border-bottom:1px solid #21262d;direction:ltr"><span style="color:#8b949e">${t.when}</span><span style="color:${t.dir > 0 ? '#3fb950' : '#f85149'};font-weight:700">${t.dir > 0 ? 'LONG' : 'SHORT'}</span><span>${fp(t.entry)} · ${t.stage ? 'TP' + t.stage : 'SL'}${t.by === 'timeout' ? ' · زمان' : ''}</span><span style="text-align:right;color:${t.r > 0 ? '#3fb950' : '#f85149'};font-weight:800">${t.r > 0 ? '+' : ''}${t.r.toFixed(2)}R</span></div>`).join('');
      body = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><span style="font-weight:800;color:#58a6ff;font-size:12px">${s.stratLabel}</span><span style="font-size:10px;color:#e3b341;background:rgba(210,153,34,.15);padding:2px 8px;border-radius:10px;direction:ltr">${s.symbol} · ${s.tf}</span></div>
      <div style="display:flex;align-items:center;gap:14px;background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px">
        <div style="width:92px;height:92px;border-radius:50%;background:conic-gradient(${col} ${s.winRate}%, #21262d 0);display:flex;align-items:center;justify-content:center;flex:none"><div style="width:72px;height:72px;border-radius:50%;background:#161b22;display:flex;flex-direction:column;align-items:center;justify-content:center"><div style="font-size:19px;font-weight:900;color:${col};direction:ltr">${s.winRate}%</div><div style="font-size:9px;color:#8b949e">وین‌ریت</div></div></div>
        <div style="flex:1;font-size:11px;line-height:1.9"><div style="color:${col};font-weight:800;font-size:12px">${verdict}</div><div><b>${s.win}</b> برنده از <b>${s.total}</b> معامله</div><div style="color:#8b949e">دقت آماری ±${s.ci}٪</div><div style="color:#8b949e">کندل بررسی‌شده: <b style="color:#c9d1d9">${s.evalBars}</b> از ${s.barsCount} لودشده</div><div style="color:#8b949e;direction:ltr;font-size:10px">${fdt(s.t1ms)} → ${fdt(s.t2ms)}</div></div></div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px">${tile('میانگین R', s.avgR, col)}${tile('جمع R', s.totalR, parseFloat(s.totalR) >= 0 ? '#3fb950' : '#f85149')}${tile('Profit Factor', s.pf)}${tile('معاملات', s.total)}</div>
      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:12px;margin-bottom:12px">${bar('استاپ قبل از TP1', s.rateSL, s.sl, '#f85149')}${bar('رسیدن به TP1', s.rateT1, s.t1, '#2ea043')}${bar('رسیدن به TP2', s.rateT2, s.t2, '#388bfd')}${bar('رسیدن به TP3', s.rateT3, s.t3, '#a371f7')}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px">${tile('Long · ' + s.nLong + ' معامله · میانگین', s.avgLong + ' R', parseFloat(s.avgLong) > 0 ? '#3fb950' : '#f85149')}${tile('Short · ' + s.nShort + ' معامله · میانگین', s.avgShort + ' R', parseFloat(s.avgShort) > 0 ? '#3fb950' : '#f85149')}</div>
      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:8px 10px;margin-bottom:10px"><div style="font-size:11px;font-weight:800;margin-bottom:4px">۸ معاملهٔ آخر</div>${rows}</div>
      `;
      diag = `
      <div style="background:#161b22;border:1px solid #21262d;border-radius:12px;padding:8px 10px;font-size:10.5px;line-height:1.9;color:#8b949e">
        <div style="font-weight:800;color:#c9d1d9;margin-bottom:2px">تطبیق با موتور چارت</div>
        ورودی‌ها مستقیماً از موتور استراتژی گرفته شده‌اند: <b style="color:#c9d1d9">${s.entries}</b> سیگنال.<br>
        ورود روی باکسی که چرخهٔ قفل خودِ موتور تمام شده بود: <b style="color:#e3b341">${s.stale}</b> · سیگنال تکراری هنگام معاملهٔ باز: <b style="color:#c9d1d9">${s.dup}</b> · خروج با سقف ${s.timeoutBars} کندل: <b style="color:#c9d1d9">${s.byTimeout}</b><br>
        کندل‌هایی که TP و استاپ در یک کندل لمس شدند: <b style="color:#c9d1d9">${s.amb}</b>${s.failed && s.failed.length ? '<br><span style="color:#f85149">دریافت تایم‌فریم ' + s.failed.join('، ') + ' ممکن نشد (شبکه یا فیلتر)؛ نتیجه کامل نیست.</span>' : (s.capped ? '<br><span style="color:#e3b341">' + (s.cut ? 'زمان دریافت داده تمام شد' : 'دادهٔ تایم‌فریم‌های دیگر به سقف دریافت رسید') + '؛ ابتدای بازه کنار گذاشته شد و فقط کندل‌های اخیر بررسی شده‌اند.</span>' : '')}${s.openCount ? '<br>' + s.openCount + ' معاملهٔ باز از آمار حذف شد.' : ''}
      </div>
      <details style="font-size:10px;color:#8b949e;line-height:1.8;margin-top:8px"><summary style="cursor:pointer;color:#58a6ff">فرض‌های محاسبه</summary>زمان اجرای همین تست: دریافت داده ${s.tFetch} ثانیه · بازپخش موتور ${s.tReplay} ثانیه${s.reused ? ' (' + s.reused + ' کندل از اجرای قبلی استفاده شد، فقط ' + s.newSteps + ' کندل جدید بازپخش شد)' : ''}. کندل در حال تشکیل حساب نمی‌شود. ${s.warm} کندل قبل از بازه فقط برای پایدار شدن وضعیت باکس‌ها بازپخش می‌شوند و در آمار نیستند${s.pre ? ' (از Binance گرفته شده‌اند و جزو کندل‌های چارت نیستند)' : ''} (تست پایداری: بعد از حدود ۳۰۰ کندل نتیجه به نقطهٔ شروع بازپخش وابسته نیست). با هر بار رفرش، پنجرهٔ کندل‌های لودشده جابه‌جا می‌شود و معاملات لبه‌های بازه کم و زیاد می‌شوند؛ بازهٔ بالای پنجره را برای مقایسه ببینید. هر کندل لودشده مثل کندل بسته‌شده به موتور داده می‌شود (قیمت ورود = کلوز همان کندل). کانفیدنس از آخرین کندل‌های هر تایم‌فریم دیگر ساخته می‌شود (۸۰ کندل برای MTF و ۳۰۰ برای بریک‌اوت ۲، مثل خود موتور). خروج ۵۰/۳۰/۲۰٪ روی TP1/TP2/TP3؛ بعد از TP1 استاپ روی ورود و بعد از TP2 روی TP1؛ ترتیب بررسی داخل یک کندل مثل خود موتور است (اول TP، بعد استاپ جدید). کارمزد و اسلیپیج لحاظ نشده است. لمس‌های درون‌کندلی لحظهٔ زندهٔ چارت قابل بازسازی نیستند.</details>`;
    }
    const topCtl = `<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:7px 9px;margin-bottom:8px;font-size:11px"><div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;color:#8b949e;font-size:10px"><span>TPهای انتخابی:</span><span id="bt-tpsel" style="display:inline-flex;gap:10px;align-items:center;color:#c9d1d9;font-size:11px">${[1, 2, 3].map(l => `<label style="cursor:pointer"><input type="checkbox" class="bt-tpck" data-l="${l}" ${getSel().includes(l) ? 'checked' : ''}> TP${l}</label>`).join('')}</span></div><div style="display:flex;gap:8px"><button id="bt-reset" style="flex:1;cursor:pointer;background:transparent;border:1px solid #f85149;color:#ff7b72;border-radius:6px;padding:5px 8px;font-weight:700;white-space:nowrap">🗑 از صفر</button></div></div>`;
    const mb = momBase(), mv = opt.mom == null ? mb : Math.max(mb, opt.mom);
    const ctl = (s && !s.error) ? `<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:10px;margin-bottom:12px;font-size:11px">
      <div style="font-weight:bold;color:#f0f6fc;margin-bottom:6px">کنترل کیفیت سیگنال (انتخابی)</div>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:5px;cursor:pointer"><input type="checkbox" id="bt-opt-mid" ${opt.mid ? 'checked' : ''}><span>هم‌جهتی تایم‌فریم میانی</span></label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;cursor:pointer"><input type="checkbox" id="bt-opt-macro" ${opt.macro ? 'checked' : ''}><span>هم‌جهتی تایم‌فریم بالا</span></label>
      <div style="display:flex;align-items:center;gap:8px"><span style="white-space:nowrap">اسلایدر مومنتوم</span><input type="range" id="bt-opt-mom" min="${mb}" max="95" step="1" value="${mv}" style="flex:1"><b id="bt-opt-momv" style="direction:ltr;min-width:34px">${mv}%</b></div>
      <div id="bt-opt-momd" style="color:#c9d1d9;margin-top:4px;font-size:10.5px">خرید: مومنتوم ≥ ${mv}٪ · فروش: مومنتوم ≤ ${100 - mv}٪</div>
      ${(s.variants ? '<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:10px;direction:rtl;text-align:center"><thead><tr style="color:#8b949e"><th style="text-align:right;padding:2px">حالت فیلتر</th><th>معامله</th><th>وین‌ریت</th><th>میانگین R</th><th>PF</th><th title="میانگین فاصلهٔ قیمت ورود از لبهٔ باکس، به درصد ارتفاع باکس">فاصله از لبه</th></tr></thead><tbody>' + s.variants.map(v => '<tr style="' + (v.on ? 'background:#1c2230;' : '') + 'border-top:1px solid #21262d"><td style="text-align:right;padding:3px 2px;color:' + (v.on ? '#58a6ff' : '#c9d1d9') + '">' + v.label + (v.on ? ' ●' : '') + '</td>' + (v.n ? '<td>' + v.n + '</td><td style="direction:ltr">' + v.wr + '% <span style="color:#6e7681">±' + v.ci + '</span></td><td style="direction:ltr">' + v.avgR + '</td><td style="direction:ltr">' + v.pf + '</td><td style="direction:ltr">' + v.ext + '%</td>' : '<td colspan="5" style="color:#6e7681">بدون معامله</td>') + '</tr>').join('') + '</tbody></table><div style="color:#6e7681;margin-top:4px;font-size:9.5px">با فیلتر، تعداد معاملات کم می‌شود و عدد به نمونهٔ کوچک‌تر حساس‌تر است؛ ± همان دقت آماری وین‌ریت است. ستون «فاصله از لبه» میانگین فاصلهٔ قیمت ورود از لبهٔ باکس را نشان می‌دهد؛ اگر با فیلتر بیشتر شود، یعنی ورودهای فیلترشده دیرتر و دورتر از شکست بوده‌اند.</div>' : '')}
      <div style="color:#8b949e;margin-top:6px;font-size:10px">این‌ها فقط سیگنال‌های خروجی موتور را فیلتر می‌کنند و خود موتور را تغییر نمی‌دهند. حداقل اسلایدر همان مقدار تنظیمات استراتژی (${mb}%) است.${s.filtered ? ' سیگنال ردشده: ' + s.filtered : ''}</div></div>` : '';
    const SBX = window.__BRK_STATS, info0 = lastRaw && lastRaw.info;
    const stored = (SBX && SBX.get && info0 && info0.sym) ? SBX.get(info0.sym + '|' + info0.tfk + '|' + info0.engType + '|L' + (info0.lockTp || 3)) : null;
    const minN = (SBX && SBX.minN) ? SBX.minN() : 30;
    const statBox = (s && !s.error) ? '<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:10px;margin-bottom:12px;font-size:11px;line-height:1.9"><div style="font-weight:bold;color:#f0f6fc;margin-bottom:2px">آمار نمایش‌داده‌شده روی چارت</div>' +
      ((stored && stored.n) ? '<div>' + stored.n + ' معامله · TP1 ' + stored.t1 + '٪ (±' + stored.ci + ') · TP2 ' + stored.t2 + '٪ · TP3 ' + stored.t3 + '٪ · بدون TP1 ' + stored.sl + '٪ · سهم لانگ ' + stored.up + '٪<br>' + (stored.n >= minN ? '<span style="color:#3fb950">روی چارت نمایش داده می‌شود</span>' : '<span style="color:#f85149">کمتر از حداقل ' + minN + ' است؛ روی چارت فاصلهٔ قیمت دیده می‌شود</span>') + '</div>' : '<div style="color:#e3b341">' + (lastPersistWhy || 'هنوز آماری ذخیره نشده است.') + '</div>') +
      ((stored && stored.n && stored.ts) ? '<div style="color:#8b949e;font-size:10px">ذخیره‌شده در ' + new Date(stored.ts).toLocaleString('fa-IR') + ' · بعد از لود صفحه بدون اجرای دوباره روی چارت می‌آید؛ اگر قدیمی شود خاکستری می‌شود.</div>' : '') + '<div style="color:#8b949e;font-size:10px">این آمار همان نتیجهٔ همین پنجره (با همین فیلترها) است و با هر محاسبه یا تغییر فیلتر به‌روز می‌شود؛ چیزی جدا محاسبه نمی‌شود.</div>' +
      '<label style="display:flex;align-items:center;gap:6px;margin-top:4px;color:#c9d1d9">حداقل تعداد معامله برای نمایش درصد روی چارت: <input id="bt-minn" type="number" min="1" max="1000" step="1" value="' + minN + '" style="width:64px;background:#0d1117;color:#f0f6fc;border:1px solid #30363d;border-radius:4px;padding:2px 4px;direction:ltr"></label></div>' : '';
    const xx = stored0 || ((s && s.sym && !s.error) ? { sym: s.sym, tfk: s.tfk, engType: s.engType, lockTp: eng0 ? lockTpOf(eng0) : (s.lockTp || 3) } : null);
    const hdrSub = xx ? `<span style="color:#8b949e;font-size:11px;direction:ltr">${xx.sym} · ${xx.tfk}</span>` : '';
    const dt = (t, inner, open) => inner ? `<details ${open ? 'open' : ''} style="background:#0d1117;border:1px solid #21262d;border-radius:8px;padding:6px 10px;margin-top:8px"><summary style="cursor:pointer;color:#58a6ff;font-size:12px">${t}</summary><div style="margin-top:8px">${inner}</div></details>` : '';
    const main = xx ? tpTable(xx) + statusLine(xx, s, stale) : '';
    const minNRow = '<label style="display:flex;align-items:center;gap:6px;color:#c9d1d9;font-size:11px">حداقل تعداد معامله برای نمایش درصد روی چارت: <input id="bt-minn" type="number" min="1" max="1000" step="1" value="' + ((window.__BRK_STATS && window.__BRK_STATS.minN) ? window.__BRK_STATS.minN() : 30) + '" style="width:64px;background:#0d1117;color:#f0f6fc;border:1px solid #30363d;border-radius:4px;padding:2px 4px;direction:ltr"></label>';
    const lastLine = (s && !s.error && s.newSteps != null) ? `<div style="font-size:10.5px;color:#8b949e;margin-bottom:8px;background:#161b22;border:1px solid #21262d;border-radius:8px;padding:6px 8px">آخرین اجرا: <b style="color:#c9d1d9">${(xx && ledAdded[xx.lockTp] != null) ? ledAdded[xx.lockTp] : '—'}</b> معامله در دفتر ثبت شد · ${s.newSteps} کندل بازپخش شد (از صفر، کل پنجره)</div>` : '';
    const cum = xx ? dt('جزئیات آمار تجمعی ذخیره‌شده', lastLine + ledDetail(xx), true) : '';
    const diagSec = (s && !s.error && diag) ? dt('تشخیص و فرض‌های اجرای آخر', diag) : '';
    const ctlStored = stored0 ? `<div style="background:#161b22;border:1px solid #21262d;border-radius:8px;padding:10px;margin-bottom:10px;font-size:11px">
      <div style="font-weight:bold;color:#f0f6fc;margin-bottom:6px">کنترل کیفیت سیگنال (انتخابی)</div>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:5px;cursor:pointer"><input type="checkbox" id="bt-opt-mid" ${opt.mid ? 'checked' : ''}><span>هم‌جهتی تایم‌فریم میانی</span></label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;cursor:pointer"><input type="checkbox" id="bt-opt-macro" ${opt.macro ? 'checked' : ''}><span>هم‌جهتی تایم‌فریم بالا</span></label>
      <div style="display:flex;align-items:center;gap:8px"><span style="white-space:nowrap">اسلایدر مومنتوم</span><input type="range" id="bt-opt-mom" min="${mb}" max="95" step="1" value="${mv}" style="flex:1"><b id="bt-opt-momv" style="direction:ltr;min-width:34px">${mv}%</b></div>
      <div id="bt-opt-momd" style="color:#c9d1d9;margin-top:4px;font-size:10.5px">خرید: مومنتوم ≥ ${mv}٪ · فروش: مومنتوم ≤ ${100 - mv}٪</div>
      ${lastSwitchWhy ? '<div style="color:#e3b341;margin-top:6px;font-size:10.5px">' + lastSwitchWhy + '</div>' : ''}
      ${combosTable(xx)}
      <div style="color:#8b949e;margin-top:6px;font-size:10px">تغییر فیلتر، آمار ذخیره‌شدهٔ همان ترکیب را روی چارت می‌آورد. جدول مقایسهٔ فیلترها و بخش تشخیص فقط بعد از «🗑 از صفر» نشان داده می‌شود.</div></div>` : '';
    const detail = (s && !s.error) ? (cum + dt('فیلترها و تنظیمات', ctl + statBox) + diagSec) : (stored0 ? (cum + dt('فیلترها و تنظیمات', ctlStored + minNRow, true)) : body);
    m.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #30363d;padding-bottom:10px;margin-bottom:12px"><div><b style="color:#f0f6fc;font-size:13px">📊 بک‌تست بریک‌اوت</b> ${hdrSub}</div><button id="bt-close-x" style="background:#21262d;border:1px solid #30363d;border-radius:6px;color:#8b949e;font-size:14px;cursor:pointer;padding:2px 8px">✕</button></div>${main}${topCtl}${detail}`;
    $('bt-close-x').onclick = closeModal;
    document.querySelectorAll('.bt-dettab').forEach(bn => { bn.onclick = () => { detTp = +bn.dataset.l; if (lastRenderArgs) render(lastRenderArgs[0], lastRenderArgs[1], lastRenderArgs[2]); }; });
    document.querySelectorAll('.bt-tpck').forEach(cb => { cb.onchange = () => { const cur = [...document.querySelectorAll('.bt-tpck')].filter(x => x.checked).map(x => +x.dataset.l); if (!cur.length) { cb.checked = true; return; } setSel(cur); }; });
    if ($('bt-reset')) $('bt-reset').onclick = () => { if (confirm('آمار ذخیره‌شدهٔ TP' + getSel().join(' و TP') + ' (فقط تیک‌خورده‌ها) پاک و از صفر محاسبه شود؟')) { getSel().forEach(l => ledResetSet.add(l)); calcNow(); } };
    if ($('bt-minn')) $('bt-minn').onchange = e => { if (window.__BRK_STATS && window.__BRK_STATS.setMinN) window.__BRK_STATS.setMinN(e.target.value); if (lastRenderArgs) render(lastRenderArgs[0], lastRenderArgs[1], lastRenderArgs[2]); else render(lastStats); };
    const redo = () => {
      saveOpt();
      if (lastRenderArgs && !lastRenderArgs[0] && lastRenderArgs[2] === 'stored') { try { switchStored(); } catch (e) {} render(null, null, 'stored'); return; }
      lastSwitchWhy = '';
      const r = recompute(); try { if (r && lastRaw) persistStats(r, lastRaw, 'switch'); } catch (e) {} updateBadges(r); render(r);
    };
    if ($('bt-opt-mid')) $('bt-opt-mid').onchange = e => { opt.mid = e.target.checked; redo(); };
    if ($('bt-opt-macro')) $('bt-opt-macro').onchange = e => { opt.macro = e.target.checked; redo(); };
    if ($('bt-opt-mom')) {
      $('bt-opt-mom').oninput = e => { $('bt-opt-momv').textContent = e.target.value + '%'; $('bt-opt-momd').textContent = 'خرید: مومنتوم ≥ ' + e.target.value + '٪ · فروش: مومنتوم ≤ ' + (100 - e.target.value) + '٪'; };
      $('bt-opt-mom').onchange = e => { const v = +e.target.value; opt.mom = v <= momBase() ? null : v; redo(); };
    }
  }

  function init() { ensureModal(); attachBadges(); try { let tk = 0; setInterval(() => { try { syncBadge(false); if (!lastStats && ++tk % 20 === 0) updateBadges(null); } catch (e) {} }, 500); } catch (e) {} }
  if (document.readyState === 'complete' || document.readyState === 'interactive') init();
  else window.addEventListener('DOMContentLoaded', init);

  window.__BREAKOUT_BACKTESTER = { _runSelected: runSelected, _getSel: getSel, _setSel: setSel, _resetSet: ledResetSet, _ledMerge: ledMerge, _ledStats: ledStats, _ledSig: ledSig, _persist: persistStats, _setOpt: o => Object.assign(opt, o), run: runBacktest, open: openModal, close: closeModal, getStats: () => lastStats, _simulate: simulate, _makeMtfAt: makeMtfAt, _series: () => seriesCache };
})();