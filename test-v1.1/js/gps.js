/* AI Caddie Survey - location sources. RealGPS asks for permission only when start() is called (never on load).
   SimGPS produces clearly marked simulated readings for desktop testing. window.SVGpsSrc */
(function (root) {
  'use strict';
  var G = root.SVGeo;

  function RealGPS(onReading, onState) {
    this.onReading = onReading; this.onState = onState; this.watch = null;
  }
  RealGPS.prototype.start = function () {
    var self = this;
    if (!('geolocation' in navigator)) { this.onState('unavailable', 'This browser has no location service.'); return; }
    if (this.watch !== null) return;
    this.onState('starting', 'Waiting for the first GPS fix…');
    this.watch = navigator.geolocation.watchPosition(function (p) {
      var c = p.coords;
      self.onReading({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, altAcc: c.altitudeAccuracy,
        t: p.timestamp || Date.now(), recv: Date.now(), src: 'gps' });
    }, function (e) {
      if (e.code === 1) { self.stop(); self.onState('denied', 'Location permission was denied. Allow location for this site (Settings › Privacy & Security › Location Services › Safari Websites), then turn GPS on again.'); }
      else if (e.code === 2) self.onState('unavailable', 'Location unavailable right now. Still trying…');
      else self.onState('timeout', 'No GPS fix yet (timed out). Still trying…');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  };
  RealGPS.prototype.stop = function () {
    if (this.watch !== null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
  };
  RealGPS.prototype.active = function () { return this.watch !== null; };

  /* Simulated GPS. Scenarios: stationary, drift, poor, stale, interrupt, walk (follows a path), jump. */
  function SimGPS(onReading, onState) {
    this.onReading = onReading; this.onState = onState; this.timer = null;
    this.rateMs = 1000; this.scenario = 'stationary'; this.pos = null; this.path = null; this.walkM = 0;
    this.seed = 12345; this.tick = 0; this.speed = 1.2;
  }
  SimGPS.prototype.rand = function () { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed / 0x7fffffff; };
  SimGPS.prototype.gauss = function () { var u = Math.max(1e-9, this.rand()), v = this.rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  SimGPS.prototype.setPosition = function (ll) { this.pos = ll.slice(); this.walkM = 0; };
  SimGPS.prototype.setPath = function (lls) { this.path = lls && lls.length > 1 ? lls.map(function (p) { return p.slice(); }) : null; this.walkM = 0; };
  SimGPS.prototype.start = function () {
    var self = this;
    if (this.timer) return;
    this.onState('starting', 'Simulated GPS starting');
    this.timer = setInterval(function () { self.emit(); }, this.rateMs);
  };
  SimGPS.prototype.restart = function () { if (this.timer) { clearInterval(this.timer); this.timer = null; this.start(); } };
  SimGPS.prototype.stop = function () { if (this.timer) clearInterval(this.timer); this.timer = null; };
  SimGPS.prototype.active = function () { return !!this.timer; };
  SimGPS.prototype.truePosition = function () {
    if (this.scenario === 'walk' && this.path) {
      var P = new G.Plane(this.path[0][0], this.path[0][1]), L = this.path.map(function (p) { return P.fwd(p); });
      var total = 0; for (var i = 0; i < L.length - 1; i++) total += G.dist(L[i], L[i + 1]);
      var m = Math.min(this.walkM, total);
      for (var j = 0; j < L.length - 1; j++) {
        var s = G.dist(L[j], L[j + 1]);
        if (m <= s) { var t = s ? m / s : 0; return P.inv([L[j][0] + t * (L[j + 1][0] - L[j][0]), L[j][1] + t * (L[j + 1][1] - L[j][1])]); }
        m -= s;
      }
      return this.path[this.path.length - 1];
    }
    return this.pos;
  };
  SimGPS.prototype.emit = function () {
    this.tick++;
    var now = Date.now(), dt = this.rateMs / 1000, sc = this.scenario;
    if (!this.pos && !this.path) return;
    if (sc === 'interrupt' && (this.tick % 30) >= 15) return;            // 15 readings, then 15 s of nothing
    if (sc === 'walk') this.walkM += this.speed * dt;
    if (sc === 'drift') { var P0 = new G.Plane(this.pos[0], this.pos[1]); this.pos = P0.inv([1.9 * dt, 0.6 * dt]); }   // ~2 m/s: walking while meant to be still
    var p = this.truePosition(), P = new G.Plane(p[0], p[1]);
    var acc = sc === 'poor' ? 10 + 8 * this.rand() : 2.6 + 0.8 * this.rand(), sigma = sc === 'poor' ? 6 : 0.9;
    var e = this.gauss() * sigma, n = this.gauss() * sigma;
    if (sc === 'jump' && this.tick % 7 === 0) { e += 45; n -= 20; }
    var ll = P.inv([e, n]), t = sc === 'stale' ? now - 9000 : now;
    this.onReading({ lat: ll[1], lon: ll[0], acc: Math.round(acc * 10) / 10, alt: 12 + this.gauss() * 3, altAcc: 6, t: t, recv: now, src: 'sim', sim: true });
  };
  root.SVGpsSrc = { RealGPS: RealGPS, SimGPS: SimGPS };
})(this);
