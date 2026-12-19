/* brk-stats-store.js v2 — ذخیرهٔ نتیجهٔ واقعی بک‌تست بریک‌اوت برای نمایش درصد روی چارت.
   هیچ عدد پیش‌فرضی ندارد. باید بعد از backtest-breakouts.js لود شود. */
(function () {
  'use strict';
  const BT = window.__BREAKOUT_BACKTESTER, S = window.__BRK_STATS;
  if (!BT || !S || BT.__storeWrapped) return;
  BT.__storeWrapped = true;
  let lastSeen = null, why = '', lastSaved = '';

  const symNow = () => String((typeof sym !== 'undefined' && sym) || (document.getElementById('sym') && document.getElementById('sym').value) || 'BTCUSDT').toUpperCase();
  const tfNow = () => (typeof tf !== 'undefined' && tf) || (document.getElementById('tf') && document.getElementById('tf').value) || '1m';
  function engKey() {
    const s = (typeof strat !== 'undefined') ? strat : '';
    if (s === 'mtf') return 'mtf';
    if (s === 'b2' && window.__BRK2 && window.__BRK2.cfg) return 'b2_' + window.__BRK2.cfg().mode;
    return '';
  }
  function wilsonHalf(k, n) {
    if (!n) return 0;
    const z = 1.96, p = k / n, d = 1 + z * z / n, m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return (m / d) * 100;
  }

  // نتیجهٔ بدون فیلتر (همان سیگنال‌هایی که روی چارت دیده می‌شود) را از steps بازسازی می‌کند.
  function persist(res) {
    const key = engKey();
    if (!key) { why = 'موتور فعال MTF یا بریک‌اوت ۲ نیست.'; return null; }
    if (!res || res.error || res.aborted || !res.steps) { why = 'نتیجهٔ معتبر بک‌تست موجود نیست.'; return null; }
    if (res.symbol !== symNow() || res.tf !== tfNow()) { why = 'نتیجهٔ بک‌تست برای نماد/تایم‌فریم دیگری است.'; return null; }
    if ((res.failed && res.failed.length) || res.cut) { why = 'دریافت داده کامل نبود (' + ((res.failed || []).join('، ') || 'زمان تمام شد') + '). ذخیره نشد.'; return null; }
    const pre = res.pre || 0, loaded = res.barsCount || 0, n = pre + loaded;
    if (res.steps.length !== n || !res.ms || typeof D === 'undefined' || !D || !D.c || D.c.length < loaded) { why = 'داده‌های چارت با بک‌تست هم‌خوان نیست؛ دوباره محاسبه کنید.'; return null; }
    if (res.ms[n - 1] !== D.ms[loaded - 1] || res.ms[pre] !== D.ms[0]) { why = 'کندل‌های چارت بعد از بک‌تست عوض شده؛ دوباره محاسبه کنید.'; return null; }
    const nan = new Array(pre).fill(NaN);
    const src = { h: nan.concat(D.h.slice(0, loaded)), l: nan.concat(D.l.slice(0, loaded)), c: nan.concat(D.c.slice(0, loaded)) };
    const sim = BT.simulate(src, res.steps, res.evalFrom, res.timeoutBars, null);
    const closed = sim.trades.filter(t => t.closed), N = closed.length;
    if (!N) { why = 'هیچ معامله‌ٔ بسته‌ای در بازه نبود.'; return null; }
    let t1 = 0, t2 = 0, t3 = 0, s0 = 0, up = 0;
    closed.forEach(t => { if (t.stage >= 1) t1++; if (t.stage >= 2) t2++; if (t.stage >= 3) t3++; if (t.stage === 0) s0++; if (t.dir > 0) up++; });
    const pc = x => Math.round(x / N * 1000) / 10;
    const st = { n: N, up: pc(up), t1: pc(t1), t2: pc(t2), t3: pc(t3), sl: pc(s0), ci: Math.round(wilsonHalf(t1, N) * 10) / 10, from: res.t1ms, to: res.t2ms, bars: res.evalBars };
    const sig = JSON.stringify([key, st.n, st.t1, st.t2, st.t3, st.sl, st.up, st.to]);
    if (sig !== lastSaved) { S.set(symNow() + '|' + tfNow() + '|' + key, st); lastSaved = sig; }
    why = '';
    return st;
  }
  BT._persist = persist; BT._why = () => why;

  // هر بار نتیجهٔ جدید بک‌تست (از هر مسیر، از جمله دکمهٔ «محاسبهٔ دوباره») آمد، ذخیره کن
  function poll() {
    const r = BT.getStats && BT.getStats();
    if (r && r !== lastSeen && r.steps) { lastSeen = r; try { persist(r); } catch (e) { why = 'خطا: ' + e.message; } }
  }

  function note() {
    const m = document.getElementById('bt-modal'); if (!m || m.style.display === 'none') return;
    const key = engKey(); if (!key) return;
    let box = document.getElementById('bt-stored');
    if (!box) {
      box = document.createElement('div'); box.id = 'bt-stored';
      box.style.cssText = 'background:#161b22;border:1px solid #21262d;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:10.5px;line-height:1.9;color:#c9d1d9';
      box.innerHTML = '<div id="bt-stored-txt"></div><label style="display:flex;align-items:center;gap:6px;margin-top:4px;color:#8b949e">حداقل تعداد معامله برای نمایش درصد روی چارت (brk-stats-store v2.1): <input id="bt-minn" type="number" min="1" max="1000" step="1" style="width:64px;background:#0d1117;color:#f0f6fc;border:1px solid #30363d;border-radius:4px;padding:2px 4px;direction:ltr"></label>';
      m.insertBefore(box, m.children[1] || null);
      const inp = box.querySelector('#bt-minn'); inp.value = S.minN();
      inp.onchange = () => { S.setMinN(inp.value); inp.value = S.minN(); lastTxt = ''; };
    }
    const st = S.get(symNow() + '|' + tfNow() + '|' + key), mn = S.minN();
    let h;
    if (!st) h = '<b style="color:#e3b341">آمار ذخیره‌شده برای چارت:</b> هنوز ندارد.' + (why ? '<br><span style="color:#f85149">' + why + '</span>' : ' با «محاسبهٔ دوباره» یک اجرای کامل بدهید.');
    else h = '<b style="color:#58a6ff">آمار ذخیره‌شده برای چارت (' + symNow() + ' · ' + tfNow() + '):</b> ' + st.n + ' معامله' +
      (st.n < mn ? ' <span style="color:#f85149">(کمتر از حداقل ' + mn + '؛ روی چارت نمایش داده نمی‌شود)</span>' : ' <span style="color:#3fb950">(روی چارت نمایش داده می‌شود)</span>') +
      '<br>TP1 ' + st.t1 + '٪ (±' + st.ci + ') · TP2 ' + st.t2 + '٪ · TP3 ' + st.t3 + '٪ · بدون TP1 ' + st.sl + '٪ · سهم لانگ ' + st.up + '٪' +
      '<br><span style="color:#8b949e">ذخیره: ' + new Date(st.ts).toLocaleString('fa-IR') + ' · نرخ تاریخی همین بازه است، نه تضمین آینده.</span>' + (why ? '<br><span style="color:#f85149">' + why + '</span>' : '');
    const t = box.querySelector('#bt-stored-txt'); if (t.__h !== h) { t.innerHTML = h; t.__h = h; }
  }
  let lastTxt = '';
  setInterval(() => { try { poll(); note(); } catch (e) {} }, 600);
})();
