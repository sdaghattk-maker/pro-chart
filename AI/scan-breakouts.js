/**
 * scan-breakouts.js  (v1 — اسکن وضعیت همهٔ تایم‌فریم‌ها)
 * جدا از بک‌تست. فقط با کلیک کاربر اجرا می‌شود؛ هیچ تایمر، شنوندهٔ تغییر تایم‌فریم یا اجرای خودکاری ندارد.
 * منطق ورود/باکس بازنویسی نشده؛ برای هر تایم‌فریم و هر دو استراتژی همان موتور چارت
 * (__SPRINGBOARD._core.replayChunk و __BRK2._core.replayChunk) روی آخرین کندل‌ها بازپخش می‌شود و وضعیت آخرین کندل خوانده می‌شود.
 * در طول هر قطعهٔ همگام بازپخش، متغیر سراسری tf موقتاً روی تایم‌فریم هدف است و بلافاصله برمی‌گردد.
 */
(function () {
  'use strict';
  if (window.__BREAKOUT_SCANNER) return;

  const $ = id => document.getElementById(id);
  const TFS = ['1m', '5m', '15m', '30m', '1h', '4h'];
  const TF_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5 };
  const BARS = { '1m': 800, '5m': 800, '15m': 800, '30m': 800, '1h': 800, '4h': 300 };
  const EXTRA = 305, MAX_PAGES = 150;
  const ENGS = [{ key: 'mtf', label: 'بریک‌اوت MTF' }, { key: 'b2', label: 'بریک‌اوت ۲' }];

  let running = false, last = null, lastSig = '';
  const curSym = () => String((typeof sym !== 'undefined' && sym) ? sym : (($('sym') && $('sym').value) || 'BTCUSDT')).toUpperCase();
  const coreOf = k => k === 'mtf' ? (window.__SPRINGBOARD && window.__SPRINGBOARD._core) : (window.__BRK2 && window.__BRK2._core);
  const cfgOf = k => { try { return k === 'mtf' ? window.__SPRINGBOARD.cfg() : window.__BRK2.cfg(); } catch (e) { return {}; } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fp = v => (v == null || !Number.isFinite(v)) ? '' : (Math.abs(v) >= 1000 ? v.toFixed(2) : (Math.abs(v) >= 10 ? v.toFixed(3) : v.toFixed(4)));
  const fdt = ms => { const d = new Date(ms), z = v => String(v).padStart(2, '0'); return z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
  const yieldUi = () => new Promise(r => setTimeout(r, 0));

  async function httpKlines(path) {
    if (typeof jget === 'function') return await jget(path);
    const r = await fetch('https://api.binance.com' + path);
    return r.ok ? await r.json() : null;
  }

  async function fetchSeries(symbol, tfk, fromMs, toMs, ctx) {
    const tms = TF_MS[tfk], chunks = []; let end = toMs, pages = 0;
    while (pages++ < MAX_PAGES) {
      if (performance.now() > ctx.deadline) { ctx.cut = true; break; }
      const d = await httpKlines(`/api/v3/klines?symbol=${symbol}&interval=${tfk}&limit=1000&endTime=${end}`);
      ctx.tick(tfk);
      if (!d || !d.length) break;
      chunks.unshift(d);
      if (d[0][0] <= fromMs || d.length < 1000) break;
      end = d[0][0] - 1;
    }
    const s = { ms: [], o: [], h: [], l: [], c: [], v: [] };
    for (const r of [].concat(...chunks)) { if (r[0] < fromMs - tms) continue; s.ms.push(r[0]); s.o.push(+r[1]); s.h.push(+r[2]); s.l.push(+r[3]); s.c.push(+r[4]); s.v.push(+r[5]); }
    s.partial = s.ms.length > 0 && s.ms[0] > fromMs + 2 * tms;
    return s;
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
      const lastB = out[out.length - 1];
      if (s.ms[idx] + tms > cutoff) {
        const jb = lb(src.ms, s.ms[idx]);
        if (jb <= i) {
          let hh = -Infinity, ll = Infinity;
          for (let k = jb; k <= i; k++) { if (src.h[k] > hh) hh = src.h[k]; if (src.l[k] < ll) ll = src.l[k]; }
          lastB.h = hh; lastB.l = ll; lastB.c = src.c[i];
        }
      }
      return out;
    };
  }

  function advance(tr, bar) {
    const L = tr.dir > 0, hit = p => L ? bar.h >= p : bar.l <= p;
    if (tr.stage < 1 && hit(tr.tp[0])) { tr.stage = 1; tr.sl = tr.entry; }
    if (tr.stage === 1 && hit(tr.tp[1])) { tr.stage = 2; tr.sl = tr.tp[0]; }
    if (tr.stage === 2 && hit(tr.tp[2])) { tr.stage = 3; tr.closed = true; tr.by = 'tp3'; return; }
    if (L ? bar.l <= tr.sl : bar.h >= tr.sl) { tr.closed = true; tr.by = 'stop'; }
  }

  function quiet(engKey, fn) {
    let c = null, was;
    try { c = cfgOf(engKey); } catch (e) {}
    if (c && typeof c === 'object' && 'audioAlert' in c) { was = c.audioAlert; c.audioAlert = false; } else c = null;
    try { return fn(); } finally { if (c) c.audioAlert = was; }
  }

  async function replayOne(T, engKey, src, series) {
    const core = coreOf(engKey), n = src.ms.length, step = TF_MS[T];
    const mtfAt = makeMtfAt(src, step, series, core.limits.mtfBars);
    let rs = null, pos = 0; const steps = [];
    const hasTf = (typeof tf !== 'undefined');
    while (pos < n) {
      const tc = performance.now(); let to = pos;
      while (to < n && (to === pos || performance.now() - tc < 30)) {
        const saved = hasTf ? tf : null;
        try { if (hasTf) tf = T; const r = quiet(engKey, () => core.replayChunk(src, mtfAt, to, to + 10, rs)); rs = r.rs; for (const x of r.out) steps.push(x); }
        finally { if (hasTf) tf = saved; }
        to += 10;
      }
      pos = Math.min(to, n);
      await yieldUi();
    }
    return { steps, rs, key: engKey };
  }

  async function freshOne(T, engKey, src, series) {
    const core = coreOf(engKey), n = src.ms.length, step = TF_MS[T];
    const mtfAt = makeMtfAt(src, step, series, core.limits.mtfBars);
    const hasTf = (typeof tf !== 'undefined'), saved = hasTf ? tf : null;
    try { if (hasTf) tf = T; const r = quiet(engKey, () => core.replayChunk(src, mtfAt, n - 1, n, null)); return { rs: r.rs }; }
    finally { if (hasTf) tf = saved; }
  }

  function tradeOf(src, steps, idx, core) {
    const st = steps[idx], e = st.entry, box = st.box, n = src.ms.length;
    if (!e || !box) return null;
    const dir = e.dir, sl = dir > 0 ? box.boxBottom : box.boxTop;
    const tp = dir > 0 ? [box.targetUp1, box.targetUp2, box.targetUp3] : [box.targetDn1, box.targetDn2, box.targetDn3];
    const tr = { dir, entry: e.price, sl, tp, stage: 0, closed: false, by: '' };
    for (let i = idx + 1; i < n && !tr.closed; i++) advance(tr, { h: src.h[i], l: src.l[i] });
    return { dir, price: e.price, sl, tp, ago: n - 1 - idx, mid: !!e.mid, macro: !!e.macro, mom: e.mom, stage: tr.stage, closed: tr.closed, by: tr.by, timeout: core.limits.timeout };
  }

  function analyse(src, cont, fresh, engKey) {
    const n = src.ms.length, rs = fresh.rs, core = coreOf(engKey);
    const box = rs.currentBox || null;
    const state = rs.entry ? 'entry' : (rs.lateFlag ? 'late' : (rs.waitWhy ? 'ready' : (box ? (box.fb ? 'fb' : 'box') : 'idle')));
    const out = { state, why: rs.waitWhy || '', lastBar: src.ms[n - 1], box: box ? { top: box.boxTop, bot: box.boxBottom, fb: !!box.fb } : null, recent: null };
    if ((state === 'ready' || state === 'box') && box && !box.fb) {
      const px = src.c[n - 1], d = px > box.boxTop ? 1 : (px < box.boxBottom ? -1 : 0);
      if (d !== 0) { const t1 = d > 0 ? box.targetUp1 : box.targetDn1; out.dir = d; out.t1 = t1; out.pastT1 = d * (px - t1) >= 0; }
    }
    if (state === 'entry' && box) {
      const e = rs.entry, dir = e.dir;
      out.entry = { dir, price: e.price, sl: dir > 0 ? box.boxBottom : box.boxTop, tp: dir > 0 ? [box.targetUp1, box.targetUp2, box.targetUp3] : [box.targetDn1, box.targetDn2, box.targetDn3], ago: 0, mid: !!e.mid, macro: !!e.macro, mom: e.mom, stage: 0, closed: false, by: '', timeout: core.limits.timeout };
    }
    let li = -1; for (let i = cont.steps.length - 1; i >= 0; i--) if (cont.steps[i].isNew) { li = i; break; }
    if (li >= 0 && (n - 1 - li) > 0) out.recent = tradeOf(src, cont.steps, li, core);
    return out;
  }

  async function scan(onProgress) {
    if (!coreOf('mtf') || !coreOf('b2')) return { error: 'موتور بریک‌اوت MTF یا بریک‌اوت ۲ در صفحه پیدا نشد.' };
    const symbol = curSym(), t0 = performance.now(), now = Date.now();
    const budget = window.__SCAN_BUDGET_MS || 90000;
    const from = {}; for (const S of TFS) { let m = Infinity; for (const T of TFS) m = Math.min(m, now - BARS[T] * TF_MS[T]); from[S] = Math.min(m, now - BARS[S] * TF_MS[S]) - EXTRA * TF_MS[S]; }
    const est = {}; let totalReq = 0; for (const S of TFS) { est[S] = Math.min(MAX_PAGES, Math.ceil((now - from[S]) / (1000 * TF_MS[S]))); totalReq += est[S]; }
    const ctx = { deadline: performance.now() + budget, cut: false, done: 0, reqs: 0, tick() { this.done++; this.reqs++; if (onProgress) onProgress(`دریافت داده تایم‌فریم‌ها: ${Math.min(this.done, totalReq)} از حدود ${totalReq} درخواست`); } };
    const series = {}, failed = [], partial = [];
    for (const S of TFS) { series[S] = await fetchSeries(symbol, S, from[S], now, ctx); if (!series[S].ms.length) failed.push(S); else if (series[S].partial) partial.push(S); }
    const tFetch = Math.round((performance.now() - t0) / 100) / 10, t1 = performance.now();
    const rows = {};
    for (const T of TFS) {
      rows[T] = {};
      const s = series[T];
      if (s.ms.length < 60) { for (const E of ENGS) rows[T][E.key] = { state: 'nodata' }; if (s.ms.length && !failed.includes(T)) failed.push(T); continue; }
      const k = Math.max(0, s.ms.length - BARS[T]);
      const src = { ms: s.ms.slice(k), o: s.o.slice(k), h: s.h.slice(k), l: s.l.slice(k), c: s.c.slice(k), v: s.v.slice(k) };
      for (const E of ENGS) {
        if (onProgress) onProgress(`بازپخش موتور ${E.label} در ${T}…`);
        try { const cont = await replayOne(T, E.key, src, series), fr = await freshOne(T, E.key, src, series); rows[T][E.key] = Object.assign(analyse(src, cont, fr, E.key), { bars: src.ms.length }); }
        catch (e) { rows[T][E.key] = { state: 'error', why: String(e && e.message || e) }; }
      }
    }
    return { symbol, at: Date.now(), rows, failed, partial, cut: ctx.cut, reqs: ctx.reqs, tFetch, tReplay: Math.round((performance.now() - t1) / 100) / 10, b2mode: (cfgOf('b2') || {}).mode };
  }

  function tradeLine(e) {
    const dirTxt = d => d > 0 ? '<span style="color:#3fb950;font-weight:800">🟢 LONG</span>' : '<span style="color:#f85149;font-weight:800">🔴 SHORT</span>';
    const st = e.closed ? (e.by === 'tp3' ? '<span style="color:#a371f7">TP3 ✓ تمام شد</span>' : (e.stage > 0 ? '<span style="color:#e3b341">استاپ بعد از TP' + e.stage + '</span>' : '<span style="color:#f85149">استاپ خورد</span>')) : (e.ago >= e.timeout ? '<span style="color:#8b949e">مهلت ' + e.timeout + ' کندلی تمام شد' + (e.stage > 0 ? ' (TP' + e.stage + ' ✓)' : '') + '</span>' : (e.stage > 0 ? '<span style="color:#58a6ff">TP' + e.stage + ' ✓ باز</span>' : '<span style="color:#8b949e">باز</span>'));
    const q = (e.mid ? '＋میانی ' : '') + (e.macro ? '＋بالا ' : '') + (e.mom != null ? 'مومنتوم ' + Math.round(e.mom) + '%' : '');
    return `${dirTxt(e.dir)} <span style="color:#8b949e;font-size:9.5px">${e.ago === 0 ? 'همین کندل' : e.ago + ' کندل پیش'}</span><div style="direction:ltr;font-size:9.5px;color:#c9d1d9">${fp(e.price)} · SL ${fp(e.sl)} · TP1 ${fp(e.tp[0])}</div><div style="font-size:9.5px">${st}${q ? ' · <span style="color:#8b949e">' + esc(q) + '</span>' : ''}</div>`;
  }

  function cell(c) {
    if (!c) return '';
    if (c.state === 'nodata') return '<span style="color:#f85149">⚠ داده نیامد</span>';
    if (c.state === 'error') return '<span style="color:#f85149">⚠ خطا</span><div style="font-size:9px;color:#8b949e">' + esc(c.why) + '</div>';
    const bx = c.box ? `<div style="direction:ltr;font-size:9px;color:#6e7681">${fp(c.box.bot)} – ${fp(c.box.top)}</div>` : '';
    let main;
    if (c.state === 'entry' && c.entry) main = tradeLine(c.entry);
    else if (c.state === 'late') main = '<span style="color:#e3b341">⌛ دیر شده</span>' + bx;
    else if (c.state === 'ready') main = '<span style="color:#e3b341">⏳ آماده</span>' + (c.pastT1 ? ' <span style="color:#f0883e;font-weight:800;font-size:9.5px">⚠ قیمت از TP1 گذشته</span>' : '') + '<div style="font-size:9px;color:#8b949e;line-height:1.5">' + esc(c.why) + (c.pastT1 ? ' · حتی با تأیید، ورود صادر نمی‌شود (دیر شده)' : '') + '</div>' + bx;
    else if (c.state === 'box') main = '<span style="color:#58a6ff">▭ باکس</span>' + (c.pastT1 ? ' <span style="color:#f0883e;font-weight:800;font-size:9.5px">⚠ قیمت از TP1 گذشته</span>' : '') + bx;
    else if (c.state === 'fb') main = '<span style="color:#8b949e">▭~ باکس جایگزین</span>' + bx;
    else main = '<span style="color:#6e7681">— باکسی نیست</span>';
    const rec = c.recent ? '<div style="margin-top:3px;padding-top:3px;border-top:1px dashed #21262d"><span style="font-size:9px;color:#6e7681">سیگنال اخیر:</span> ' + tradeLine(c.recent) + '</div>' : '';
    return main + rec;
  }

  function render(s, msg) {
    const m = $('scan-modal'); if (!m) return;
    let body = '';
    if (!s) body = `<div style="padding:24px;text-align:center;color:#8b949e;font-size:12px">⏳ ${esc(msg || 'در حال محاسبه…')}</div>`;
    else if (s.error) body = `<div style="padding:12px;background:rgba(248,81,73,.15);color:#ff7b72;border-radius:8px;font-size:11px">${esc(s.error)}</div>`;
    else {
      const warn = (s.failed.length ? `<div style="padding:8px;background:rgba(248,81,73,.15);color:#ff7b72;border-radius:8px;font-size:10.5px;margin-bottom:8px">دریافت تایم‌فریم ${s.failed.join('، ')} ممکن نشد؛ کانفیدنس و نتیجه کامل نیست.</div>` : '') + (s.cut ? '<div style="padding:8px;background:rgba(210,153,34,.15);color:#e3b341;border-radius:8px;font-size:10.5px;margin-bottom:8px">زمان دریافت داده تمام شد؛ نتیجه کامل نیست.</div>' : '') + ((s.partial && s.partial.length) ? '<div style="padding:8px;background:rgba(210,153,34,.15);color:#e3b341;border-radius:8px;font-size:10.5px;margin-bottom:8px">تاریخچهٔ ' + s.partial.join('، ') + ' کامل دریافت نشد؛ خط «سیگنال اخیر» ممکن است ناقص باشد.</div>' : '');
      const trs = TFS.map(T => `<tr><td style="padding:6px 4px;font-weight:800;color:#f0f6fc;border-bottom:1px solid #21262d;white-space:nowrap;vertical-align:top">${T}</td>${ENGS.map(E => `<td style="padding:6px 4px;border-bottom:1px solid #21262d;font-size:10.5px;line-height:1.7;vertical-align:top">${cell(s.rows[T][E.key])}</td>`).join('')}</tr>`).join('');
      body = `${warn}<div style="display:flex;justify-content:space-between;font-size:10px;color:#8b949e;margin-bottom:6px;direction:ltr"><span>${esc(s.symbol)}</span><span>${fdt(s.at)}</span></div>
      <table style="width:100%;border-collapse:collapse;direction:rtl;text-align:right"><thead><tr style="color:#8b949e;font-size:10px"><th style="padding:4px">تایم‌فریم</th><th style="padding:4px">${ENGS[0].label}</th><th style="padding:4px">${ENGS[1].label} (${s.b2mode === 'large' ? 'بزرگ' : 'متوسط'})</th></tr></thead><tbody>${trs}</tbody></table>
      <details style="font-size:10px;color:#8b949e;line-height:1.8;margin-top:10px"><summary style="cursor:pointer;color:#58a6ff">روش محاسبه</summary>وضعیت اصلی هر خانه همان چیزی است که با رفتن به آن تایم‌فریم در چارت می‌بینید (موتور چارت روی آخرین کندل، بدون حافظهٔ قبلی). «سیگنال اخیر» از بازپخش پیوستهٔ آخرین ${TFS.map(T => T + ': ' + BARS[T]).join('، ')} کندل می‌آید و فقط برای دیدن سیگنال‌های قبلی است؛ کندل در حال تشکیل هم مثل چارت حساب می‌شود. کانفیدنس از کندل‌های بقیهٔ تایم‌فریم‌ها ساخته می‌شود (۸۰ کندل برای MTF و ۳۰۰ برای بریک‌اوت ۲). این صفحه فقط وضعیت فعلی را نشان می‌دهد و آمار گذشته نیست. «TP ✓ / استاپ» وضعیت معامله از لحظهٔ ورود تا آخرین کندل با همان قانون بک‌تست است. زمان: دریافت ${s.tFetch} ثانیه (${s.reqs} درخواست) · بازپخش ${s.tReplay} ثانیه. چارت، تایم‌فریم و تنظیمات شما تغییر نمی‌کنند.</details>`;
    }
    m.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #30363d;padding-bottom:10px;margin-bottom:10px"><b style="color:#f0f6fc;font-size:13px">🧭 اسکن همهٔ تایم‌فریم‌ها</b><button id="scan-close-x" style="background:#21262d;border:1px solid #30363d;border-radius:6px;color:#8b949e;font-size:14px;cursor:pointer;padding:2px 8px">✕</button></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;font-size:11px"><button id="scan-redo" style="cursor:pointer;background:#1f6feb;border:0;color:#fff;border-radius:6px;padding:4px 10px;font-weight:700">↻ اسکن دوباره</button><span style="color:#8b949e;font-size:10px">فقط با کلیک شما اجرا می‌شود</span></div>${body}`;
    $('scan-close-x').onclick = closeModal;
    $('scan-redo').onclick = () => { runScan(); };
  }

  function ensureModal() {
    if ($('scan-modal')) return;
    const m = document.createElement('div');
    m.id = 'scan-modal';
    m.style.cssText = 'display:none;position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:94%;max-width:520px;max-height:85vh;overflow-y:auto;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px;color:#c9d1d9;z-index:10000;box-shadow:0 10px 30px rgba(0,0,0,.85);direction:rtl';
    document.body.appendChild(m);
    const b = document.createElement('div');
    b.id = 'scan-backdrop'; b.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:9999'; b.onclick = closeModal;
    document.body.appendChild(b);
  }
  function closeModal() { const m = $('scan-modal'), b = $('scan-backdrop'); if (m) m.style.display = 'none'; if (b) b.style.display = 'none'; }
  const sigNow = () => [curSym(), JSON.stringify(cfgOf('mtf')), JSON.stringify(cfgOf('b2'))].join('|');

  async function runScan() {
    if (running) { render(null, 'در حال محاسبه…'); return; }
    running = true; render(null, 'در حال آماده‌سازی…');
    try { const sg = sigNow(), r = await scan(t => render(null, t)); last = r; lastSig = sg; render(r); }
    catch (e) { render({ error: String(e && e.message || e) }); }
    finally { running = false; }
  }
  async function openModal() {
    ensureModal();
    $('scan-modal').style.display = 'block'; $('scan-backdrop').style.display = 'block';
    if (running) { render(null, 'در حال محاسبه…'); return; }
    if (last && !last.error && lastSig === sigNow() && Date.now() - last.at < 60000) { render(last); return; }
    await runScan();
  }

  function attach() {
    const mk = (gearId, id) => {
      const g = $(gearId); if (!g || !g.parentElement || $(id)) return;
      const b = document.createElement('button');
      b.id = id;
      b.style.cssText = 'padding:1px 5px;font-size:10px;font-weight:800;cursor:pointer;border-radius:3px;line-height:1.2;background:#21262d;border:1px solid #30363d;color:#58a6ff;margin-left:3px;display:inline-flex;align-items:center;gap:2px';
      b.innerHTML = '🧭 اسکن'; b.title = 'اسکن وضعیت همهٔ تایم‌فریم‌ها (با کلیک اجرا می‌شود)'; b.onclick = openModal;
      g.parentElement.insertBefore(b, g);
    };
    mk('b2-gear', 'b2-scan-btn'); mk('sb-gear', 'sb-scan-btn');
  }
  function init() {
    ensureModal(); attach();
    try { new MutationObserver(() => { if (!$('b2-scan-btn') || !$('sb-scan-btn')) attach(); }).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
  }
  if (document.readyState === 'complete' || document.readyState === 'interactive') init();
  else window.addEventListener('DOMContentLoaded', init);

  window.__BREAKOUT_SCANNER = { run: scan, open: openModal, close: closeModal, getResult: () => last };
})();
