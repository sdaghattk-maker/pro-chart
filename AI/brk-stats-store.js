/* brk-stats-store.js — ذخیرهٔ نتیجهٔ واقعی بک‌تست بریک‌اوت برای نمایش درصد روی چارت.
   فقط با نتیجهٔ بک‌تست واقعی پر می‌شود؛ هیچ عدد پیش‌فرضی ندارد. باید بعد از backtest-breakouts.js لود شود. */
(function () {
  'use strict';
  const BT = window.__BREAKOUT_BACKTESTER, S = window.__BRK_STATS;
  if (!BT || !S || BT.__storeWrapped) return;
  const MIN_N = 30;

  function engKey() {
    const s = (typeof strat !== 'undefined') ? strat : '';
    if (s === 'mtf') return 'mtf';
    if (s === 'b2' && window.__BRK2 && window.__BRK2.cfg) return 'b2_' + window.__BRK2.cfg().mode;
    return '';
  }

  function wilsonHalf(k, n) {
    if (!n) return 0;
    const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return (m / d) * 100;
  }

  // نتیجهٔ بدون فیلتر (همان سیگنال‌هایی که روی چارت دیده می‌شود) را از steps بازسازی می‌کند.
  function persist(res, key, symbol, tfk) {
    if (!res || res.error || res.aborted || !res.steps || !key) return null;
    if ((res.failed && res.failed.length) || res.cut) return null;
    const pre = res.pre || 0, loaded = res.barsCount || 0, n = pre + loaded;
    if (res.steps.length !== n || typeof D === 'undefined' || !D || D.c.length < loaded) return null;
    if (res.ms[n - 1] !== D.ms[loaded - 1]) return null;
    const nan = new Array(pre).fill(NaN);
    const src = { h: nan.concat(D.h.slice(0, loaded)), l: nan.concat(D.l.slice(0, loaded)), c: nan.concat(D.c.slice(0, loaded)) };
    const sim = BT._simulate(src, res.steps, res.evalFrom, res.timeoutBars, null);
    const closed = sim.trades.filter(t => t.closed), N = closed.length;
    if (!N) return null;
    let t1 = 0, t2 = 0, t3 = 0, s0 = 0, up = 0;
    closed.forEach(t => { if (t.stage >= 1) t1++; if (t.stage >= 2) t2++; if (t.stage >= 3) t3++; if (t.stage === 0) s0++; if (t.dir > 0) up++; });
    const pc = x => Math.round(x / N * 1000) / 10;
    const st = { n: N, up: pc(up), t1: pc(t1), t2: pc(t2), t3: pc(t3), sl: pc(s0), ci: Math.round(wilsonHalf(t1, N) * 10) / 10,
                 from: res.t1ms, to: res.t2ms, bars: res.evalBars };
    S.set(symbol + '|' + tfk + '|' + key, st);
    return st;
  }

  const origRun = BT.run;
  BT.run = async function (onProgress) {
    const key = engKey(), symbol = String((typeof sym !== 'undefined' && sym) || 'BTCUSDT').toUpperCase(), tfk = (typeof tf !== 'undefined' && tf) || '1m';
    const res = await origRun.apply(this, arguments);
    try { persist(res, key, symbol, tfk); } catch (e) {}
    return res;
  };
  BT.__storeWrapped = true;
  BT._persist = persist;

  // نمایش آمار ذخیره‌شده در پنجرهٔ بک‌تست
  function note() {
    const m = document.getElementById('bt-modal'); if (!m || m.style.display === 'none') return;
    const key = engKey(); if (!key) return;
    const symbol = String((typeof sym !== 'undefined' && sym) || 'BTCUSDT').toUpperCase(), tfk = (typeof tf !== 'undefined' && tf) || '1m';
    const st = S.get(symbol + '|' + tfk + '|' + key);
    let el = document.getElementById('bt-stored');
    const html = !st ? '<b style="color:#e3b341">آمار ذخیره‌شده برای چارت:</b> هنوز ندارد؛ با «محاسبهٔ دوباره» یک اجرای کامل بدهید. تا آن موقع روی چارت فقط فاصلهٔ قیمت دیده می‌شود.'
      : '<b style="color:#58a6ff">آمار ذخیره‌شده برای چارت (' + symbol + ' · ' + tfk + '):</b> ' + st.n + ' معامله' + (st.n < MIN_N ? ' <span style="color:#f85149">(کمتر از ' + MIN_N + '؛ روی چارت نمایش داده نمی‌شود)</span>' : '') +
        '<br>TP1 ' + st.t1 + '٪ (±' + st.ci + ') · TP2 ' + st.t2 + '٪ · TP3 ' + st.t3 + '٪ · بدون TP1 ' + st.sl + '٪ · سهم لانگ ' + st.up + '٪' +
        '<br><span style="color:#8b949e">ذخیره‌شده در ' + new Date(st.ts).toLocaleString('fa-IR') + ' · نرخ تاریخی همین بازه است، نه تضمین آینده.</span>';
    if (el && el.__h === html) return;
    if (!el) { el = document.createElement('div'); el.id = 'bt-stored'; el.style.cssText = 'background:#161b22;border:1px solid #21262d;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:10.5px;line-height:1.9;color:#c9d1d9'; m.insertBefore(el, m.children[1] || null); }
    el.innerHTML = html; el.__h = html;
  }
  setInterval(() => { try { note(); } catch (e) {} }, 700);
})();
