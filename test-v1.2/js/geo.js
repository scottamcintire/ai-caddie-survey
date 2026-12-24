/* AI Caddie Survey - geographic helpers (no drawing). Browser: window.SVGeo; Node: module.exports.
   Plane: local east/north metres about an origin, the same equirectangular conversion and Earth radius as the
   playing engine (engine/core/geo.js, production V2.x). Stored geometry is always WGS84 [lon, lat]. */
(function (root) {
  'use strict';
  var R = 6371008.8, DEG = Math.PI / 180, YD = 0.9144;

  function Plane(lon0, lat0) { this.lon0 = lon0; this.lat0 = lat0; this.k = Math.cos(lat0 * DEG); }
  Plane.prototype.fwd = function (p) { return [(p[0] - this.lon0) * DEG * R * this.k, (p[1] - this.lat0) * DEG * R]; };
  Plane.prototype.inv = function (q) { return [this.lon0 + q[0] / (R * this.k) / DEG, this.lat0 + q[1] / R / DEG]; };

  function d2(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  /* distance in metres between two [lon,lat] (engine method: equirectangular about the first point) */
  function distLL(a, b) { var P = new Plane(a[0], a[1]); return d2([0, 0], P.fwd(b)); }

  function segDist(p, a, b) {
    var ax = b[0] - a[0], ay = b[1] - a[1], L = ax * ax + ay * ay;
    var t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ax + (p[1] - a[1]) * ay) / L)) : 0;
    return Math.hypot(p[0] - a[0] - t * ax, p[1] - a[1] - t * ay);
  }
  function lineDist(p, L) { var m = Infinity; for (var i = 0; i < L.length - 1; i++) m = Math.min(m, segDist(p, L[i], L[i + 1])); return L.length === 1 ? d2(p, L[0]) : m; }
  function inRing(p, r) {
    var c = false;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (((r[i][1] > p[1]) !== (r[j][1] > p[1])) && (p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0])) c = !c;
    }
    return c;
  }
  /* geometry in plane metres: {type, coordinates} with [e,n] */
  function toPlane(P, g) {
    function m(c, depth) { return depth === 0 ? P.fwd(c) : c.map(function (x) { return m(x, depth - 1); }); }
    var depth = { Point: 0, LineString: 1, Polygon: 2, MultiPolygon: 3 }[g.type];
    return { type: g.type, coordinates: m(g.coordinates, depth) };
  }
  function fromPlane(P, g) {
    function m(c, depth) { return depth === 0 ? round7(P.inv(c)) : c.map(function (x) { return m(x, depth - 1); }); }
    var depth = { Point: 0, LineString: 1, Polygon: 2, MultiPolygon: 3 }[g.type];
    return { type: g.type, coordinates: m(g.coordinates, depth) };
  }
  function round7(c) { return [Math.round(c[0] * 1e7) / 1e7, Math.round(c[1] * 1e7) / 1e7]; }
  /* distance from plane point p to plane geometry g (0 inside a polygon) */
  function geomDist(p, g) {
    var c = g.coordinates;
    if (g.type === 'Point') return d2(p, c);
    if (g.type === 'LineString') return lineDist(p, c);
    var polys = g.type === 'Polygon' ? [c] : c, best = Infinity;
    polys.forEach(function (poly) {
      if (inRing(p, poly[0]) && !poly.slice(1).some(function (h) { return inRing(p, h); })) best = 0;
      poly.forEach(function (r) { best = Math.min(best, lineDist(p, r)); });
    });
    return best;
  }
  function edgeDist(p, g) {  // like geomDist but to the outline even when inside
    if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') return geomDist(p, g);
    var polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates, best = Infinity;
    polys.forEach(function (poly) { poly.forEach(function (r) { best = Math.min(best, lineDist(p, r)); }); });
    return best;
  }
  function vertices(g) {
    var c = g.coordinates;
    if (g.type === 'Point') return [c];
    if (g.type === 'LineString') return c;
    if (g.type === 'Polygon') return [].concat.apply([], c);
    return [].concat.apply([], [].concat.apply([], c));
  }
  function bbox(pts) {
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    pts.forEach(function (p) { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); });
    return b;
  }
  function area(r) { var s = 0; for (var i = 0; i < r.length - 1; i++) s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return Math.abs(s) / 2; }
  function centroid(g) {
    var v = vertices(g), b = bbox(v);
    if (g.type === 'Polygon') {
      var o = g.coordinates[0][0], P = g.coordinates[0].map(function (q) { return [q[0] - o[0], q[1] - o[1]]; }), a = 0, cx = 0, cy = 0;   // from the first corner: raw degrees lose metres to rounding
      for (var i = 0; i < P.length - 1; i++) { var cr = P[i][0] * P[i + 1][1] - P[i + 1][0] * P[i][1]; a += cr; cx += (P[i][0] + P[i + 1][0]) * cr; cy += (P[i][1] + P[i + 1][1]) * cr; }
      if (Math.abs(a) > 1e-12) return [o[0] + cx / (3 * a), o[1] + cy / (3 * a)];
    }
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  }
  function segCross(a, b, c, d) {
    function o(p, q, r) { var v = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); return Math.abs(v) < 1e-12 ? 0 : (v > 0 ? 1 : -1); }
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  }
  /* self-intersections of a closed ring (first == last) or of an open line */
  function selfIntersections(r, closed) {
    var n = r.length - 1, hits = [];
    for (var i = 0; i < n; i++) for (var j = i + 2; j < n; j++) {
      if (closed && i === 0 && j === n - 1) continue;
      if (segCross(r[i], r[i + 1], r[j], r[j + 1])) hits.push([i, j]);
    }
    return hits;
  }
  /* symmetric vertex-to-outline distance between two plane geometries (max and mean, metres) */
  function displacement(ga, gb) {
    var va = vertices(ga), vb = vertices(gb), mx = 0, sum = 0, n = 0;
    va.forEach(function (p) { var d = edgeDist(p, gb); mx = Math.max(mx, d); sum += d; n++; });
    vb.forEach(function (p) { var d = edgeDist(p, ga); mx = Math.max(mx, d); sum += d; n++; });
    if (ga.type === 'Point' && gb.type === 'Point') { var dd = d2(ga.coordinates, gb.coordinates); return { max: dd, mean: dd }; }
    return { max: mx, mean: n ? sum / n : 0 };
  }
  /* Replace the part of closed ring `ring` between the vertices nearest the ends of open line `part`
     with `part` (plane metres). Of the two possible arcs, the one lying closer to `part` is replaced. */
  function spliceRing(ring, part) {
    var n = ring.length - 1, a = 0, b = 0, da = Infinity, db = Infinity;
    for (var i = 0; i < n; i++) {
      var x = d2(ring[i], part[0]), y = d2(ring[i], part[part.length - 1]);
      if (x < da) { da = x; a = i; } if (y < db) { db = y; b = i; }
    }
    if (a === b) return null;
    function arc(s, e) { var o = [], i = s; while (true) { o.push(ring[i]); if (i === e) break; i = (i + 1) % n; } return o; }
    var fwd = arc(a, b), back = arc(b, a);  // fwd: a->b ; back: b->a
    function closeness(path) { var s = 0; path.forEach(function (p) { s += lineDist(p, part); }); return s / path.length; }
    var out;
    if (closeness(fwd) <= closeness(back)) out = part.concat(back.slice(1, -1));      // replace a..b by part
    else out = part.slice().reverse().concat(fwd.slice(1, -1));                        // replace b..a by part (reversed)
    out.push(out[0]);
    return out;
  }
  /* Remove small knots (a crossing between segments at most maxSpan apart) from an open list of points.
     Returns the indices kept. Used only on request, before closing a noisy trace; raw readings are untouched. */
  function untangle(pts, closed, maxSpan) {
    var keep = pts.map(function (_, i) { return i; }), guard = 0;
    while (guard++ < 200) {
      var r = keep.map(function (i) { return pts[i]; }); if (closed) r = r.concat([r[0]]);
      var hits = selfIntersections(r, closed), h = null;
      for (var k = 0; k < hits.length; k++) {
        var i = hits[k][0], j = hits[k][1], n = r.length - 1;
        if (j - i <= maxSpan) { h = [i + 1, j]; break; }
        if (closed && n - (j - i) <= maxSpan) { h = [j + 1, n, 0, i]; break; }   // knot across the closing point
      }
      if (!h) return { keep: keep, crossings: hits.length };
      if (h.length === 2) keep.splice(h[0], h[1] - h[0] + 1);
      else { keep = keep.slice(h[3] + 1, h[0]); }
      if (keep.length < 3) return { keep: keep, crossings: -1 };
    }
    return { keep: keep, crossings: -1 };
  }
  /* two closed rings (plane metres): do they overlap, and how far apart are their outlines (0 when they overlap) */
  function ringsOverlap(a, b) {
    for (var i = 0; i < a.length - 1; i++) for (var j = 0; j < b.length - 1; j++) if (segCross(a[i], a[i + 1], b[j], b[j + 1])) return true;
    return inRing(a[0], b) || inRing(b[0], a);
  }
  function ringGap(a, b) {
    if (ringsOverlap(a, b)) return 0;
    return Math.min.apply(null, a.map(function (p) { return lineDist(p, b); }).concat(b.map(function (p) { return lineDist(p, a); })));
  }
  function fmtDist(m) { return (m < 10 ? m.toFixed(1) : Math.round(m)) + ' m (' + Math.round(m / YD) + ' yd)'; }

  var api = { R: R, DEG: DEG, YD: YD, Plane: Plane, dist: d2, distLL: distLL, segDist: segDist, lineDist: lineDist, inRing: inRing,
    toPlane: toPlane, fromPlane: fromPlane, geomDist: geomDist, edgeDist: edgeDist, vertices: vertices, bbox: bbox, area: area,
    centroid: centroid, selfIntersections: selfIntersections, displacement: displacement, spliceRing: spliceRing, untangle: untangle, ringsOverlap: ringsOverlap, ringGap: ringGap, round7: round7, fmtDist: fmtDist };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SVGeo = api;
})(this);
