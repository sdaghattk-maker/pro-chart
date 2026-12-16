/* gex-options.js - optional Deribit gamma overlay drawn on the chart (manual toggle, display-only) */
(function () {
  'use strict';
  if (window.GEXOptions) return;
  var API = 'https://www.deribit.com/api/v2/public/';
  var MON = {JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
  var busy = false, on = false, res = null, cur = null, status = '', dirty = true, btn, cv, ctx, lastSig = '';
  var $ = function (id) { return document.getElementById(id); };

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
    var ks = Array.from(new Set(opts.map(function (o) { return o.k; }))).sort(function (a, b) { return a - b; });
    var xs = ks, ys = ks.map(function (S) { return gexAt(S, opts); });
    var iS = 0, iV = 0;
    ys.forEach(function (v, i) { if (v > ys[iS]) iS = i; if (v < ys[iV]) iV = i; });
    var cr = [];
    for (var j = 1; j < xs.length; j++) {
      if (ys[j - 1] * ys[j] < 0 || (ys[j - 1] === 0 && ys[j] !== 0)) {
        cr.push(xs[j - 1] - ys[j - 1] * (xs[j] - xs[j - 1]) / (ys[j] - ys[j - 1]));
      }
    }
    var lo = Math.min(xs[iS], xs[iV]), hi = Math.max(xs[iS], xs[iV]);
    var pool = cr.filter(function (x) { return x >= lo && x <= hi; });
    if (!pool.length) pool = cr;
    var flip = null, best = 1e18;
    pool.forEach(function (x) { if (Math.abs(x - spot) < best) { best = Math.abs(x - spot); flip = x; } });
    var byK = {};
    opts.forEach(function (o) {
      byK[o.k] = (byK[o.k] || 0) + o.sign * gammaAt(spot, o) * o.oi * spot * spot * 0.01;
    });
    var p1 = null, n1 = null;
    Object.keys(byK).forEach(function (k) {
      if (byK[k] > 0 && (p1 === null || byK[k] > byK[p1])) p1 = k;
      if (byK[k] < 0 && (n1 === null || byK[k] < byK[n1])) n1 = k;
    });
    var minExp = Date.now() + 4 * 86400000;
    var exps = Array.from(new Set(opts.map(function (o) { return o.exp; }))).sort(function (a, b) { return a - b; });
    var mpExp = exps.filter(function (e) { return e >= minExp; })[0] || exps[exps.length - 1];
    var near = opts.filter(function (o) { return o.exp === mpExp; });
    var nks = Array.from(new Set(near.map(function (o) { return o.k; }))).sort(function (a, b) { return a - b; });
    var mp = null, mpv = 1e30;
    nks.forEach(function (K) {
      var p = 0;
      near.forEach(function (o) { p += o.oi * (o.call ? Math.max(0, K - o.k) : Math.max(0, o.k - K)); });
      if (p < mpv) { mpv = p; mp = K; }
    });
    var net = gexAt(spot, opts);
    var pos = flip != null ? spot >= flip : net >= 0;
    return {xs: xs, ys: ys, flip: flip, p1: p1 === null ? null : +p1, n1: n1 === null ? null : +n1, mp: mp, mpExp: mpExp, net: net, pos: pos, spot: spot, n: opts.length};
  }
  function fmt(x) { return x == null ? '-' : Math.round(x).toLocaleString('en-US'); }
  function curSym() {
    try { var s = String(typeof sym !== 'undefined' ? sym : '').toUpperCase(); return s.indexOf('BTC') === 0 ? 'BTC' : s.indexOf('ETH') === 0 ? 'ETH' : null; } catch (e) { return null; }
  }
  function setOn(v) {
    on = v; btn.classList.toggle('on', v);
    if (!v) { res = null; status = ''; cur = null; }
    dirty = true;
  }
  function run() {
    if (busy) return;
    var c = curSym();
    if (!c) { setOn(true); status = 'سطوح گاما فقط برای BTC و ETH در دسترس است'; return; }
    busy = true; setOn(true); status = 'در حال دریافت از Deribit...'; cur = c;
    Promise.all([
      fetch(API + 'get_book_summary_by_currency?currency=' + c + '&kind=option').then(function (r) { return r.json(); }),
      fetch(API + 'get_index_price?index_name=' + c.toLowerCase() + '_usd').then(function (r) { return r.json(); })
    ]).then(function (r) {
      var spot = r[1].result && r[1].result.index_price, opts = parse(r[0].result || []);
      if (!spot || !opts.length) throw new Error('داده‌ای دریافت نشد');
      if (!on) return;
      res = analyze(opts, spot);
      status = ''; btn.title = 'سطوح گاما Deribit | ' + c + ' | ' + (res.pos ? 'گامای مثبت' : 'گامای منفی') + ' | قراردادها ' + res.n + ' | OI تا ۸ ساعت تأخیر | Max Pain انقضای ' + new Date(res.mpExp).toISOString().slice(0, 10);
    }).catch(function (e) {
      if (on) { res = null; status = 'خطا: ' + (e && e.message || e) + ' (اگر Failed to fetch است، CORS مانع شده)'; }
    }).then(function () { busy = false; dirty = true; });
  }
  function toggle() { if (on) setOn(false); else run(); }

  function resize() {
    var mw = $('mw'), dpr = window.devicePixelRatio || 1, w = mw.clientWidth, h = mw.clientHeight;
    if (cv.__w !== w || cv.__h !== h || cv.__d !== dpr) {
      cv.__w = w; cv.__h = h; cv.__d = dpr;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function label(t, x, y, col, al) {
    ctx.font = 'bold 11px sans-serif'; ctx.textAlign = al || 'left'; ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(19,23,34,.9)'; ctx.strokeText(t, x, y); ctx.fillStyle = col; ctx.fillText(t, x, y);
  }
  function draw() {
    resize(); ctx.clearRect(0, 0, cv.__w, cv.__h);
    if (!on) return;
    var pw = 72; try { pw = chart.priceScale('right').width() || 72; } catch (e) {}
    var W = cv.__w - pw, H = cv.__h;
    if (status) label(status, 8, 78, res ? '#d1d4dc' : '#ffb74d', 'left');
    if (!res) return;
    var Y = function (p) { var y = cs.priceToCoordinate(p); return (y == null || !isFinite(y)) ? null : y; };
    var regTxt = res.pos ? '  ·  گامای مثبت' : '  ·  گامای منفی';
    var lv = [[res.flip, '#ffd600', 'F  Gamma Flip', [6, 3], 1.6, regTxt], [res.p1, '#26a69a', 'P1  Positive peak', [2, 4], 1.2, ''],
              [res.n1, '#ef5350', 'N1  Negative peak', [2, 4], 1.2, ''], [res.mp, '#ab47bc', 'Max Pain ' + new Date(res.mpExp).toISOString().slice(5, 10), [2, 4], 1.2, '']];
    lv.forEach(function (l) {
      if (l[0] == null) return; var y = Y(l[0]); if (y == null || y < 0 || y > H) return;
      ctx.strokeStyle = l[1]; ctx.lineWidth = l[4]; ctx.setLineDash(l[3]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); ctx.setLineDash([]);
      label(l[2] + '  ' + fmt(l[0]) + l[5], 8, y - 4, l[1], 'left');
    });
    var x0 = W - 100, amp = 88, ym = 0, pts = [];
    res.xs.forEach(function (p, i) { if (p >= res.spot * 0.65 && p <= res.spot * 1.35) ym = Math.max(ym, Math.abs(res.ys[i])); });
    ym = ym || Math.max.apply(null, res.ys.map(Math.abs)) || 1;
    res.xs.forEach(function (p, i) {
      var y = Y(p); if (y == null) return;
      var v = Math.max(-1.15, Math.min(1.15, res.ys[i] / ym));
      pts.push([x0 + v * amp, y]);
    });
    if (pts.length > 1) {
      [['rgba(38,166,154,.35)', x0, W], ['rgba(239,83,80,.35)', 0, x0]].forEach(function (z) {
        ctx.save(); ctx.beginPath(); ctx.rect(z[1], 0, z[2] - z[1], H); ctx.clip();
        ctx.beginPath(); ctx.moveTo(x0, pts[0][1]); pts.forEach(function (q) { ctx.lineTo(q[0], q[1]); });
        ctx.lineTo(x0, pts[pts.length - 1][1]); ctx.closePath(); ctx.fillStyle = z[0]; ctx.fill(); ctx.restore();
      });
      ctx.strokeStyle = '#555'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, pts[0][1]); ctx.lineTo(x0, pts[pts.length - 1][1]); ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.beginPath();
      pts.forEach(function (q, i) { i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.stroke();
      var yf = res.flip != null ? Y(res.flip) : null;
      if (yf != null) {
        ctx.beginPath(); ctx.arc(x0, yf, 6, 0, 7); ctx.fillStyle = '#ffd600'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
        label('F', x0 + 10, yf - 8, '#ffd600', 'left');
        label('GEX +', x0 + 42, yf - 26, '#26a69a', 'center'); label('GEX −', x0 - 42, yf + 30, '#ef5350', 'center');
      }
    }
  }
  function sig() {
    try {
      var r = chart.timeScale().getVisibleLogicalRange(), p = res ? res.spot : 1;
      return [r && r.from.toFixed(2), r && r.to.toFixed(2), cs.priceToCoordinate(p), cs.priceToCoordinate(p * 1.01), $('mw').clientWidth, $('mw').clientHeight].join('|');
    } catch (e) { return ''; }
  }
  function tick() {
    try {
      if (on) {
        var c = curSym();
        if (res && c && cur && c !== cur) setOn(false);
        var s = sig();
        if (dirty || s !== lastSig) { lastSig = s; dirty = false; draw(); }
      } else if (dirty) { dirty = false; draw(); }
    } catch (e) { console.error('GEX:', e); }
    requestAnimationFrame(tick);
  }
  function place() {
    var tools = $('tools');
    if (tools && btn && btn.parentNode !== tools) tools.insertBefore(btn, tools.firstChild);
  }
  function ready() { try { return typeof chart !== 'undefined' && chart && typeof cs !== 'undefined' && cs && $('mw') && $('tools'); } catch (e) { return false; } }
  function mount() {
    if (!ready()) { setTimeout(mount, 300); return; }
    cv = document.createElement('canvas'); cv.id = 'gexCanvas';
    cv.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:6';
    $('mw').appendChild(cv); ctx = cv.getContext('2d');
    btn = document.createElement('button');
    btn.id = 'gexBtn'; btn.textContent = 'G'; btn.title = 'سطوح گاما Deribit (روشن/خاموش روی چارت)'; btn.style.fontWeight = 'bold';
    btn.onclick = toggle;
    place(); new MutationObserver(place).observe($('tools'), {childList: true});
    requestAnimationFrame(tick);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.GEXOptions = {toggle: toggle, last: function () { return res; }, isOn: function () { return on; }};
})();
