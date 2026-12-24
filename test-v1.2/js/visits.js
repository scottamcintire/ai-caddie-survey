/* AI Caddie Survey - field checklist (visits, targets, progress) and photos. The checklist itself is a private file the
   owner imports once; the app ships without any. Uses the capture functions of app.js; adds no second way to record. */
(function () {
  'use strict';
  if (!window.AICS || !window.AICS.ui || !window.AICS.ui.WALK || !document.getElementById('zoomSeg')) return;   // first opening after an update from 1.0.0 can still run the older app.js once
  var A = window.AICS, U = A.ui, G = window.SVGeo, M = window.SVModel, $ = U.$, esc = U.esc;
  var PLAN = 'aic-survey/plan@1', LS = ((window.SV_CHANNEL || {}).ls || 'aicsurvey_v1:');
  var LABEL = { open: 'To do', started: 'Started', done: 'Completed', unchanged: 'Unchanged', investigate: 'Look again' };
  var CHIP = { open: 'dim', started: 'warn', done: 'ok', unchanged: 'ok', investigate: 'bad' };
  var JPG = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
  var plans = [], realPlans = [], visits = {}, photos = [];

  function planFor(course) { return plans.filter(function (p) { return p.course === course; })[0] || null; }
  function key(p, id) { return p.id + ':' + id; }
  function target(p, id) { return p.targets.filter(function (t) { return t.id === id; })[0]; }
  function targetRecords(p, t) { return A.records.filter(function (r) { return r.status === 'active' && r.target && r.target.plan === p.id && r.target.id === t.id; }); }
  function status(p, t) {
    var v = visits[key(p, t.id)];
    if (v && v.status !== 'open') return v.status;
    return targetRecords(p, t).length ? 'started' : 'open';
  }
  function chip(st) { return '<span class="chip ' + CHIP[st] + '">' + LABEL[st] + '</span>'; }
  function closed(st) { return st === 'done' || st === 'unchanged'; }
  function count(p, n) {
    var ts = p.targets.filter(function (t) { return t.visit === n; }), c = { total: ts.length, done: 0, investigate: 0 };
    ts.forEach(function (t) { var s = status(p, t); if (closed(s)) c.done++; if (s === 'investigate') c.investigate++; });
    return c;
  }
  function pref(k, v) { if (v === undefined) return localStorage.getItem(LS + k); localStorage.setItem(LS + k, v); }

  /* ---------------------------------------------------------------- loading */
  A.hooks.mode = function () {
    return Promise.all([A.extras.all('plans'), A.extras.all('visits'), A.extras.all('photos')]).then(function (r) {
      if (A.mode === 'real') realPlans = r[0];
      plans = r[0].length ? r[0] : realPlans; visits = {};   // simulation practises on the same checklist, with its own progress
      r[1].forEach(function (v) { visits[v.key] = v; }); photos = r[2];
    });
  };
  A.hooks.isPlan = function (o) { return o.schema === PLAN; };
  function planErrors(o) {
    var c = A.index.courses.filter(function (x) { return x.id === o.course; })[0];
    if (!c) return 'it is for a course this app does not have';
    if (!o.id || !(o.rev > 0) || !Array.isArray(o.visits) || !Array.isArray(o.targets) || !o.targets.length) return 'the file is incomplete';
    var seen = {}, bad = o.targets.filter(function (t) {
      var dup = seen[t.id]; seen[t.id] = 1;
      return dup || !t.id || !(t.hole >= 1 && t.hole <= c.holes) || !t.title || !o.visits.some(function (v) { return v.n === t.visit; }) || (t.photo && !JPG.test(t.photo)) ||
        (t.search && !(Array.isArray(t.search.loc) && isFinite(t.search.loc[0]) && isFinite(t.search.loc[1]) && t.search.radius_m > 0));
    });
    if (bad.length) return 'target ' + bad[0].id + ' is not valid';
    var pics = o.aerials || []; if (!Array.isArray(pics)) return 'its aerial photos are not valid';
    return pics.every(function (x) { return JPG.test(x.data) && Array.isArray(x.affine) && x.affine.length === 2 && x.affine.every(function (q) { return q.length === 3 && q.every(isFinite); }) && x.origin.every(isFinite) && x.m_per_px > 0; }) ? null : 'an aerial photo in it is damaged';
  }
  A.hooks.importPlan = function (o) {
    var e = planErrors(o); if (e) return Promise.reject(new Error(e));
    var old = plans.filter(function (p) { return p.id === o.id; })[0];
    if (old && old.rev > o.rev) return Promise.reject(new Error('a newer version of this checklist is already loaded'));
    return A.extras.put('plans', o).then(A.hooks.mode).then(function () {
      A.homeCourse = o.course; pref('lastCourse', o.course); U.renderHome();
      U.toast('Field checklist loaded ✓');
      return 'Field checklist loaded: ' + o.targets.length + ' tasks in ' + o.visits.length + ' visits. Your progress is kept.';
    });
  };

  /* ---------------------------------------------------------------- home and checklist
     One record per task (visits store, key plan:task). Views, order and filters only choose what is listed. */
  function allDone(p) { return p.targets.filter(function (t) { return closed(status(p, t)); }).length; }
  A.hooks.home = function () {
    var p = planFor(A.homeCourse), b = $('btnVisits'); b.hidden = false;
    if (!p) { b.textContent = 'Load a field checklist…'; b.className = 'big visits'; b.onclick = U.pickFile; return; }
    b.className = 'big visits primary';
    b.innerHTML = 'Field checklist<small>' + allDone(p) + ' of ' + p.targets.length + ' tasks done</small>';
    b.onclick = openVisits;
  };
  function ready() {
    return U.loadCourse(A.homeCourse).then(function () {
      if (A.session && A.session.course === A.courseId && !A.session.ended && !!A.session.sim === (A.mode === 'sim')) return;
      return A.store.all('sessions').then(function (ss) {
        var s = ss.filter(function (x) { return x.course === A.courseId; }).sort(function (a, b) { return (a.touched || a.started) < (b.touched || b.started) ? 1 : -1; })[0];
        A.session = s ? Object.assign(s, { ended: null }) : { schema: M.SCHEMA.session, id: M.uid('ses'), course: A.courseId, started: new Date().toISOString(), ended: null, lastHole: 1, sim: A.mode === 'sim', app: A.version };
        return A.store.put('sessions', A.session);
      });
    });
  }
  function openVisits() {
    ready().then(function () {
      if (!planFor(A.courseId)) return;
      renderVisits(); U.show('visit');
    }).catch(function (e) { U.toast('Could not open the checklist: ' + e.message, 5000); });
  }
  function current(p) { var n = +(pref('view:' + p.id) || 0); return p.visits.some(function (v) { return v.n === n; }) ? n : 0; }   // 0 = all visits
  function sorting() { var s = pref('order'); return s === 'priority' || s === 'near' ? s : 'hole'; }
  var RANK = { High: 0, Medium: 1, Low: 2 };
  function away(t) { var r = U.currentReading(); return r ? place(t, r).d : null; }
  function yd(m) { return m > 1609 * 2 ? Math.round(m / 1609) + ' miles' : Math.round(m / G.YD) + ' yd'; }
  function ordered(p) {
    var n = current(p), by = sorting(), l = p.targets.filter(function (t) { return !n || t.visit === n; }), d = {};
    if (by === 'near') l.forEach(function (t) { d[t.id] = away(t); });
    return l.sort(function (a, b) { return (by === 'near' && d[a.id] !== null ? d[a.id] - d[b.id] : by === 'priority' ? RANK[a.priority] - RANK[b.priority] : 0) || a.hole - b.hole || RANK[a.priority] - RANK[b.priority] || (a.id < b.id ? -1 : 1); });
  }
  function filtered(p) {
    var hi = pref('onlyHigh') === '1', hide = pref('hideDone') === '1';
    return ordered(p).filter(function (t) { return (!hi || t.priority === 'High') && (!hide || !closed(status(p, t))); });
  }
  function row(p, t, noHole) {
    var st = status(p, t), r = U.currentReading(), d = r ? away(t) : null;
    return '<button class="item tgt' + (closed(st) ? ' off' : '') + '" data-t="' + esc(t.id) + '"><span class="tid ' + t.priority.toLowerCase() + '">' + esc(t.id) + '</span><span><span class="t">' + esc(t.title) + '</span><span class="s">' + chip(st) + (noHole ? '' : 'Hole ' + t.hole + ' · ') + t.priority + (d !== null ? ' · ' + yd(d) : '') + '</span></span></button>';
  }
  function hereHole() { var r = U.currentReading(); return r ? window.SVGps.suggestHole(r, Date.now(), A.coursePlane, A.holeGeoms, A.cfg).hole : null; }
  function holeOpen(p, h) { return p.targets.filter(function (t) { return t.hole === h && !closed(status(p, t)); }).sort(function (a, b) { return RANK[a.priority] - RANK[b.priority]; }); }
  function left(n) { return n ? n + ' task' + (n > 1 ? 's' : '') + ' left' : 'nothing left to do'; }
  function hereCard(p) {
    if (!A.gps.on) return '<button class="here" data-do="gps">◉ Find the tasks near me<small>Turns GPS on</small></button>';
    var h = hereHole(), n = h && holeOpen(p, h).length;
    return h ? '<button class="here on" data-do="here" data-h="' + h + '">◉ You are on Hole ' + h + '<small>' + left(n) + '</small></button>'
      : '<div class="here">◉ ' + (U.currentReading() ? 'Not on a hole of this course right now' : 'Waiting for GPS…') + '<small>The list works without it</small></div>';
  }
  function seg(name, list, on) { return '<div class="seg" role="group">' + list.map(function (x) { return '<button data-' + name + '="' + x[0] + '"' + (x[0] === on ? ' class="on" aria-pressed="true"' : '') + '>' + x[1] + '</button>'; }).join('') + '</div>'; }
  function renderVisits() {
    var p = planFor(A.courseId), n = current(p), v = p.visits.filter(function (x) { return x.n === n; })[0], by = sorting(), list = filtered(p), base = p.targets.filter(function (t) { return !n || t.visit === n; });
    var done = base.filter(function (t) { return closed(status(p, t)); }).length, again = base.filter(function (t) { return status(p, t) === 'investigate'; }).length, h = null;
    $('visTitle').textContent = p.title;
    $('visBody').innerHTML = '<div class="tabs"><button data-v="0"' + (n ? '' : ' class="on" aria-current="true"') + '>All visits<small>' + allDone(p) + '/' + p.targets.length + '</small></button>' + p.visits.map(function (x) { var k = count(p, x.n); return '<button data-v="' + x.n + '"' + (x.n === n ? ' class="on" aria-current="true"' : '') + '>Visit ' + x.n + '<small>' + k.done + '/' + k.total + '</small></button>'; }).join('') + '</div>' +
      (v ? '<h2 class="vt">' + esc(v.title) + '</h2><p class="vs">' + esc(v.sub) + '</p>' : '') + '<div class="prog"><i style="width:' + Math.round(100 * done / base.length) + '%"></i></div>' +
      '<div id="hereBox">' + hereCard(p) + '</div>' + seg('sort', [['hole', 'By hole'], ['priority', 'Priority'], ['near', 'Nearest']], by) +
      '<div class="flt"><button data-f="onlyHigh" aria-pressed="' + (pref('onlyHigh') === '1') + '">High priority only</button><button data-f="hideDone" aria-pressed="' + (pref('hideDone') === '1') + '">Hide completed</button></div>' +
      '<div class="vrow"><span>' + done + ' of ' + base.length + ' done' + (again ? ', ' + again + ' to look at again' : '') + (list.length < base.length ? ' · showing ' + list.length : '') + '</span></div>' +
      (by === 'near' && !U.currentReading() ? '<div class="warnbox">Nearest needs a live GPS position. Until then the list is by hole.</div>' : '') + '<div class="list">' +
      (list.map(function (t) {
        var g = ''; if (by === 'hole' && t.hole !== h) { h = t.hole; var all = base.filter(function (x) { return x.hole === h; }); g = '<h3 class="hh">Hole ' + h + '<small>' + all.filter(function (x) { return closed(status(p, x)); }).length + ' of ' + all.length + ' done</small></h3>'; }
        return g + row(p, t, by === 'hole');
      }).join('') || '<p class="vs">Nothing to show with these filters.</p>') + '</div>' + (p.before ? '<h3>Before you go</h3><ul class="vn">' + p.before.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + (p.skip ? '<h3>Leave these alone</h3><ul class="vn">' + p.skip.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '');
    if (window.scrollX) window.scrollTo(0, 0);
  }
  $('visBody').addEventListener('click', function (e) {
    var b = e.target.closest('button'), p = planFor(A.courseId); if (!b || !p) return;
    var get = function (k) { return b.getAttribute('data-' + k); }, y = $('visBody').scrollTop;
    if (get('v') !== null) { pref('view:' + p.id, get('v')); renderVisits(); $('visBody').scrollTop = 0; }
    else if (get('sort')) { pref('order', get('sort')); if (get('sort') === 'near' && !A.gps.on) U.startGPS(); renderVisits(); }
    else if (get('f')) { pref(get('f'), pref(get('f')) === '1' ? '0' : '1'); renderVisits(); $('visBody').scrollTop = y; }
    else if (get('do') === 'gps') { U.startGPS(); renderVisits(); }
    else if (get('do') === 'here') holeTasks(+get('h'));
    else if (get('t')) openTarget(p, target(p, get('t')), true);
  });
  $('btnVisBack').onclick = function () { clearTarget(); U.renderHome(); U.show('home'); };
  /* The open tasks of one hole, from the list or while playing it */
  function holeTasks(h) {
    var p = planFor(A.courseId), l = p.targets.filter(function (t) { return t.hole === h; }).sort(function (a, b) { return closed(status(p, a)) - closed(status(p, b)) || RANK[a.priority] - RANK[b.priority]; });
    U.sheet('<h2>Hole ' + h + '</h2><div class="list">' + (l.map(function (t) { return row(p, t, true).replace('data-t=', 'data-a="t" data-t='); }).join('') || '<p>No tasks on this hole.</p>') + '</div>', { t: function (b) { U.closeSheet(); openTarget(p, target(p, b.getAttribute('data-t')), true); } }, { back: { label: 'Back', go: U.closeSheet } });
  }

  /* ---------------------------------------------------------------- where a task is: search area, or the old map features it is about */
  function mapped(t) { var h = A.course.byHole[t.hole]; return (t.features || []).map(function (id) { return h.features.filter(function (f) { return f.properties.id === id; })[0]; }).filter(Boolean); }
  function place(t, r) {
    var me = r && [r.lon, r.lat];
    if (t.search) { var d = me ? G.distLL(me, t.search.loc) : null; return { ll: t.search.loc, d: d, r: t.search.radius_m, inside: d !== null && d <= t.search.radius_m, kind: 'search' }; }
    var best = null, o = me || A.course.byHole[t.hole].origin, P = new G.Plane(o[0], o[1]);
    mapped(t).forEach(function (f) {
      var g = G.toPlane(P, f.geometry), dd = G.geomDist([0, 0], g), c = G.centroid(f.geometry);
      if (f.geometry.type === 'Polygon' && G.area(g.coordinates[0]) > 600) c = f.geometry.coordinates[0].slice().sort(function (a, b) { return Math.hypot.apply(null, P.fwd(a)) - Math.hypot.apply(null, P.fwd(b)); })[0];   // a pond: its nearest bank
      if (!best || (me && dd < best.d)) best = { ll: c, d: dd, r: 5, inside: dd <= 4, kind: 'map', f: f };
    });
    if (best && !me) { best.d = null; best.inside = false; }
    return best || { ll: A.course.byHole[t.hole].origin, d: null, r: 20, inside: false, kind: 'hole' };
  }

  /* ---------------------------------------------------------------- live navigation to one task */
  var nav = { follow: true, level: 'hole', heading: null, anchor: null, course: null }, pics = {}, picFor = null;
  function openTarget(p, t, guide) {
    A.target = { plan: p.id, id: t.id, hole: t.hole };
    U.enterSurvey(t.hole); renderBar(); level('hole'); nav.follow = true; follow(true); U.checkDrafts();
    if (guide && $('sheet').hidden) setTimeout(function () { if (!A.busy && $('sheet').hidden && active()) guideSheet(); }, 80);
  }
  function clearTarget() { A.target = null; if (A.map) { A.map.data.target = null; A.map.data.highlight = []; A.map.data.nav = null; } $('tbar').hidden = true; }
  function active() { var p = A.target && plans.filter(function (x) { return x.id === A.target.plan; })[0]; return p ? { p: p, t: target(p, A.target.id) } : null; }
  function feats(t) { return (t.features || []).map(A.api.findFeature).filter(Boolean); }
  function onHole() { var a = active(); return a && A.hole && A.hole.hole === a.t.hole ? a : null; }
  A.hooks.hole = function () { aerials(); renderBar(); };      // the task's own bar shows only on the task's own hole

  /* Aerial photos come with the private checklist: whole course, this hole, and close-ups where tasks are. Only this hole's are decoded. */
  function aerials() {
    var p = planFor(A.courseId), list = p && !A.course.imagery ? (p.aerials || []).filter(function (x) { return !x.hole || x.hole === A.hole.hole; }) : [], tag = p && p.id + p.rev + ':' + A.hole.hole;
    A.map.data.images = []; if (!list.length) return Promise.resolve();
    if (picFor !== tag) { var keep = pics.course; pics = keep && keep.rev === p.rev ? { course: keep } : {}; picFor = tag; }
    A.mapNote(p.aerial_note || '');
    return Promise.all(list.map(function (x) {
      if (pics[x.name]) return pics[x.name];
      return new Promise(function (res) { var im = new Image(); im.onload = function () { res(pics[x.name] = { im: im, x: x, rev: p.rev }); }; im.onerror = function () { res(null); }; im.src = x.data; });
    })).then(function (l) {
      if (picFor !== tag) return;
      A.map.data.images = l.filter(Boolean).sort(function (a, b) { return b.x.m_per_px - a.x.m_per_px; }).map(function (q) { return { im: q.im, affine: A.map.rebase(q.x.affine, q.x.origin), alpha: 1 }; }); A.map.draw();
    });
  }
  A.hooks.photoNote = function () { var p = A.course && planFor(A.courseId); return p && p.photo_note && p.aerials ? '<p>' + esc(p.photo_note) + ' ' + esc(p.aerial_credit || '') + '</p>' : ''; };

  /* Whole hole, Area, Close-up. Around(): points r metres around a place, so a fit shows that much ground. */
  function around(ll, r) { var P = new G.Plane(ll[0], ll[1]); return [[r, r], [-r, -r], [r, -r], [-r, r]].map(function (q) { return P.inv(q); }); }
  function spots(t) { var pl = place(t, U.currentReading()), v = pl.kind === 'search' ? around(pl.ll, pl.r) : []; if (pl.kind !== 'search') mapped(t).forEach(function (f) { if (f.properties['class'] !== 'tee' || f === pl.f) v = v.concat(G.vertices(f.geometry)); }); return v.length ? v : around(pl.ll, 20); }
  function framePoints(t, how) {
    if (how === 'hole') { var v = []; A.course.byHole[t.hole].features.forEach(function (f) { if (f.properties['class'] !== 'path') v = v.concat(G.vertices(f.geometry)); }); return v.concat(spots(t)); }
    var s = spots(t), c = s.reduce(function (m, q) { return [m[0] + q[0] / s.length, m[1] + q[1] / s.length]; }, [0, 0]);
    return s.concat(around(c, how === 'area' ? 60 : 18));
  }
  function level(how) { var a = onHole(); if (!a) return; nav.follow = false; nav.level = how; renderSeg(); quiet(function () { A.map.fit(framePoints(a.t, how), how === 'hole' ? 34 : 30); }); renderSeg(); }
  function quiet(fn) { var u = A.map.onUser; A.map.onUser = null; try { fn(); } finally { A.map.onUser = u; } }
  function setFollow() { if (!A.gps.on) U.startGPS(); nav.follow = true; follow(true); renderSeg(); }
  /* Keep the person and the place on screen and zoom in as they get closer. Any drag, pinch or zoom button switches it off. */
  function follow(force) {
    var a = onHole(), r = U.currentReading(); if (!a || !nav.follow || A.busy || !r) return;
    var pl = place(a.t, r); if (pl.d === null || pl.d > 1500) return;
    var me = [r.lon, r.lat], pts = pl.d > 150 ? framePoints(a.t, 'hole').concat([me]) : [me].concat(around(pl.ll, Math.max(pl.r, 10))), s = pts.map(function (q) { return A.map.llToScreen(q); });
    var x0 = Math.min.apply(null, s.map(function (q) { return q[0]; })), x1 = Math.max.apply(null, s.map(function (q) { return q[0]; })), y0 = Math.min.apply(null, s.map(function (q) { return q[1]; })), y1 = Math.max.apply(null, s.map(function (q) { return q[1]; }));
    var out = x0 < 30 || y0 < 24 || x1 > A.map.W - 30 || y1 > A.map.H - 60, small = Math.max((x1 - x0) / (A.map.W - 120), (y1 - y0) / (A.map.H - 120)) < 0.6;
    if (force || out || small) quiet(function () { A.map.fit(pts, 60); });
  }
  function onUser() { if (nav.follow || nav.level) { nav.follow = false; nav.level = null; renderSeg(); } }
  function renderSeg() {
    var a = onHole(), el = $('zoomSeg'), on = !!a && !A.busy; el.hidden = !on; A.map.insetB = on ? 54 : 0; $('mapWrap').classList.toggle('seg-on', on);
    if (!A.map.onUser) A.map.onUser = onUser;
    if (on) el.innerHTML = [['hole', 'Whole hole'], ['area', 'Area'], ['close', 'Close-up']].map(function (x) { return '<button data-z="' + x[0] + '"' + (!(nav.follow && A.gps.on) && nav.level === x[0] ? ' class="on"' : '') + '>' + x[1] + '</button>'; }).join('') + '<button data-z="follow"' + (nav.follow && A.gps.on ? ' class="on"' : '') + '>Follow me</button>';
  }
  $('zoomSeg').onclick = function (e) { var b = e.target.closest('[data-z]'); if (!b) return; var z = b.getAttribute('data-z'); if (z === 'follow') setFollow(); else level(z); };

  /* Direction: the phone's compass if the owner allows it, else the way they are walking, else as drawn on the map. */
  function bearing(a, b) { var q = new G.Plane(a[0], a[1]).fwd(b); return (Math.atan2(q[0], q[1]) * 180 / Math.PI + 360) % 360; }
  var compassOn = false;
  function compass() {
    if (compassOn || !window.DeviceOrientationEvent) return;
    var dec = (active() || { p: {} }).p.declination_deg || 0, seen = function (e) {
      var h = typeof e.webkitCompassHeading === 'number' && e.webkitCompassAccuracy !== -1 ? e.webkitCompassHeading : e.absolute && e.alpha !== null ? 360 - e.alpha : null;
      if (h !== null) nav.heading = { deg: (h + dec + 360) % 360, t: Date.now() };
    }, listen = function () { compassOn = true; window.addEventListener('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation', seen); };
    var ask = window.DeviceOrientationEvent.requestPermission;
    if (ask) ask.call(window.DeviceOrientationEvent).then(function (x) { if (x === 'granted') listen(); }).catch(function () {}); else listen();
  }
  A.hooks.reading = function (r) {
    if (!r || !(r.acc <= 15)) return; var me = [r.lon, r.lat];
    if (!nav.anchor || Date.now() - nav.anchor.t > 30000) nav.anchor = { ll: me, t: Date.now() };
    else if (G.distLL(nav.anchor.ll, me) > Math.max(6, r.acc)) { nav.course = { deg: bearing(nav.anchor.ll, me), t: Date.now() }; nav.anchor = { ll: me, t: Date.now() }; }
    if (!$('survey').hidden) { follow(); renderWhere(); }
  };
  A.hooks.gps = function () { if (!A.gps.on) nav.anchor = nav.course = null; if (A.hole && !$('survey').hidden) { renderSeg(); if (onHole()) { renderWhere(); A.map.draw(); } } };   // turned on or off: say so at once
  function side(x, words) { var a = Math.abs(x), s = x > 0 ? 'right' : 'left'; return a < 25 ? words[0] : a < 70 ? words[1] + s : a < 115 ? words[2] + s : a < 155 ? words[3] + s : words[4]; }
  function direction(me, ll) {
    var b = bearing(me, ll), now = Date.now(), h = A.mode !== 'sim' && nav.heading && now - nav.heading.t < 3000 ? nav.heading : null, c = !h && nav.course && now - nav.course.t < 12000 ? nav.course : null, ref = h || c, rel;
    if (ref) { rel = ((b - ref.deg + 540) % 360) - 180; return { turn: rel, text: side(rel, ['Straight ahead', 'Ahead, to your ', 'To your ', 'Behind you, to your ', 'Behind you']), by: h ? 'compass' : 'walking' }; }
    rel = ((b - A.hole.bearing_deg + 540) % 360) - 180;
    return { turn: b - A.map.rot * 180 / Math.PI, text: side(rel, ['Toward the green', 'Toward the green, to the ', 'Across the hole, to the ', 'Back toward the tee, to the ', 'Back toward the tee']), by: 'map' };
  }
  function renderWhere() {
    var a = onHole(), el = $('tbWhere'); A.map.data.nav = null; if (!a || !el) return;
    var r = U.currentReading(), sim = A.mode === 'sim', pl = place(a.t, r), what = pl.kind === 'search' ? 'the search area' : 'the old map position', arrow = '', big, sub, strip = '';
    if (!A.gps.on) { big = 'GPS is off'; sub = 'Use the GPS bar at the top to turn it on'; strip = sim ? 'end' : 'sim'; }
    else if (!r) { big = A.gps.last ? 'GPS lost' : 'Waiting for GPS'; sub = A.gps.last ? 'Last position is old and not used' : 'Stand in the open'; strip = sim ? 'end' : 'sim'; }
    else {
      var acc = (sim ? 'PRACTICE' : 'Live GPS') + ' ±' + Math.round(r.acc) + ' m';
      if (pl.d > 3000) { big = yd(pl.d) + ' away'; sub = acc + '. You are not at the course'; strip = sim ? 'end' : 'sim'; }
      else {
        A.map.data.nav = pl.inside ? null : [[r.lon, r.lat], pl.ll]; strip = sim ? 'end' : '';
        if (pl.inside) { big = 'You are there'; sub = 'Look around<br>' + acc; arrow = '<span class="arr in">◎</span>'; }
        else { var dr = direction([r.lon, r.lat], pl.ll); big = yd(pl.d); sub = dr.text + '<br>' + acc; arrow = '<span class="arr" data-by="' + dr.by + '"><svg viewBox="0 0 40 40" style="transform:rotate(' + Math.round(dr.turn) + 'deg)" aria-hidden="true"><path d="M20 3L33 35 20 27 7 35z" fill="#ffcc33" stroke="#000" stroke-width="1.5"/></svg></span>'; }
      }
    }
    el.className = 'where' + (!A.gps.on || !r ? ' off' : sim ? ' sim' : ''); el.title = 'Distance to ' + what;
    var html = arrow + '<span><b>' + big + '</b><small>' + sub + '</small></span>'; if (el.innerHTML !== html) el.innerHTML = html;
    var st = $('tbStrip'); if (st.getAttribute('data-k') !== strip) { st.setAttribute('data-k', strip); st.innerHTML = strip === 'end' ? '<button data-s="end">Stop practice</button>' : (strip ? '<button data-s="sim">Practice from home</button>' : ''); }
    A.map.draw();
  }
  function renderBar() {
    var a = onHole(), p = A.course && planFor(A.courseId), bar = $('tbar'); $('survey').classList.toggle('nav', !!a);
    if (!A.hole || !p) { bar.hidden = true; return; }
    A.map.data.target = a && a.t.search ? { id: a.t.id, loc: a.t.search.loc, radius_m: a.t.search.radius_m } : null; A.map.data.highlight = a ? a.t.features || [] : []; A.map.data.nav = null;
    bar.hidden = false; bar.classList.toggle('busy', !!A.busy); renderSeg();
    if (!a) {
      var n = holeOpen(p, A.hole.hole).length; bar.className = 'tbar holebar' + (A.busy ? ' busy' : ''); bar.hidden = !n;
      bar.innerHTML = '<button id="tbHole"><b>' + left(n) + ' on Hole ' + A.hole.hole + '</b></button><button id="tbList">Checklist</button>';
      $('tbHole').onclick = function () { if (!A.busy) holeTasks(A.hole.hole); }; $('tbList').onclick = function () { if (!A.busy) toList(); }; A.map.draw(); return;
    }
    var t = a.t; bar.className = 'tbar' + (A.busy ? ' busy' : '');
    bar.innerHTML = '<div class="nv"><button id="tbList" aria-label="Back to checklist">‹ List</button><button class="ti" id="tbGuide"><b>' + esc(t.id) + '</b> ' + esc(t.title) + '<small>' + LABEL[status(a.p, t)] + ' · details</small></button><button id="tbMark">Mark…</button></div>' +
      '<div class="nv2"><div id="tbWhere" class="where" aria-live="off"></div><button class="primary" id="tbAct">Record what<br>I find</button></div><div id="tbStrip" class="strip2"></div>';
    $('tbGuide').onclick = guideSheet; $('tbMark').onclick = function () { markSheet(); }; $('tbAct').onclick = function () { foundSheet(); };
    $('tbList').onclick = function () { toList(t); };
    $('tbStrip').onclick = function (e) { var b = e.target.closest('[data-s]'); if (!b) return; var k = b.getAttribute('data-s'); if (k === 'sim') practise(); else endPractice(); };
    renderWhere(); A.map.draw();
  }
  var tick = 0;
  setInterval(function () {
    tick++; if (!A.course) return;
    if (!$('visit').hidden && A.gps.on && $('sheet').hidden) { var p = planFor(A.courseId); if (p) { $('hereBox').innerHTML = hereCard(p); if (tick % 6 === 0) { var y = $('visBody').scrollTop; renderVisits(); $('visBody').scrollTop = y; } } }
    if (!$('survey').hidden && A.hole) { $('tbar').classList.toggle('busy', !!A.busy); renderSeg(); if (onHole()) renderWhere(); }
  }, 1000);
  function showWay() { U.closeSheet(); compass(); if (!A.gps.on) U.startGPS(); nav.follow = true; follow(true); renderBar(); }

  /* Practise at home: the separate simulation store and simulated GPS walk from the tee to the place, then once around it when a trace starts. */
  function practise() {
    var a = active(); if (!a || A.busy) return; var id = a.t.id;
    U.closeSheet(); U.stopGPS(); A.simWalk = null; A.simPos = null; A.simScenario = 'walk';
    swap('sim', id).then(function () {
      var t = active().t, tee = A.hole.features.filter(function (f) { return f.properties['class'] === 'tee'; })[0], to = place(t, null), from = tee ? G.centroid(tee.geometry) : A.hole.origin;
      if (G.distLL(from, to.ll) < 40) from = around(to.ll, 60)[1];
      A.simPos = from; U.startGPS(); A.gps.src.setPath([from, to.ll]); A.gps.src.speed = Math.max(3, G.distLL(from, to.ll) / 25); nav.follow = true;
      U.toast('Practice: simulated walk. Nothing goes into your real survey.', 5000); renderBar();
    }).catch(function (e) { U.toast('Practice could not start: ' + e.message, 5000); });
  }
  function endPractice() {
    if (A.busy) return U.toast('Finish or cancel the current measurement first.'); var a = active(), id = a && a.t.id;
    U.closeSheet(); U.stopGPS(); A.simWalk = null; A.simScenario = null; A.simPos = null; swap('real', id).then(function () { U.toast('Practice ended. Back to your real survey.'); });
  }
  function swap(mode, id) {
    A.session = null; $('simToggle').checked = mode === 'sim'; A.homeCourse = A.courseId;
    return U.openMode(mode).then(U.loadRecords).then(ready).then(function () { var p = planFor(A.courseId); nav.anchor = nav.course = null; if (p && id && target(p, id)) openTarget(p, target(p, id)); else U.enterSurvey(A.hole.hole); });
  }
  A.hooks.busy = function (tr) {      // a capture starts or ends
    if (A.hole) renderBar();
    var a = onHole(), s = A.gps.src, r = U.currentReading(); if (tr && a && r && !tr.featureId) quiet(function () { A.map.fit(around([r.lon, r.lat], 25), 20); });   // close enough to see the outline grow
    if (!tr || !a || A.mode !== 'sim' || A.simScenario !== 'walk' || !s || !s.setPath) return;
    var f = tr.featureId && A.api.findFeature(tr.featureId), c = place(a.t, U.currentReading()).ll, P = new G.Plane(c[0], c[1]), ring = [];
    if (tr.geomType === 'LineString') for (var i = 0; i < 9; i++) ring.push(P.inv([i * 5 - 20, 2 * Math.sin(i)]));
    else for (var j = 0; j <= 24; j++) ring.push(P.inv([8 * Math.cos(j * Math.PI / 12.2), 6 * Math.sin(j * Math.PI / 12.2)]));
    if (f && f.geometry.type === 'Polygon' && tr.change !== 'move') ring = f.geometry.coordinates[0].slice(0, -1);
    s.setPath(ring); s.speed = 2.5;
  };

  /* ---------------------------------------------------------------- the task in plain words */
  function pictures(t) {   // three small maps with the same photos and symbols as the live map
    document.querySelectorAll('#sheet canvas[data-lv]').forEach(function (c) {
      var m = new window.SVMap.MapView(c); m.plane = A.map.plane; m.rot = A.hole.bearing_deg * Math.PI / 180; m.layers.labels = false; m.layers.estimates = false;
      Object.assign(m.data, { features: A.hole.features, images: A.map.data.images, target: t.search ? { id: t.id, loc: t.search.loc, radius_m: t.search.radius_m, quiet: true } : null, highlight: t.features || [], bare: true });
      m.fit(framePoints(t, c.getAttribute('data-lv')), 8);
    });
  }
  function guideSheet() {
    var a = active(); if (!a || A.busy) return; var t = a.t, st = status(a.p, t), recs = targetRecords(a.p, t), v = visits[key(a.p, t.id)] || {}, ph = photos.filter(function (x) { return x.target === key(a.p, t.id); }), w = t.plain;
    var table = '<table class="kv guide">' + (t.rows || []).map(function (r) { return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>';
    var h = {
      way: showWay, rec: function () { foundSheet(true); }, mark: function () { markSheet(true); }, photo: function () { A.hooks.photo({ target: key(a.p, t.id) }); }, sim: practise,
      lv: function (b) { U.closeSheet(); level(b.getAttribute('data-lv')); }
    };
    U.sheet('<h2>' + esc(t.id) + ' · ' + esc(t.title) + '</h2><p class="meta">' + chip(st) + 'Hole ' + t.hole + ' · ' + esc(t.priority) + ' priority</p>' +
      '<div class="lv3">' + [['hole', 'Whole hole'], ['area', 'Area'], ['close', 'Close-up']].map(function (x) { return '<button data-a="lv" data-lv="' + x[0] + '"><canvas data-lv="' + x[0] + '"></canvas>' + x[1] + '</button>'; }).join('') + '</div>' +
      (w ? '<dl class="pl"><dt>What you’re looking for</dt><dd>' + esc(w.look) + '</dd><dt>Where to look</dt><dd>' + esc(w.where) + '</dd><dt>What to do</dt><dd>' + esc(w['do']) + '</dd></dl>' : table) +
      '<p class="note">' + (t.search ? '<b>Yellow circle</b> = a place to look, good to about ' + Math.round(t.search.radius_m) + ' m, not a measured position.' : (t.features || []).length ? '<b>White outline</b> = the old map, not what you will find.' : '') + '</p>' +
      (recs.length || (v.findings || []).length ? '<p><b>Recorded:</b> ' + (v.findings || []).map(function (x) { return esc(FOUND[x.what] ? FOUND[x.what][0] : x.what); }).concat(recs.map(function (r) { return esc(U.classLabel(r.featureClass)) + (r.teeSets ? ' (' + esc(r.teeSets.join(', ')) + ')' : '') + ' ' + esc(U.fmtTime(r.updated)); })).join('; ') + '</p>' : '') +
      (v.note ? '<p><b>Your note:</b> ' + esc(v.note) + '</p>' : '') + photoStrip(ph) +
      '<div class="grid2"><button data-a="mark">Mark result…</button><button data-a="photo">Add photo</button></div>' + (A.mode === 'sim' ? '' : '<button data-a="sim" class="wide">Practice this one from home</button>') +
      '<details><summary>Research details</summary>' + (t.research_title ? '<p>' + esc(t.research_title) + '</p>' : '') + (w ? table : '') + (a.p.photo_note ? '<p>' + esc(a.p.photo_note) + ' ' + esc(a.p.aerial_credit || '') + '</p>' : '') + '</details>' +
      '<div class="foot"><button data-a="way">Show me the way</button><button data-a="rec" class="primary">Record what I find</button></div>', h, { back: { label: 'Back to checklist', go: function () { toList(t); } } });
    U.sheetClass('task'); aerials().then(function () { pictures(t); });
  }
  function toList(t) {
    U.closeSheet(); renderVisits(); U.show('visit');
    var el = t && document.querySelector('.tgt[data-t="' + t.id + '"]'); if (el) el.scrollIntoView({ block: 'center' });
  }
  /* ---------------------------------------------------------------- what is really there
     The checklist holds a guess from old pictures. The person says what they see; that chooses the capture. The guess stays with the task,
     the finding is kept beside it (visit entry) and on the record (target.finding). */
  var FOUND = { bunker: ['New or changed bunker', 'New, bigger, smaller, moved or gone'], trees: ['Trees removed or cleared ground', 'Walk the new edge, or around it'], fairway: ['Fairway edge has changed', 'Walk along the new edge'],
    other: ['Something else', 'Tee, path, water, bare ground…'], none: ['No change found', 'The map is still right'], tee: ['A tee box', 'Capture its middle and its colors'], tee_gone: ['An old tee box is gone', 'Choose it on the list'], stakes: ['Penalty stakes or line', 'Red, yellow or white'] };
  function kind(t) { var d = (t.actions || []).map(function (x) { return x['do'] === 'tee' ? 'tee' : x.cls; }); return d.indexOf('tee') >= 0 ? 'tee' : d.indexOf('penalty') >= 0 ? 'stakes' : d.indexOf('tree_line') >= 0 ? 'trees' : 'bunker'; }
  function foundSheet(fromGuide) {
    var a = active(); if (!a || A.busy) return; var t = a.t, k = kind(t), first = t.found || (k === 'tee' ? ['tee', 'tee_gone'] : [k]);
    var l = first.concat(['bunker', 'trees', 'fairway', 'other', 'none']).filter(function (x, i, q) { return q.indexOf(x) === i; });
    U.sheet('<h2>What did you find?</h2><p>' + esc(t.id) + ' · ' + esc(t.title) + '. Choose what is really there.</p><div class="opts big2">' + l.map(function (x, i) { return '<button data-a="f" data-f="' + x + '"' + (i ? '' : ' class="primary"') + '>' + FOUND[x][0] + '<small>' + FOUND[x][1] + '</small></button>'; }).join('') + '</div>',
      { f: function (b) { found(b.getAttribute('data-f')); } }, { back: { label: 'Back', go: function () { U.closeSheet(); if (fromGuide === true) guideSheet(); } } });
  }
  function choose(title, list) { U.sheet('<h2>' + title + '</h2><div class="opts big2">' + list.map(function (x, i) { return '<button data-a="c" data-i="' + i + '">' + x[0] + (x[1] ? '<small>' + x[1] + '</small>' : '') + '</button>'; }).join('') + '</div>', { c: function (b) { U.closeSheet(); list[+b.getAttribute('data-i')][2](); } }, { back: { label: 'Back', go: function () { foundSheet(); } } }); }
  function found(what) {
    var a = active(), t = a.t, near = feats(t).filter(function (f) { return f.properties['class'] === 'bunker'; }), trees = kind(t) === 'trees'; A.target.finding = what;
    var walk = function (cls, why) { return function () { intro(cls, why, function () { U.startTrace({ mode: 'add', cls: cls, geomType: M.CLASSES[cls].geoms.indexOf('Polygon') >= 0 ? 'Polygon' : 'LineString' }); }); }; };
    if (what === 'bunker') {
      if (!near.length || trees || kind(t) === 'tee') return walk('bunker', 'Trace the bunker')();
      return choose('What about the bunker?', [['It is a new one', 'Not where the old one was', walk('bunker', 'Trace the new bunker')], ['Same place, different shape', 'Bigger, smaller, or several joined into one', function () { which(near, function (f) { correct(f, 'reshape'); }); }],
        ['It moved', 'Same bunker, new position', function () { which(near, function (f) { correct(f, 'move'); }); }], ['It is gone', 'Filled in or grassed over', function () { which(near, function (f) { A.api.select(f.properties.id); U.removalSheet(f.properties.id, 'No longer there'); }); }]]);
    }
    if (what === 'trees') return choose('How do you want to record it?', [['Walk the new edge of the woods', 'Along the trunks. Part of it is fine', walk('tree_line', 'Walk the edge of the woods')], ['Walk around the cleared ground', 'Once around, back to the start', walk('cleared_area', 'Walk around the clearing')], ['Just write a note', '', function () { U.flagSheet(null); }]]);
    if (what === 'fairway') {
      var fw = A.hole.features.filter(function (f) { return f.properties['class'] === 'fairway'; }), pl = place(t, U.currentReading()), P = new G.Plane(pl.ll[0], pl.ll[1]);
      fw.sort(function (x, y) { return G.geomDist([0, 0], G.toPlane(P, x.geometry)) - G.geomDist([0, 0], G.toPlane(P, y.geometry)); });
      return intro('fairway', 'Walk the fairway edge', function () { U.startTrace(fw[0] ? { mode: 'update', featureId: fw[0].properties.id, cls: 'fairway', geomType: 'LineString', edge: true, change: 'move' } : { mode: 'add', cls: 'fairway', geomType: 'LineString', edge: true }); });
    }
    if (what === 'tee') return U.teePointSheet(null, []);
    if (what === 'tee_gone') return which(feats(t).filter(function (f) { return f.properties['class'] === 'tee'; }), function (f) { A.api.select(f.properties.id); U.removalSheet(f.properties.id, 'No longer there'); });
    if (what === 'stakes') return choose('How do you want to record it?', [['Capture one stake', 'Stand at it. Also use this for "none seen"', point], ['Walk along the stakes', '', function () { U.needGps(function () { U.startTrace({ mode: 'add', cls: 'penalty', geomType: 'LineString' }); }); }]]);
    if (what === 'other') return choose('What is it?', [['Choose from a list and capture it', 'Tee, path, water, bare ground, landmark…', function () { U.addSheet('other'); }], ['Write a note', 'Say what you see', function () { U.flagSheet(null); }], ['Take a photo', '', function () { A.hooks.photo({ target: key(a.p, t.id) }); }]]);
    if (what === 'none') return noChange(a);
  }
  /* The standard way to walk each kind of outline (owner, 24 Dec 2026). A bunker is walked on the grass; the raw track is kept as it is. */
  var HOWTO = { bunker: 'Walk around the outside edge of the bunker, holding your phone as close to the sand boundary as safely possible. Complete the perimeter, then tap Stop, Close boundary and Save. There is no need to enter the sand.',
    cleared_area: 'Walk around the outside of the cleared ground. Complete the loop, then tap Stop, Close boundary and Save.', tree_line: 'Walk along the trunks at the new edge of the woods, then tap Stop and Save line. Part of it is fine.', fairway: 'Walk along the new edge of the short grass, as far as it changed, then tap Stop and Save line.' };
  function intro(cls, title, go) {
    U.sheet('<h2>' + title + '</h2><p class="how">' + HOWTO[cls] + '</p><p>Keep the screen on and this app open while you walk.</p><div class="opts"><button data-a="go" class="primary">I am at the edge: start</button><button data-a="x">Not yet</button></div>', { x: U.closeSheet, go: function () { U.closeSheet(); U.needGps(go); } });
  }
  function correct(f, change) { A.api.select(f.properties.id); intro('bunker', change === 'move' ? 'Trace it at its new place' : 'Trace the new shape', function () { U.beginCorrection(f, change); }); }
  function which(list, go) {
    if (!list.length) return U.toast('That feature is not on the map.');
    if (list.length === 1) return go(list[0]);
    var g = A.hole.features.filter(function (x) { return x.properties['class'] === 'green'; })[0], r = U.currentReading();
    U.sheet('<h2>Which one?</h2><div class="opts big2">' + list.map(function (f, i) {
      var c = G.centroid(f.geometry), d = g ? Math.round(G.distLL(c, G.centroid(g.geometry)) / G.YD) + ' yd to green centre' : '', st = M.featureStatus(U.holeRecords(), f.properties.id, A.hole);
      return '<button data-a="f" data-i="' + i + '">' + esc(U.classLabel(f.properties['class'])) + (f.properties.tee_sets && f.properties.tee_sets.length ? ' ' + esc(f.properties.tee_sets.join('/')) : '') + (r ? ', ' + Math.round(G.distLL([r.lon, r.lat], c) / G.YD) + ' yd from you' : '') + '<small>' + d + ' · ' + esc(f.properties.id) + ' ' + (st === 'not_surveyed' ? '' : U.statusChip(st)) + '</small></button>';
    }).join('') + '</div>', { f: function (b) { U.closeSheet(); go(list[+b.getAttribute('data-i')]); } }, { back: { label: 'Back', go: function () { foundSheet(); } } });
  }
  function point() {
    U.sheet('<h2>Penalty stakes or line</h2><p>Stand on the spot. What do you see?</p><div id="ptX"></div><div class="row"><button data-a="x">Cancel</button><button data-a="go" class="primary">Capture point here</button></div>',
      { x: U.closeSheet, go: function () { var ex = U.readExtra(); U.closeSheet(); U.needGps(function () { U.runCapture({ mode: 'add', cls: 'penalty', role: ex.role, teeSets: null }); }); } }); U.renderExtra('penalty', $('ptX'));
  }

  /* ---------------------------------------------------------------- results */
  function putVisit(p, t, st, note, what) {
    var k = key(p, t.id), at = new Date().toISOString(), v = visits[k] || { key: k, plan: p.id, plan_rev: p.rev, target: t.id, course: p.course, hole: t.hole, sim: A.mode === 'sim', history: [] };
    v = Object.assign({}, v, { status: st, at: at, note: note || '', history: v.history.concat([{ status: st, at: at, note: note || '' }]) });
    if (what) v.findings = (v.findings || []).concat([{ what: what.what, at: at, record: what.record || null, expected: t.research_title || t.title }]);
    return A.extras.put('visits', v).then(function () { visits[k] = v; if (A.hole) renderBar(); });
  }
  function setStatus(p, t, st, note, what) { return putVisit(p, t, st, note, what); }
  function next(p, t) {
    var all = ordered(p), i = all.indexOf(t), l = (sorting() === 'near' ? all : all.slice(i + 1).concat(all.slice(0, Math.max(i, 0)))).filter(function (x) { var s = status(p, x); return x !== t && (s === 'open' || s === 'started'); }), f = filtered(p);
    return l.filter(function (x) { return f.indexOf(x) >= 0; })[0] || null;
  }
  function marked(a, msg) {
    var n = next(a.p, a.t), d = n && away(n), done = allDone(a.p), same = n && n.hole === a.t.hole;
    U.sheet('<h2>' + esc(a.t.id) + ': ' + esc(msg) + ' ✓</h2><p>' + done + ' of ' + a.p.targets.length + ' tasks done.' + (n ? '' : ' Nothing left in this list. Make a full backup before you leave.') + '</p><div class="opts big2">' +
      (n ? '<button data-a="n" class="primary">Next: ' + esc(n.id) + ' · ' + (same ? 'also on Hole ' : 'Hole ') + n.hole + (d !== null && d < 3000 ? ' · ' + yd(d) : '') + '<small>' + esc(n.title) + '</small></button>' : '<button data-a="b" class="primary">Export / backup</button>') + '<button data-a="l">Back to the checklist</button><button data-a="x">Stay on this hole</button></div>',
      { x: U.closeSheet, n: function () { U.closeSheet(); openTarget(a.p, n, true); }, b: function () { U.closeSheet(); $('btnBackup').onclick(); }, l: function () { toList(a.t); } });
  }
  function untouched(t) { return kind(t) === 'trees' ? [] : feats(t).filter(function (f) { return !f.added && f.properties['class'] !== 'tee' && M.featureStatus(U.holeRecords(), f.properties.id, A.hole) === 'not_surveyed'; }); }
  function confirmSame(a, n) {
    return untouched(a.t).reduce(function (q, f) { return q.then(function () { return U.commit(M.createRecord(U.baseRec(f, { op: 'verify', method: 'visual', source: 'field', notes: n || 'Unchanged (field checklist ' + a.t.id + ')', verification: { method: 'visual', at: new Date().toISOString(), position: null, acc_m: null, dist_to_feature_m: null, dist_to_edge_m: null } })), 'Saved ✓', true); }); }, Promise.resolve())
      .then(function () { return setStatus(a.p, a.t, 'unchanged', n, { what: 'none' }); }).then(function () { A.target.finding = null; marked(a, 'no change'); });
  }
  function noChange(a) {
    var f = untouched(a.t); U.sheet('<h2>No change found</h2><p>' + (f.length ? 'This confirms that the map is still right for ' + f.map(function (x) { return esc(U.classLabel(x.properties['class']).toLowerCase()) + ' ' + esc(x.properties.id); }).join(', ') + '.' : 'You looked, and there is nothing new to record here.') + '</p><label>Note (optional)<textarea id="ncNote" rows="2"></textarea></label><div class="opts"><button data-a="ok" class="primary">Save: no change</button><button data-a="inv">I could not tell: look again later</button></div>',
      { ok: function () { confirmSame(a, $('ncNote').value.trim()); }, inv: function () { var n = $('ncNote').value.trim(); setStatus(a.p, a.t, 'investigate', n || 'Could not tell on the spot').then(function () { marked(a, 'look again'); }); } }, { back: { label: 'Back', go: function () { foundSheet(); } } });
  }
  function markSheet(fromGuide) {
    var a = active(); if (!a || A.busy) return; var t = a.t, recs = targetRecords(a.p, t), st = status(a.p, t), fresh = untouched(t);
    U.sheet('<h2>Mark ' + esc(t.id) + '</h2><p>' + esc(t.title) + ' ' + chip(st) + '</p><label>Note<textarea id="mkNote" rows="2">' + esc((visits[key(a.p, t.id)] || {}).note || '') + '</textarea></label><div class="opts">' +
      '<button data-a="done" class="primary">Completed' + (recs.length ? ' (' + recs.length + ' saved)' : ' (nothing captured)') + '</button>' +
      '<button data-a="same">No change found' + (fresh.length ? ': ' + fresh.map(function (f) { return esc(f.properties.id); }).join(', ') + ' still right on the map' : '') + '</button>' +
      '<button data-a="inv">Look again: needs more investigation</button>' + (st !== 'open' && st !== 'started' ? '<button data-a="open">Reopen</button>' : '') + '<button data-a="x">Cancel</button></div>',
      { x: function () { U.closeSheet(); if (fromGuide === true) guideSheet(); }, done: function () { var n = $('mkNote').value.trim(); if (!recs.length && !n) return U.toast('Nothing was captured: add a short note, or choose No change found.', 3500); setStatus(a.p, t, 'done', n).then(function () { marked(a, 'completed'); }); },
        same: function () { confirmSame(a, $('mkNote').value.trim()); },
        inv: function () { var n = $('mkNote').value.trim(); if (!n) return U.toast('Add a short note: what still needs checking?', 3500); setStatus(a.p, t, 'investigate', n).then(function () { marked(a, 'look again'); }); },
        open: function () { setStatus(a.p, t, 'open', $('mkNote').value.trim()).then(function () { U.closeSheet(); U.toast('Reopened'); }); } });
  }
  A.hooks.saved = function (rec) {
    var a = active(); if (!a || !rec.target || rec.target.id !== a.t.id) return;
    var what = rec.target.finding, v = visits[key(a.p, a.t.id)]; A.target.finding = null;
    (what ? putVisit(a.p, a.t, v ? v.status : 'open', v && v.note, { what: what, record: rec.id }) : Promise.resolve(renderBar())).then(function () {
      U.sheet('<h2>Saved for ' + esc(a.t.id) + ' ✓</h2><p>' + (what ? 'You found: ' + FOUND[what][0].toLowerCase() + '.' : esc(a.t.title)) + '</p><div class="opts big2"><button data-a="d" class="primary">' + esc(a.t.id) + ' is done</button><button data-a="m">Record something else here</button><button data-a="p">Add a photo</button><button data-a="x">Leave it open</button></div>',
        { d: function () { setStatus(a.p, a.t, 'done', (visits[key(a.p, a.t.id)] || {}).note).then(function () { marked(a, 'completed'); }); }, m: function () { foundSheet(); }, p: function () { A.hooks.photo({ target: key(a.p, a.t.id), featureId: rec.featureId }); }, x: U.closeSheet });
    });
  };
  A.hooks.undone = function (rec) {      // a withdrawn capture reopens the task it completed
    var p = rec.target && plans.filter(function (x) { return x.id === rec.target.plan; })[0], t = p && target(p, rec.target.id);
    if (t && status(p, t) === 'done' && !targetRecords(p, t).length) setStatus(p, t, 'open', 'Reopened: the capture was undone'); else if (A.hole) renderBar();
  };

  /* ---------------------------------------------------------------- photos (kept on the phone, in the full backup only) */
  var pending = null;
  A.hooks.photo = function (link) {
    if (A.busy) return U.toast('Finish or cancel the current measurement first.');
    var a = active(); pending = Object.assign({ target: a && A.hole.hole === a.t.hole ? key(a.p, a.t.id) : null, featureId: null }, link); $('photoFile').value = ''; $('photoFile').click();
  };
  $('photoFile').onchange = function () {
    var f = this.files[0], link = pending; if (!f || !link) return;
    var url = URL.createObjectURL(f), im = new Image();
    im.onerror = function () { URL.revokeObjectURL(url); U.toast('That picture could not be read.', 4000); };
    im.onload = function () {
      var k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      var data = c.toDataURL('image/jpeg', 0.8), r = U.currentReading();
      U.sheet('<h2>Keep this photo?</h2><img class="ph1" src="' + data + '" alt="Your photo"><label>Note (optional)<textarea id="phNote" rows="2"></textarea></label><p>Hole ' + A.hole.hole + (r ? ', taken here ±' + Math.round(r.acc) + ' m' : ', no GPS position (GPS is off)') + '. Saved on this phone and in your full backup.</p><div class="row"><button data-a="x">Discard</button><button data-a="ok" class="primary">Save photo</button></div>',
        { $modal: true, x: U.closeSheet, ok: function () {
          var o = { id: M.uid('pho'), course: A.courseId, hole: A.hole.hole, target: link.target, featureId: link.featureId || null, at: new Date().toISOString(), position: r ? { lat: r.lat, lon: r.lon, acc: r.acc, t: r.t } : null, note: $('phNote').value.trim(), w: c.width, h: c.height, sim: A.mode === 'sim', data: data };
          A.extras.put('photos', o).then(function () { photos.push(o); U.closeSheet(); U.toast('Photo saved ✓'); }).catch(function (e) { U.toast('PHOTO NOT SAVED: ' + e.message, 6000); });
        } }, { noBack: true });
    };
    im.src = url;
  };
  function photoStrip(list) { return list.length ? '<div class="strip">' + list.map(function (x) { return '<img src="' + x.data + '" alt="' + esc(x.note || 'Photo ' + U.fmtTime(x.at)) + '">'; }).join('') + '</div>' : ''; }
  A.hooks.photosOf = function (id) { return photoStrip(photos.filter(function (x) { return x.course === A.courseId && x.hole === A.hole.hole && x.featureId === id; })); };
  A.visits = { openVisits: openVisits, status: function (id) { var p = planFor(A.courseId); return status(p, target(p, id)); }, open: function (id) { var p = planFor(A.courseId); openTarget(p, target(p, id)); }, plans: function () { return plans; }, photos: function () { return photos; },
    entry: function (id) { return visits[key(planFor(A.courseId), id)]; }, nav: function () { return nav; }, place: function (id) { return place(target(planFor(A.courseId), id), U.currentReading()); }, level: level, follow: setFollow, practise: practise, endPractice: endPractice };
})();
