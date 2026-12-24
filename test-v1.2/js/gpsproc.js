/* AI Caddie Survey - GPS reading checks, stationary averaging, trace processing and hole suggestion.
   Pure functions (no timers, no DOM) so they run under Node tests. Browser: window.SVGps.
   A reading: {lat, lon, acc (m, device-reported horizontal), alt?, altAcc?, t (fix time ms), recv (received ms), sim?} */
(function (root) {
  'use strict';
  var G = (typeof module !== 'undefined' && module.exports) ? require('./geo.js') : root.SVGeo;

  var DEFAULTS = {
    tier_green_m: 2, tier_yellow_m: 4, tier_orange_m: 8,  // green <2, yellow 2-<4, orange 4-8, red >8
    stale_s: 5,               // a reading older than this is never shown or used as current
    quick_max_age_s: 3,       // Quick Capture needs a fix at most this old
    avg_duration_s: 12,       // Averaged Capture initial duration
    avg_extend_s: 10,
    avg_reject_acc_m: 15,     // readings worse than this are kept raw but left out of the average
    avg_min_readings: 5,
    trace_min_spacing_m: 2,
    trace_max_acc_m: 10,
    trace_jump_speed_mps: 6,  // faster than a brisk walk -> GPS jump
    trace_gap_s: 10,          // no usable reading for this long -> interruption (segment break)
    suggest_max_acc_m: 8,
    suggest_max_dist_m: 25,   // must be within this of a hole's mapped features
    suggest_margin_m: 20      // and this much closer than any other hole
  };

  function valid(r) {
    return !!r && isFinite(r.lat) && isFinite(r.lon) && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 &&
      !(r.lat === 0 && r.lon === 0) && isFinite(r.acc) && r.acc > 0 && isFinite(r.t);
  }
  function ageS(r, now) { return (now - r.t) / 1000; }
  function fresh(r, now, cfg) { return valid(r) && ageS(r, now) <= (cfg || DEFAULTS).stale_s && ageS(r, now) > -5; }
  function tier(acc, cfg) {
    cfg = cfg || DEFAULTS;
    if (!(acc > 0) || !isFinite(acc)) return 'none';
    return acc < cfg.tier_green_m ? 'green' : acc < cfg.tier_yellow_m ? 'yellow' : acc <= cfg.tier_orange_m ? 'orange' : 'red';
  }
  var TIER_LABEL = { green: 'Best', yellow: 'Good', orange: 'Fair', red: 'Poor', none: 'No fix' };
  var TIER_ORDER = ['green', 'yellow', 'orange', 'red'];
  function worse(t, steps) { var i = TIER_ORDER.indexOf(t); return i < 0 ? t : TIER_ORDER[Math.min(3, i + steps)]; }
  function median(a) { if (!a.length) return NaN; var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  /* Stationary averaging. Every raw reading is reported with a status; only 'used' ones enter the estimate.
     The estimate's uncertainty is NOT divided by sqrt(n): readings from one receiver are correlated. */
  function average(raw, cfg) {
    cfg = cfg || DEFAULTS;
    var status = raw.map(function () { return 'used'; }), seen = {};
    raw.forEach(function (r, i) {
      if (!valid(r)) { status[i] = 'invalid'; return; }
      if (r.recv && (r.recv - r.t) / 1000 > cfg.stale_s) { status[i] = 'stale'; return; }
      var key = r.t + ':' + r.lat + ':' + r.lon;
      if (seen[key]) { status[i] = 'duplicate'; return; }
      seen[key] = 1;
      if (r.acc > cfg.avg_reject_acc_m) status[i] = 'poor_accuracy';
    });
    var idx = raw.map(function (_, i) { return i; }).filter(function (i) { return status[i] === 'used'; });
    if (!idx.length) return { n: 0, status: status, quality: 'red', usable: false, raw_n: raw.length };
    var P = new G.Plane(raw[idx[0]].lon, raw[idx[0]].lat);
    var xy = {}; idx.forEach(function (i) { xy[i] = P.fwd([raw[i].lon, raw[i].lat]); });
    var mx = median(idx.map(function (i) { return xy[i][0]; })), my = median(idx.map(function (i) { return xy[i][1]; }));
    var dev = idx.map(function (i) { return Math.hypot(xy[i][0] - mx, xy[i][1] - my); });
    var medAcc = median(idx.map(function (i) { return raw[i].acc; }));
    var lim = Math.max(5, 2 * medAcc, 3 * 1.4826 * median(dev));
    idx.forEach(function (i, k) { if (dev[k] > lim) status[i] = 'outlier'; });
    idx = idx.filter(function (i) { return status[i] === 'used'; });
    var sw = 0, sx = 0, sy = 0;
    idx.forEach(function (i) { var w = 1 / (raw[i].acc * raw[i].acc); sw += w; sx += w * xy[i][0]; sy += w * xy[i][1]; });
    var ex = sx / sw, ey = sy / sw;
    var spread = Math.sqrt(idx.reduce(function (s, i) { return s + Math.pow(xy[i][0] - ex, 2) + Math.pow(xy[i][1] - ey, 2); }, 0) / idx.length);
    medAcc = median(idx.map(function (i) { return raw[i].acc; }));
    // movement: compare the first and last thirds, and the largest excursion
    var third = Math.max(1, Math.floor(idx.length / 3));
    function mean(list) { var a = 0, b = 0; list.forEach(function (i) { a += xy[i][0]; b += xy[i][1]; }); return [a / list.length, b / list.length]; }
    var drift = idx.length >= 3 ? G.dist(mean(idx.slice(0, third)), mean(idx.slice(-third))) : 0;
    var excursion = Math.max.apply(null, idx.map(function (i) { return Math.hypot(xy[i][0] - ex, xy[i][1] - ey); }));
    var movement = drift > Math.max(3, medAcc) || excursion > Math.max(6, 2.5 * medAcc);
    var q = tier(medAcc, cfg), notes = [];
    if (idx.length < cfg.avg_min_readings) { q = worse(q, 1); notes.push('few usable readings'); }
    if (movement) { q = worse(q, 1); notes.push('movement detected'); }
    if (spread > Math.max(3, medAcc)) { q = worse(q, 1); notes.push('positions scattered'); }
    var ll = P.inv([ex, ey]), alts = idx.filter(function (i) { return isFinite(raw[i].alt) && raw[i].alt !== null; });
    var t0 = raw[idx[0]].t, t1 = raw[idx[idx.length - 1]].t;
    return {
      n: idx.length, raw_n: raw.length, status: status, lon: G.round7(ll)[0], lat: G.round7(ll)[1],
      median_acc_m: round2(medAcc), spread_m: round2(spread), drift_m: round2(drift), movement: movement,
      uncertainty_m: round2(Math.max(medAcc, spread)), duration_s: round2((t1 - t0) / 1000),
      alt_m: alts.length ? round2(median(alts.map(function (i) { return raw[i].alt; }))) : null,
      alt_acc_m: alts.length ? round2(median(alts.map(function (i) { return raw[i].altAcc; }).filter(isFinite))) || null : null,
      quality: q, notes: notes, usable: true,
      rejected: status.reduce(function (o, s) { if (s !== 'used') o[s] = (o[s] || 0) + 1; return o; }, {})
    };
  }
  function round2(x) { return Math.round(x * 100) / 100; }

  /* Trace processing. raw: readings plus markers {mark:'pause'|'resume'|'undo'|'interrupted'}.
     Returns accepted points (with raw index), segment breaks and per-reading statuses. */
  function processTrace(raw, cfg) {
    cfg = cfg || DEFAULTS;
    var pts = [], status = raw.map(function () { return ''; }), breaks = [], jumps = 0, gaps = 0, last = null, P = null, pendingBreak = false;
    raw.forEach(function (r, i) {
      if (r.mark) {
        status[i] = 'mark';
        if (r.mark === 'undo') { var u = pts.pop(); if (u) status[u.ri] = 'undone'; last = pts.length ? pts[pts.length - 1] : null; }
        if (r.mark === 'resume' || r.mark === 'interrupted') pendingBreak = true;
        return;
      }
      if (!valid(r)) { status[i] = 'invalid'; return; }
      if (r.recv && (r.recv - r.t) / 1000 > cfg.stale_s) { status[i] = 'stale'; return; }
      if (r.acc > cfg.trace_max_acc_m) { status[i] = 'poor_accuracy'; return; }
      if (!P) P = new G.Plane(r.lon, r.lat);
      var q = P.fwd([r.lon, r.lat]);
      if (last) {
        var d = G.dist(q, last.q), dt = (r.t - last.t) / 1000;
        if (dt > cfg.trace_gap_s && !pendingBreak) { pendingBreak = true; gaps++; }
        if (!pendingBreak && dt > 0 && d / dt > cfg.trace_jump_speed_mps && d > Math.max(10, 2 * r.acc)) { status[i] = 'jump'; jumps++; return; }
        if (!pendingBreak && d < cfg.trace_min_spacing_m) { status[i] = 'too_close'; return; }
      }
      if (pendingBreak && pts.length) breaks.push(pts.length);
      pendingBreak = false;
      var p = { lon: G.round7([r.lon, r.lat])[0], lat: G.round7([r.lon, r.lat])[1], acc: r.acc, t: r.t, ri: i, q: q };
      pts.push(p); last = p; status[i] = 'point';
    });
    var accs = pts.map(function (p) { return p.acc; });
    return {
      points: pts.map(function (p) { return { lon: p.lon, lat: p.lat, acc: p.acc, t: p.t, ri: p.ri }; }),
      breaks: breaks, status: status, jumps: jumps, gaps: gaps,
      median_acc_m: accs.length ? round2(median(accs)) : null,
      quality: accs.length ? tier(median(accs), cfg) : 'none'
    };
  }

  /* Advisory hole suggestion. holes: [{hole, geoms:[plane geometry]}] in plane P. Returns null unless confident. */
  function suggestHole(r, now, P, holes, cfg) {
    cfg = cfg || DEFAULTS;
    if (!fresh(r, now, cfg)) return { hole: null, reason: 'no current GPS reading' };
    if (r.acc > cfg.suggest_max_acc_m) return { hole: null, reason: 'accuracy too low' };
    var p = P.fwd([r.lon, r.lat]), ranked = holes.map(function (h) {
      return { hole: h.hole, d: Math.min.apply(null, h.geoms.map(function (g) { return G.geomDist(p, g); })) };
    }).sort(function (a, b) { return a.d - b.d; });
    if (!ranked.length || ranked[0].d > cfg.suggest_max_dist_m) return { hole: null, reason: 'not near a mapped hole' };
    if (ranked.length > 1 && ranked[1].d - ranked[0].d < cfg.suggest_margin_m) return { hole: null, reason: 'between holes' };
    return { hole: ranked[0].hole, dist_m: round2(ranked[0].d), next_m: ranked[1] ? round2(ranked[1].d) : null };
  }

  var api = { DEFAULTS: DEFAULTS, valid: valid, ageS: ageS, fresh: fresh, tier: tier, TIER_LABEL: TIER_LABEL, worse: worse,
    median: median, average: average, processTrace: processTrace, suggestHole: suggestHole };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SVGps = api;
})(this);
