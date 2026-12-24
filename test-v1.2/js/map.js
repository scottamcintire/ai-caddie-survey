/* AI Caddie Survey - canvas map. The view (centre, scale, rotation) only changes how geometry is drawn;
   stored geometry is WGS84 and is never derived from screen pixels except through the exact inverse below.
   window.SVMap */
(function (root) {
  'use strict';
  var G = root.SVGeo;

  var STYLE = {
    green: ['#2e7d32', 'rgba(76,175,80,0.30)'], bunker: ['#c8a95a', 'rgba(240,220,160,0.45)'], water: ['#1565c0', 'rgba(66,133,244,0.35)'],
    fairway: ['#7cb342', 'rgba(124,179,66,0.18)'], tee: ['#00897b', 'rgba(0,137,123,0.30)'], centerline: ['#ffffff', null],
    path: ['#9e9e9e', null], tree_line: ['#66bb6a', null], cleared_area: ['#a1887f', 'rgba(161,136,127,0.25)'], penalty: ['#ef5350', null], pin: ['#e53935', null], other: ['#ffffff', 'rgba(255,255,255,0.15)']
  };
  // proposal styles: colour + dash + badge letter (never colour alone)
  var PSTYLE = {
    field: { stroke: '#ff9100', dash: [], badge: 'F', width: 3 },
    desktop: { stroke: '#d500f9', dash: [8, 5], badge: 'D', width: 3 },
    approved: { stroke: '#00e676', dash: [], badge: '✓', width: 4 },
    review: { stroke: '#ff1744', dash: [2, 4], badge: '!', width: 4 },
    partial: { stroke: '#ff9100', dash: [3, 3], badge: 'P', width: 3 }
  };

  /* One symbol set for the map, the pictures and the words (Key). Yellow = place to look, white = the old outline a checklist
     item is about, blue = you, orange = captured now, cyan = surveyed and in the map, green = approved. */
  var CAPTURE = '#ff9100', LOOK = '#ffcc33', PICK = '#ffffff';

  function MapView(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d');
    this.plane = null; this.cx = 0; this.cy = 0; this.scale = 1; this.rot = 0; this.dpr = 1; this.W = 1; this.H = 1;
    this.layers = { imagery: true, production: true, proposed: true, approved: true, gps: true, accuracy: true, labels: true, estimates: true, targets: true };
    this.data = { features: [], proposals: [], selected: null, gps: null, trace: null, measure: null, edit: null, candidate: null, estimates: [], target: null, highlight: [], nav: null, image: null, imageAffine: null, images: [] };
    this.insetB = 0; this.onUser = null;   // insetB: px kept free at the bottom for buttons; onUser: the person moved the map
    this.onTap = null; this.onVertexDrag = null; this.onChange = null;
    this._ptrs = {}; this._bind(); this.resize();
  }
  MapView.prototype.setPlane = function (origin) { this.plane = new G.Plane(origin[0], origin[1]); };
  MapView.prototype.resize = function () {
    var r = this.c.getBoundingClientRect(); this.dpr = root.devicePixelRatio || 1;
    this.W = Math.max(1, r.width); this.H = Math.max(1, r.height);
    this.c.width = Math.round(this.W * this.dpr); this.c.height = Math.round(this.H * this.dpr);
    this.draw();
  };
  /* plane metres -> screen css px */
  MapView.prototype.toScreen = function (q) {
    var dx = q[0] - this.cx, dy = q[1] - this.cy, c = Math.cos(this.rot), s = Math.sin(this.rot);
    return [this.W / 2 + (dx * c - dy * s) * this.scale, this.H / 2 - (dx * s + dy * c) * this.scale];
  };
  MapView.prototype.toPlane = function (px) {
    var x = (px[0] - this.W / 2) / this.scale, y = -(px[1] - this.H / 2) / this.scale, c = Math.cos(this.rot), s = Math.sin(this.rot);
    return [this.cx + x * c + y * s, this.cy - x * s + y * c];
  };
  MapView.prototype.llToScreen = function (ll) { return this.toScreen(this.plane.fwd(ll)); };
  MapView.prototype.screenToLL = function (px) { return this.plane.inv(this.toPlane(px)); };
  MapView.prototype.setRotationDeg = function (deg) { this.rot = deg * Math.PI / 180; this.draw(); };
  MapView.prototype.fit = function (lls, pad) {
    if (!lls.length) return;
    var self = this, P = lls.map(function (ll) { return self.plane.fwd(ll); });
    var c = Math.cos(this.rot), s = Math.sin(this.rot);
    var R = P.map(function (q) { return [q[0] * c - q[1] * s, q[0] * s + q[1] * c]; }), b = G.bbox(R);
    pad = pad || 24; if (this.W < 4 * pad || this.H < 4 * pad) this.resize();
    this.scale = Math.max(0.05, Math.min(80, Math.min((this.W - 2 * pad) / Math.max(10, b[2] - b[0]), (this.H - this.insetB - 2 * pad) / Math.max(10, b[3] - b[1]))) || 1);
    var mx = (b[0] + b[2]) / 2, my = (b[1] + b[3]) / 2 - this.insetB / 2 / this.scale;
    this.cx = mx * c + my * s; this.cy = -mx * s + my * c;
    this.draw();
  };
  MapView.prototype.zoomAt = function (px, f) {
    var before = this.toPlane(px);
    this.scale = Math.max(0.05, Math.min(80, this.scale * f));
    var after = this.toPlane(px);
    this.cx += before[0] - after[0]; this.cy += before[1] - after[1]; this.draw();
  };
  MapView.prototype.panBy = function (dx, dy) {
    var a = this.toPlane([this.W / 2, this.H / 2]), b = this.toPlane([this.W / 2 + dx, this.H / 2 + dy]);
    this.cx -= b[0] - a[0]; this.cy -= b[1] - a[1]; this.draw();
  };
  /* Another equirectangular plane's affine (its own origin) expressed on this map's plane: the shift is exact at the origin and
     under 0.2 m across a course. */
  MapView.prototype.rebase = function (affine, origin) {
    var P = new G.Plane(origin[0], origin[1]), o = this.plane.inv([0, 0]), a = P.fwd(o), b = P.fwd(this.plane.inv([100, 0])), k = (b[0] - a[0]) / 100;
    return affine.map(function (r) { return [r[0] * k, r[1], r[2] + r[0] * a[0] + r[1] * a[1]]; });
  };
  MapView.prototype.centerOn = function (ll) { var q = this.plane.fwd(ll); this.cx = q[0]; this.cy = q[1]; this.draw(); };

  MapView.prototype._bind = function () {
    var self = this, c = this.c, last = null, moved = 0, pinch = null, dragV = null, downAt = 0;
    c.addEventListener('pointerdown', function (e) {
      c.setPointerCapture(e.pointerId); self._ptrs[e.pointerId] = [e.offsetX, e.offsetY];
      var ids = Object.keys(self._ptrs); if (ids.length === 2 && self.onUser) self.onUser();
      if (ids.length === 1) {
        last = [e.offsetX, e.offsetY]; moved = 0; downAt = Date.now();
        dragV = self.data.edit ? self._hitVertex([e.offsetX, e.offsetY]) : null;
      } else if (ids.length === 2) {
        var a = self._ptrs[ids[0]], b = self._ptrs[ids[1]];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; dragV = null; moved = 99;
      }
    });
    c.addEventListener('pointermove', function (e) {
      if (!self._ptrs[e.pointerId]) return;
      self._ptrs[e.pointerId] = [e.offsetX, e.offsetY];
      var ids = Object.keys(self._ptrs);
      if (ids.length === 2 && pinch) {
        var a = self._ptrs[ids[0]], b = self._ptrs[ids[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        self.panBy(m[0] - pinch.m[0], m[1] - pinch.m[1]); self.zoomAt(m, d / pinch.d); pinch = { d: d, m: m };
      } else if (ids.length === 1 && last) {
        var dx = e.offsetX - last[0], dy = e.offsetY - last[1]; moved += Math.abs(dx) + Math.abs(dy);
        if (dragV && self.onVertexDrag) { if (moved > 3) self.onVertexDrag(dragV, self.screenToLL([e.offsetX, e.offsetY])); }
        else { if (moved > 8 && self.onUser) self.onUser(); self.panBy(dx, dy); }
        last = [e.offsetX, e.offsetY];
      }
    });
    function up(e) {
      var wasSingle = Object.keys(self._ptrs).length === 1;
      delete self._ptrs[e.pointerId];
      if (wasSingle && moved < 8 && last && self.onTap && Date.now() - downAt < 800) self.onTap(self.screenToLL([e.offsetX, e.offsetY]), [e.offsetX, e.offsetY], dragV);
      if (!Object.keys(self._ptrs).length) { last = null; pinch = null; dragV = null; if (self.onChange) self.onChange(); }
    }
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', function (e) { e.preventDefault(); if (self.onUser) self.onUser(); self.zoomAt([e.offsetX, e.offsetY], Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  };
  MapView.prototype._hitVertex = function (px) {
    var ed = this.data.edit; if (!ed) return null;
    var best = null, bd = 18, self = this;
    ed.handles.forEach(function (h) { var s = self.llToScreen(h.ll), d = Math.hypot(s[0] - px[0], s[1] - px[1]); if (d < bd) { bd = d; best = h; } });
    return best;
  };

  function rings(g) {
    if (!g) return [];
    if (g.type === 'Polygon') return g.coordinates;
    if (g.type === 'MultiPolygon') return [].concat.apply([], g.coordinates);
    if (g.type === 'LineString') return [g.coordinates];
    return [];
  }
  MapView.prototype._path = function (g) {
    var ctx = this.ctx, self = this;
    ctx.beginPath();
    rings(g).forEach(function (r) {
      r.forEach(function (ll, i) { var p = self.llToScreen(ll); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
      if (g.type !== 'LineString') ctx.closePath();
    });
  };
  MapView.prototype._badge = function (p, txt, col) {
    var ctx = this.ctx; ctx.font = 'bold 12px -apple-system,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, 7); ctx.fill(); ctx.fillStyle = '#000'; ctx.fillText(txt, p[0], p[1] + 0.5);
  };
  MapView.prototype._label = function (txt, x, y, col) {
    var ctx = this.ctx; ctx.font = '600 12px -apple-system,system-ui,sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.strokeText(txt, x, y); ctx.fillStyle = col; ctx.fillText(txt, x, y);
  };
  MapView.prototype._point = function (ll, r, fill, stroke, shape) {
    var ctx = this.ctx, p = this.llToScreen(ll); ctx.beginPath();
    if (shape === 'diamond') { ctx.moveTo(p[0], p[1] - r); ctx.lineTo(p[0] + r, p[1]); ctx.lineTo(p[0], p[1] + r); ctx.lineTo(p[0] - r, p[1]); ctx.closePath(); }
    else if (shape === 'square') ctx.rect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    else ctx.arc(p[0], p[1], r, 0, 7);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
    return p;
  };
  MapView.prototype.draw = function () {
    var ctx = this.ctx, self = this, D = this.data, L = this.layers;
    if (!this.plane) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#16301c'; ctx.fillRect(0, 0, this.W, this.H);
    // imagery: affine [px,py] = A [e,n,1]; screen = S(e,n). Draw with the composed inverse transform.
    if (L.imagery) (D.image && D.imageAffine ? [{ im: D.image, affine: D.imageAffine, alpha: 0.9 }] : []).concat(D.images || []).forEach(function (pic) {
      var A = pic.affine, det = A[0][0] * A[1][1] - A[0][1] * A[1][0];
      var ia = A[1][1] / det, ib = -A[0][1] / det, ic = -A[1][0] / det, id = A[0][0] / det;
      var ie = -(ia * A[0][2] + ib * A[1][2]), iff = -(ic * A[0][2] + id * A[1][2]);       // [e,n] = Ainv [px,py,1]
      var c = Math.cos(self.rot), s = Math.sin(self.rot), k = self.scale;
      // screen x = W/2 + k((e-cx)c - (n-cy)s); y = H/2 - k((e-cx)s + (n-cy)c)
      var sa = k * c, sb = -k * s, se = self.W / 2 - k * (self.cx * c - self.cy * s);
      var sc = -k * s, sd = -k * c, sf = self.H / 2 + k * (self.cx * s + self.cy * c);
      var m11 = sa * ia + sb * ic, m12 = sc * ia + sd * ic, m21 = sa * ib + sb * id, m22 = sc * ib + sd * id;
      var mdx = sa * ie + sb * iff + se, mdy = sc * ie + sd * iff + sf;
      ctx.save(); ctx.setTransform(self.dpr * m11, self.dpr * m12, self.dpr * m21, self.dpr * m22, self.dpr * mdx, self.dpr * mdy);
      ctx.globalAlpha = pic.alpha || 1; ctx.drawImage(pic.im, 0, 0); ctx.restore();
      ctx.setTransform(self.dpr, 0, 0, self.dpr, 0, 0);
    });
    // estimates (never measured): hatched, dotted, labelled; drawn under the features and not selectable
    if (L.estimates) (D.estimates || []).forEach(function (e) {
      ctx.save(); self._path(e.geometry); ctx.fillStyle = 'rgba(161,136,127,0.12)'; ctx.fill(); ctx.setLineDash([2, 5]); ctx.lineWidth = 2; ctx.strokeStyle = '#d7b8a8'; ctx.stroke();
      ctx.clip(); ctx.setLineDash([]); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(215,184,168,0.45)'; ctx.beginPath();
      for (var x = -self.H; x < self.W; x += 14) { ctx.moveTo(x, self.H); ctx.lineTo(x + self.H, 0); } ctx.stroke(); ctx.restore();
      if (L.labels) { var q = self.llToScreen(G.centroid(e.geometry)); self._label('estimate: trees cleared', q[0] - 60, q[1], '#ecd3c6'); }
    });
    if (L.production) D.features.forEach(function (f) {
      var st = STYLE[f.properties['class']] || STYLE.other, g = f.geometry, sel = D.selected === f.properties.id;
      if (f.hidden) return;
      var sv = f.properties.survey; ctx.setLineDash(sv || f.properties.geometry_status === 'verified' ? [] : [6, 4]);
      if (g.type === 'Point') { self._point(g.coordinates, sel ? 9 : 6, st[0], sel ? PICK : '#000', 'square'); }
      else {
        self._path(g);
        if (st[1] && g.type !== 'LineString') { ctx.fillStyle = st[1]; ctx.fill(); }
        var pick = sel || (D.highlight || []).indexOf(f.properties.id) >= 0;   // selected, or what the checklist item is about
        if (pick) { ctx.lineWidth = 7; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke(); }
        ctx.lineWidth = pick || sv ? 4 : 2; ctx.strokeStyle = sv ? '#00e5ff' : pick ? PICK : st[0]; ctx.stroke();
        if (sv && L.labels) { var sp = self.llToScreen(G.vertices(g)[0]); self._badge([sp[0] + 12, sp[1] - 12], 'S', '#00e5ff'); self._label('surveyed ±' + Math.round(sv.accuracy_m) + ' m', sp[0] + 24, sp[1] - 12, '#fff'); }
      }
      ctx.setLineDash([]);
    });
    if (L.proposed || L.approved) D.proposals.forEach(function (p) {
      var ps = PSTYLE[p.style] || PSTYLE.field;
      if (p.style === 'approved' ? !L.approved : !L.proposed) return;
      var g = p.geometry; if (!g) return;
      ctx.setLineDash(ps.dash); ctx.strokeStyle = ps.stroke; ctx.lineWidth = ps.width;
      if (g.type === 'Point') {
        if (p.original && p.original.type === 'Point') { // displacement arrow
          var a = self.llToScreen(p.original.coordinates), b = self.llToScreen(g.coordinates);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
        self._point(g.coordinates, 7, ps.stroke, '#000', 'diamond');
      } else { self._path(g); ctx.stroke(); }
      ctx.setLineDash([]);
      if (L.labels) {
        var cpt = self.llToScreen(g.type === 'Point' ? g.coordinates : G.vertices(g)[0]);
        self._badge([cpt[0] + 12, cpt[1] - 12], ps.badge, ps.stroke);
        if (p.label) { ctx.font = '600 12px -apple-system,system-ui,sans-serif'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.textAlign = 'left'; ctx.strokeText(p.label, cpt[0] + 24, cpt[1] - 12); ctx.fillText(p.label, cpt[0] + 24, cpt[1] - 12); }
      }
    });
    if (D.target && L.targets) { // checklist search area: approximate place to look, never a coordinate of the feature
      var tp = self.llToScreen(D.target.loc), tr = Math.max(14, D.target.radius_m * this.scale);
      ctx.beginPath(); ctx.arc(tp[0], tp[1], tr, 0, 7); ctx.fillStyle = 'rgba(255,204,51,0.14)'; ctx.fill(); ctx.setLineDash([10, 7]); ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.stroke(); ctx.strokeStyle = LOOK; ctx.lineDashOffset = 2; ctx.stroke(); ctx.lineDashOffset = 0; ctx.setLineDash([]);
      if (!D.target.quiet) self._label('Look here (approximate)', Math.max(6, Math.min(this.W - 170, tp[0] - 75)), tp[1] - tr - 12, LOOK);
    }
    if (D.nav) { // straight line from the live position to the place to look
      var n0 = this.llToScreen(D.nav[0]), n1 = this.llToScreen(D.nav[1]); ctx.beginPath(); ctx.moveTo(n0[0], n0[1]); ctx.lineTo(n1[0], n1[1]);
      ctx.lineWidth = 5; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round'; ctx.lineWidth = 2.5; ctx.strokeStyle = '#2979ff'; ctx.stroke(); ctx.lineCap = 'butt'; ctx.setLineDash([]);
    }
    if (D.candidate) { // capture/trace result awaiting confirmation
      ctx.strokeStyle = CAPTURE; ctx.lineWidth = 4; ctx.setLineDash([]);
      if (D.candidate.type === 'Point') self._point(D.candidate.coordinates, 8, CAPTURE, '#000', 'diamond');
      else { self._path(D.candidate); ctx.stroke(); }
    }
    if (D.trace && D.trace.length) {
      ctx.strokeStyle = CAPTURE; ctx.lineWidth = 4; ctx.beginPath();
      D.trace.forEach(function (p, i) { var s = self.llToScreen([p.lon, p.lat]); if (i && !p.brk) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); });
      ctx.stroke(); D.trace.forEach(function (p) { self._point([p.lon, p.lat], 3, CAPTURE, null); });
    }
    if (D.edit) {
      ctx.strokeStyle = '#d500f9'; ctx.lineWidth = 3; ctx.setLineDash([8, 5]); if (D.edit.geometry.type !== 'Point') { self._path(D.edit.geometry); ctx.stroke(); } ctx.setLineDash([]);
      D.edit.handles.forEach(function (h) { self._point(h.ll, h.mid ? 6 : 9, h.mid ? 'rgba(255,255,255,0.6)' : (h === D.edit.active ? '#ffeb3b' : '#d500f9'), '#000', h.mid ? 'circle' : 'square'); });
    }
    if (D.measure && D.measure.length) {
      ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2; ctx.beginPath();
      D.measure.forEach(function (ll, i) { var s = self.llToScreen(ll); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); ctx.stroke();
      D.measure.forEach(function (ll) { self._point(ll, 5, '#ffeb3b', '#000'); });
    }
    if (D.gps && L.gps) {
      var gp = this.llToScreen([D.gps.lon, D.gps.lat]);
      if (D.gps.current && L.accuracy) { ctx.beginPath(); ctx.arc(gp[0], gp[1], Math.max(4, D.gps.acc * this.scale), 0, 7); ctx.fillStyle = 'rgba(41,121,255,0.18)'; ctx.fill(); ctx.strokeStyle = 'rgba(41,121,255,0.8)'; ctx.lineWidth = 1; ctx.stroke(); }
      if (D.gps.current) self._point([D.gps.lon, D.gps.lat], 7, D.gps.sim ? '#ff4081' : '#2979ff', '#fff', D.gps.sim ? 'diamond' : 'circle');
      else { self._point([D.gps.lon, D.gps.lat], 7, null, '#9e9e9e'); ctx.fillStyle = '#ccc'; ctx.font = '11px system-ui'; ctx.textAlign = 'left'; ctx.fillText('stale', gp[0] + 10, gp[1]); }
    }
    if (D.bare) return;   // small pictures: no arrow, no scale
    // north arrow
    ctx.save(); ctx.translate(this.W - 26, 26); ctx.rotate(-this.rot); ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.beginPath(); ctx.arc(0, 0, 15, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(5, 3); ctx.lineTo(-5, 3); ctx.closePath(); ctx.fill();
    ctx.font = 'bold 9px system-ui'; ctx.textAlign = 'center'; ctx.fillText('N', 0, 11); ctx.restore();
    // scale bar
    if (!(this.scale > 0) || !isFinite(this.scale)) return;
    var m = 50; while (m * this.scale > this.W / 3 && m > 1) m /= 2; while (m * this.scale < 40 && m < 1e5) m *= 2;
    var by = this.H - this.insetB; ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(8, by - 26, m * this.scale + 16, 20); ctx.fillStyle = '#fff';
    ctx.fillRect(16, by - 14, m * this.scale, 3); ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.fillText(m + ' m', 16, by - 18);
  };
  root.SVMap = { MapView: MapView, STYLE: STYLE, PSTYLE: PSTYLE };
})(this);
