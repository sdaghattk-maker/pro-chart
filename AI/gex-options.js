
/* gex-options.js - optional Deribit gamma levels panel (manual, display-only) */
(function () {
  'use strict';
  var API = 'https://www.deribit.com/api/v2/public/';
  var MON = {JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
  var busy = false, last = null, panel, cv, info, sel, runBtn;

  function pdf(x) { return Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI); }
  function gammaAt(S, o) {
    var sd = o.v * Math.sqrt(o.t);
    var d1 = (Math.log(S / o.k) + 0.5 * o.v * o.v * o.t) / sd;
    return pdf(d1) / (S * sd);
  }
  function gexAt(S, opts) {
    var s = 0;
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      s += o.sign * gammaAt(S, o) * o.oi * S * S * 0.01;
    }
    return s;
  }
  function parse(rows) {
    var now = Date.now(), out = [], re = /^[A-Z]+-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:\.\d+)?)-([CP])$/;
    rows.forEach(function (r) {
      var m = re.exec(r.instrument_name);
      if (!m || !(r.open_interest > 0) || !(r.mark_iv > 0)) return;
      var exp = Date.UTC(2000 + +m[3], MON[m[2]], +m[1], 8);
      var t = (exp - now) / 31536000000;
      if (t <= 0) return;
      out.push({k: +m[4], sign: m[5] === 'C' ? 1 : -1, oi: r.open_interest, v: r.mark_iv / 100, t: t, exp: exp, call: m[5] === 'C'});
    });
    return out;
  }
  function analyze(opts, spot) {
    var lo = spot * 0.7, hi = spot * 1.3, N = 160, xs = [], ys = [];
    for (var i = 0; i <= N; i++) { var S = lo + (hi - lo) * i / N; xs.push(S); ys.push(gexAt(S, opts)); }
    var flip = null, best = 1e18;
    for (var j = 1; j < xs.length; j++) {
      if (ys[j - 1] === 0 || ys[j - 1] * ys[j] < 0) {
        var x0 = xs[j - 1] - ys[j - 1] * (xs[j] - xs[j - 1]) / (ys[j] - ys[j - 1]);
        if (Math.abs(x0 - spot) < best) { best = Math.abs(x0 - spot); flip = x0; }
      }
    }
    var byK = {};
    opts.forEach(function (o) {
      if (o.k < spot * 0.7 || o.k > spot * 1.3) return;
      byK[o.k] = (byK[o.k] || 0) + o.sign * gammaAt(spot, o) * o.oi * spot * spot * 0.01;
    });
    var p1 = null, n1 = null;
    Object.keys(byK).forEach(function (k) {
      if (p1 === null || byK[k] > byK[p1]) p1 = k;
      if (n1 === null || byK[k] < byK[n1]) n1 = k;
    });
    var nearest = Math.min.apply(null, opts.map(function (o) { return o.exp; }));
    var near = opts.filter(function (o) { return o.exp === nearest; });
    var ks = Array.from(new Set(near.map(function (o) { return o.k; }))).sort(function (a, b) { return a - b; });
    var mp = null, mpv = 1e30;
    ks.forEach(function (K) {
      var p = 0;
      near.forEach(function (o) { p += o.oi * (o.call ? Math.max(0, K - o.k) : Math.max(0, o.k - K)); });
      if (p < mpv) { mpv = p; mp = K; }
    });
    var net = gexAt(spot, opts);
    return {xs: xs, ys: ys, flip: flip, p1: p1 === null ? null : +p1, n1: n1 === null ? null : +n1, mp: mp, mpExp: nearest, net: net, spot: spot, n: opts.length};
  }
  function fmt(x) { return x == null ? '-' : Math.round(x).toLocaleString('en-US'); }

  function draw(r) {
    var c = cv.getContext('2d'), W = cv.width, H = cv.height, pl = 8, pr = 8, pt = 14, pb = 22;
    c.clearRect(0, 0, W, H);
    var xmin = r.xs[0], xmax = r.xs[r.xs.length - 1];
    var ymax = Math.max.apply(null, r.ys.map(Math.abs)) || 1;
    function X(v) { return pl + (v - xmin) / (xmax - xmin) * (W - pl - pr); }
    function Y(v) { return pt + (1 - (v / ymax + 1) / 2) * (H - pt - pb); }
    var y0 = Y(0);
    [['#26a69a55', 0, y0], ['#ef535055', y0, H]].forEach(function (z) {
      c.save(); c.beginPath(); c.rect(0, z[1], W, z[2] - z[1]); c.clip();
      c.beginPath(); c.moveTo(X(r.xs[0]), y0);
      r.xs.forEach(function (x, i) { c.lineTo(X(x), Y(r.ys[i])); });
      c.lineTo(X(xmax), y0); c.closePath(); c.fillStyle = z[0]; c.fill(); c.restore();
    });
    c.strokeStyle = '#666'; c.beginPath(); c.moveTo(pl, y0); c.lineTo(W - pr, y0); c.stroke();
    c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath();
    r.xs.forEach(function (x, i) { i ? c.lineTo(X(x), Y(r.ys[i])) : c.moveTo(X(x), Y(r.ys[i])); });
    c.stroke(); c.lineWidth = 1;
    function vline(v, col, lab, dash) {
      if (v == null || v < xmin || v > xmax) return;
      c.strokeStyle = col; c.fillStyle = col; c.setLineDash(dash); c.beginPath();
      c.moveTo(X(v), pt); c.lineTo(X(v), H - pb); c.stroke(); c.setLineDash([]);
      c.font = '10px sans-serif'; c.textAlign = 'center'; c.fillText(lab, X(v), H - 10);
    }
    vline(r.spot, '#2962ff', 'Spot', [5, 3]);
    vline(r.n1, '#ef5350', 'N1', [2, 3]);
    vline(r.p1, '#26a69a', 'P1', [2, 3]);
    vline(r.mp, '#9c27b0', 'MP', [2, 3]);
    if (r.flip != null) {
      c.beginPath(); c.arc(X(r.flip), y0, 6, 0, 7); c.fillStyle = '#ffd600'; c.fill(); c.strokeStyle = '#000'; c.stroke();
      c.fillStyle = '#ffd600'; c.font = 'bold 12px sans-serif'; c.textAlign = 'center'; c.fillText('F', X(r.flip), y0 - 10);
    }
  }
  function show(r, cur) {
    var reg = r.net >= 0 ? '<b style="color:#26a69a">گامای مثبت</b> (نوسان معمولاً میرا)' : '<b style="color:#ef5350">گامای منفی</b> (حرکت‌ها معمولاً تشدید)';
    var dist = r.flip ? ((r.flip / r.spot - 1) * 100).toFixed(1) + '٪ از قیمت' : '-';
    info.innerHTML = cur + ' | Spot ' + fmt(r.spot) + '<br>وضعیت: ' + reg +
      '<br>F (Gamma Flip): <b>' + fmt(r.flip) + '</b> (' + dist + ')' +
      '<br>P1 (Call Wall): ' + fmt(r.p1) + ' | N1 (Put Wall): ' + fmt(r.n1) +
      '<br>Max Pain (' + new Date(r.mpExp).toISOString().slice(0, 10) + '): ' + fmt(r.mp) +
      '<br><span style="opacity:.7">قراردادها: ' + r.n + ' | OI دریبیت تا ۸ ساعت تأخیر دارد؛ فقط اطلاعاتی.</span>';
    draw(r);
  }
  function run() {
    if (busy) return;
    busy = true; runBtn.disabled = true; info.textContent = 'در حال دریافت از Deribit...';
    var cur = sel.value;
    Promise.all([
      fetch(API + 'get_book_summary_by_currency?currency=' + cur + '&kind=option').then(function (r) { return r.json(); }),
      fetch(API + 'get_index_price?index_name=' + cur.toLowerCase() + '_usd').then(function (r) { return r.json(); })
    ]).then(function (res) {
      var rows = res[0].result || [], spot = res[1].result && res[1].result.index_price;
      if (!spot) throw new Error('index price missing');
      var opts = parse(rows);
      if (!opts.length) throw new Error('no options');
      last = analyze(opts, spot); show(last, cur);
    }).catch(function (e) {
      info.innerHTML = '<span style="color:#ef5350">خطا: ' + (e && e.message || e) + '<br>اگر پیام Failed to fetch است، احتمالاً CORS مرورگر مانع شده و رلهٔ محلی لازم است.</span>';
    }).then(function () { busy = false; runBtn.disabled = false; });
  }
  function build() {
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;top:44px;left:50px;width:min(380px,94vw);z-index:45;background:#1e222d;border:1px solid #363a45;border-radius:8px;box-shadow:0 8px 24px #000a;display:none;padding:8px;direction:rtl;font-size:12px';
    var head = document.createElement('div');
    head.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:6px';
    sel = document.createElement('select');
    sel.innerHTML = '<option>BTC</option><option>ETH</option>';
    runBtn = document.createElement('button'); runBtn.textContent = 'دریافت / به‌روزرسانی'; runBtn.onclick = run;
    var x = document.createElement('button'); x.textContent = '✕'; x.style.marginRight = 'auto';
    x.onclick = function () { panel.style.display = 'none'; btn.classList.remove('on'); };
    head.appendChild(sel); head.appendChild(runBtn); head.appendChild(x);
    cv = document.createElement('canvas'); cv.width = 364; cv.height = 200; cv.style.cssText = 'width:100%;background:#131722;border-radius:4px;direction:ltr';
    info = document.createElement('div'); info.style.cssText = 'margin-top:6px;line-height:1.7';
    info.textContent = 'برای دریافت داده روی «دریافت / به‌روزرسانی» بزنید.';
    panel.appendChild(head); panel.appendChild(cv); panel.appendChild(info);
    document.body.appendChild(panel);
  }
  var btn;
  var tries = 0;
  function mount() {
    var tools = document.getElementById('tools');
    if (!tools && tries++ < 6) { setTimeout(mount, 500); return; }
    build();
    btn = document.createElement('button');
    btn.id = 'gexBtn'; btn.textContent = 'G'; btn.title = 'سطوح گاما (Deribit)'; btn.style.fontWeight = 'bold';
    btn.onclick = function () {
      var open = panel.style.display !== 'block';
      panel.style.display = open ? 'block' : 'none';
      btn.classList.toggle('on', open);
    };
    if (tools) {
      tools.insertBefore(btn, tools.firstChild);
    } else {
      btn.style.cssText += ';position:fixed;top:48px;left:6px;z-index:46;width:34px;height:34px';
      document.body.appendChild(btn);
    }
    console.log('[GEX] button mounted', tools ? 'in #tools' : 'floating');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.GEXOptions = {run: run, last: function () { return last; }, _analyze: analyze, _parse: parse};
})();
