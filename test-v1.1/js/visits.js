/* AI Caddie Survey - field checklist (visits, targets, progress) and photos. The checklist itself is a private file the
   owner imports once; the app ships without any. Uses the capture functions of app.js; adds no second way to record. */
(function () {
  'use strict';
  if (!window.AICS || !window.AICS.ui) return;   // first opening after an update from 1.0.0 can still run the older app.js once
  var A = window.AICS, U = A.ui, G = window.SVGeo, M = window.SVModel, $ = U.$, esc = U.esc;
  var PLAN = 'aic-survey/plan@1', LS = ((window.SV_CHANNEL || {}).ls || 'aicsurvey_v1:');
  var LABEL = { open: 'To do', started: 'Started', done: 'Completed', unchanged: 'Unchanged', investigate: 'Look again' };
  var CHIP = { open: 'dim', started: 'warn', done: 'ok', unchanged: 'ok', investigate: 'bad' };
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
      return dup || !t.id || !(t.hole >= 1 && t.hole <= c.holes) || !t.title || !o.visits.some(function (v) { return v.n === t.visit; }) || (t.photo && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(t.photo)) ||
        (t.search && !(Array.isArray(t.search.loc) && isFinite(t.search.loc[0]) && isFinite(t.search.loc[1]) && t.search.radius_m > 0));
    });
    return bad.length ? 'target ' + bad[0].id + ' is not valid' : null;
  }
  A.hooks.importPlan = function (o) {
    var e = planErrors(o); if (e) return Promise.reject(new Error(e));
    var old = plans.filter(function (p) { return p.id === o.id; })[0];
    if (old && old.rev > o.rev) return Promise.reject(new Error('a newer version of this checklist is already loaded'));
    return A.extras.put('plans', o).then(A.hooks.mode).then(function () {
      A.homeCourse = o.course; pref('lastCourse', o.course); U.renderHome();
      U.toast('Field checklist loaded ✓');
      return 'Field checklist loaded: ' + o.targets.length + ' targets in ' + o.visits.length + ' visits. Your progress is kept.';
    });
  };

  /* ---------------------------------------------------------------- home and visit list */
  A.hooks.home = function () {
    var p = planFor(A.homeCourse), b = $('btnVisits'); b.hidden = false;
    if (!p) { b.textContent = 'Load a field checklist…'; b.className = 'big visits'; b.onclick = U.pickFile; return; }
    var n = +(pref('visit:' + p.id) || 0), v = p.visits.filter(function (x) { return x.n === n; })[0], c = v && count(p, n);
    b.className = 'big visits primary';
    b.innerHTML = v && c.done < c.total ? 'Continue visit ' + n + '<small>' + c.done + ' of ' + c.total + ' done</small>' : 'Field checklist<small>' + p.visits.length + ' visits, ' + p.targets.length + ' targets</small>';
    b.onclick = openVisits;
  };
  function ready() {
    return U.loadCourse(A.homeCourse).then(function () {
      if (A.session && A.session.course === A.courseId && !A.session.ended) return;
      return A.store.all('sessions').then(function (ss) {
        var s = ss.filter(function (x) { return x.course === A.courseId; }).sort(function (a, b) { return (a.touched || a.started) < (b.touched || b.started) ? 1 : -1; })[0];
        A.session = s ? Object.assign(s, { ended: null }) : { schema: M.SCHEMA.session, id: M.uid('ses'), course: A.courseId, started: new Date().toISOString(), ended: null, lastHole: 1, sim: A.mode === 'sim', app: A.version };
        return A.store.put('sessions', A.session);
      });
    });
  }
  function openVisits() {
    ready().then(function () {
      var p = planFor(A.courseId);
      if (!p) return;
      renderVisits(); U.show('visit');
    }).catch(function (e) { U.toast('Could not open the checklist: ' + e.message, 5000); });
  }
  function current(p) { var n = +(pref('visit:' + p.id) || 0); return p.visits.some(function (v) { return v.n === n; }) ? n : p.visits[0].n; }
  var RANK = { High: 0, Medium: 1, Low: 2 };
  function ordered(p, n) {
    var byHole = pref('visitSort') === 'hole';
    return p.targets.filter(function (t) { return t.visit === n; }).sort(function (a, b) { return (byHole ? 0 : RANK[a.priority] - RANK[b.priority]) || a.hole - b.hole || (a.id < b.id ? -1 : 1); });
  }
  function renderVisits() {
    var p = planFor(A.courseId), n = current(p), v = p.visits.filter(function (x) { return x.n === n; })[0], c = count(p, n), byHole = pref('visitSort') === 'hole';
    $('visTitle').textContent = p.title;
    $('visBody').innerHTML = '<div class="tabs">' + p.visits.map(function (x) { var k = count(p, x.n); return '<button data-v="' + x.n + '"' + (x.n === n ? ' class="on" aria-current="true"' : '') + '>Visit ' + x.n + '<small>' + k.done + '/' + k.total + '</small></button>'; }).join('') + '</div>' +
      '<h2 class="vt">' + esc(v.title) + '</h2><p class="vs">' + esc(v.sub) + '</p><div class="prog"><i style="width:' + Math.round(100 * c.done / c.total) + '%"></i></div>' +
      '<div class="vrow"><span>' + c.done + ' of ' + c.total + ' done' + (c.investigate ? ', ' + c.investigate + ' to look at again' : '') + '</span><button class="small" id="vSort">Order: ' + (byHole ? 'by hole' : 'by priority') + '</button></div><div class="list">' +
      ordered(p, n).map(function (t) {
        var st = status(p, t);
        return '<button class="item tgt' + (closed(st) ? ' off' : '') + '" data-t="' + esc(t.id) + '"><span class="tid ' + t.priority.toLowerCase() + '">' + esc(t.id) + '</span><span><span class="t">' + esc(t.title) + '</span><span class="s">Hole ' + t.hole + ' · ' + t.priority + ' priority ' + chip(st) + '</span></span></button>';
      }).join('') + '</div>' + (p.before ? '<h3>Before you go</h3><ul class="vn">' + p.before.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + (p.skip ? '<h3>Leave these alone</h3><ul class="vn">' + p.skip.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '');
    $('vSort').onclick = function () { pref('visitSort', byHole ? 'priority' : 'hole'); renderVisits(); };
  }
  $('visBody').addEventListener('click', function (e) {
    var v = e.target.closest('[data-v]'), t = e.target.closest('[data-t]'), p = planFor(A.courseId);
    if (v) { pref('visit:' + p.id, v.getAttribute('data-v')); renderVisits(); $('visBody').scrollTop = 0; }
    if (t) { pref('visit:' + p.id, String(target(p, t.getAttribute('data-t')).visit)); openTarget(p, target(p, t.getAttribute('data-t')), true); }
  });
  $('btnVisBack').onclick = function () { clearTarget(); U.renderHome(); U.show('home'); };

  /* ---------------------------------------------------------------- one target on the map */
  function openTarget(p, t, guide) {
    A.target = { plan: p.id, id: t.id, hole: t.hole };
    U.enterSurvey(t.hole); focus(t); renderBar(); U.checkDrafts();
    if (guide && $('sheet').hidden) setTimeout(function () { if (!A.busy && $('sheet').hidden && active()) guideSheet(); }, 80);
  }
  function clearTarget() { A.target = null; if (A.map) A.map.data.target = null; $('tbar').hidden = true; }
  function active() { var p = A.target && plans.filter(function (x) { return x.id === A.target.plan; })[0]; return p ? { p: p, t: target(p, A.target.id) } : null; }
  function feats(t) { return (t.features || []).map(A.api.findFeature).filter(Boolean); }
  function focus(t) {
    A.map.data.target = t.search ? { id: t.id, loc: t.search.loc, radius_m: t.search.radius_m } : null;
    var v = []; feats(t).forEach(function (f) { v = v.concat(G.vertices(f.geometry)); });
    if (t.search) { var P = new G.Plane(t.search.loc[0], t.search.loc[1]), r = t.search.radius_m * 2.5; [[r, r], [-r, -r], [r, -r], [-r, r]].forEach(function (q) { v.push(P.inv(q)); }); }
    if (feats(t).length === 1) A.api.select(t.features[0]);
    if (v.length) A.map.fit(v, 60); else A.map.draw();
  }
  A.hooks.hole = function () {      // the hole changed: the bar stays only on the target's own hole
    var a = active(); if (!a) { $('tbar').hidden = true; return; }
    if (A.hole.hole !== a.t.hole) { A.map.data.target = null; $('tbar').hidden = true; A.map.draw(); }
    else { A.map.data.target = a.t.search ? { id: a.t.id, loc: a.t.search.loc, radius_m: a.t.search.radius_m } : null; renderBar(); }
  };
  function where(t) {
    var r = U.currentReading(); if (!r || !t.search) return '';
    var d = G.distLL([r.lon, r.lat], t.search.loc);
    return d <= t.search.radius_m ? 'You are in the search area' : Math.round(d / G.YD) + ' yd to the search area';
  }
  function renderBar() {
    var a = active(); if (!a || A.hole.hole !== a.t.hole) { $('tbar').hidden = true; return; }
    var t = a.t, act = (t.actions || [])[0];
    $('tbar').hidden = false;
    $('tbar').innerHTML = '<button class="ti" id="tbGuide"><b>' + esc(t.id) + '</b> ' + esc(t.title) + '<small id="tbWhere">' + (where(t) || LABEL[status(a.p, t)]) + ' · tap for guide</small></button>' +
      (act ? '<button class="primary" id="tbAct">' + esc(act.short || act.label) + '</button>' : '') + '<button id="tbMark">Mark…</button><button id="tbList" aria-label="Back to the checklist">☰</button>';
    $('tbGuide').onclick = guideSheet; $('tbMark').onclick = markSheet; if (act) $('tbAct').onclick = function () { run(act); };
    $('tbList').onclick = function () { renderVisits(); U.show('visit'); };
  }
  setInterval(function () {
    var a = active(); if (!a || $('tbar').hidden || $('survey').hidden) return;
    $('tbar').classList.toggle('busy', !!A.busy);
    var w = where(a.t), el = $('tbWhere'); if (el) el.textContent = (w || LABEL[status(a.p, a.t)]) + ' · tap for guide';
  }, 1000);

  function guideSheet() {
    var a = active(); if (!a || A.busy) return; var t = a.t, st = status(a.p, t), recs = targetRecords(a.p, t), ph = photos.filter(function (x) { return x.target === key(a.p, t.id); });
    var h = {
      x: U.closeSheet, mark: markSheet, photo: function () { A.hooks.photo({ target: key(a.p, t.id) }); },
      act: function (b) { U.closeSheet(); run(t.actions[+b.getAttribute('data-i')]); }
    };
    U.sheet('<h2>' + esc(t.id) + ' · ' + esc(t.title) + '</h2><p>Hole ' + t.hole + ' · ' + esc(t.priority) + ' priority ' + chip(st) + '</p>' +
      (t.photo ? '<figure class="aer"><img src="' + t.photo + '" alt="Aerial photo of the area on Hole ' + t.hole + '"><figcaption>' + esc(a.p.photo_note || '') + '</figcaption></figure>' : '') +
      (t.search ? '<div class="warnbox"><b>Search area, not a measured position.</b> The yellow circle is good to about ' + Math.round(t.search.radius_m) + ' m. ' + esc(where(t)) + '</div>' : (t.features || []).length ? '<div class="warnbox"><b>Old map outlines.</b> The marked features show the map as it is now, not what you will find.</div>' : '') +
      '<table class="kv guide">' + (t.rows || []).map(function (r) { return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
      '<div class="opts">' + (t.actions || []).map(function (x, i) { return '<button data-a="act" data-i="' + i + '"' + (i ? '' : ' class="primary"') + '>' + esc(x.label) + '</button>'; }).join('') + '</div>' +
      '<div class="grid2" style="margin-top:8px"><button data-a="mark">Mark result…</button><button data-a="photo">Add photo</button></div>' +
      (recs.length ? '<p><b>Saved for ' + esc(t.id) + ':</b> ' + recs.map(function (r) { return esc(U.classLabel(r.featureClass)) + (r.teeSets ? ' (' + esc(r.teeSets.join(', ')) + ')' : '') + ' ' + esc(U.fmtTime(r.updated)); }).join('; ') + '</p>' : '') +
      (visits[key(a.p, t.id)] && visits[key(a.p, t.id)].note ? '<p><b>Your note:</b> ' + esc(visits[key(a.p, t.id)].note) + '</p>' : '') + photoStrip(ph) +
      '<div class="row"><button data-a="x">Show the map</button></div>', h);
  }
  /* Start the capture function a target needs. When it names several features, ask which one. */
  function run(act) {
    if (A.busy) return U.toast('Finish or cancel the current measurement first.');
    var need = act['do'], list = (act.features || []).map(A.api.findFeature).filter(Boolean);
    if (need === 'add') return U.needGps(function () { U.startTrace({ mode: 'add', cls: act.cls, role: act.role, geomType: M.CLASSES[act.cls].geoms.indexOf('Polygon') >= 0 ? 'Polygon' : 'LineString' }); });
    if (need === 'tee') return U.teePointSheet(null, act.sets);
    if (need === 'point') return U.sheet('<h2>' + esc(act.label) + '</h2><p>Stand on the spot. What do you see?</p><div id="ptX"></div><div class="row"><button data-a="x">Cancel</button><button data-a="go" class="primary">Capture point here</button></div>',
      { x: U.closeSheet, go: function () { var ex = U.readExtra(); U.closeSheet(); U.needGps(function () { U.runCapture({ mode: 'add', cls: act.cls, role: ex.role, teeSets: null }); }); } }), U.renderExtra(act.cls, $('ptX'));
    if (need === 'note') return U.flagSheet(null);
    var go = function (f) { A.api.select(f.properties.id); if (need === 'remove') U.removalSheet(f.properties.id, 'No longer there'); else U.beginCorrection(f, need === 'move' ? 'move' : 'reshape'); };
    if (!list.length) return U.toast('That feature is not on the map.');
    if (list.length === 1) return go(list[0]);
    U.sheet('<h2>Which one?</h2><div class="opts">' + list.map(function (f, i) {
      var c = G.centroid(f.geometry), g = A.hole.features.filter(function (x) { return x.properties['class'] === 'green'; })[0], d = g ? Math.round(G.distLL(c, G.centroid(g.geometry)) / G.YD) + ' yd to green centre' : '';
      return '<button data-a="f" data-i="' + i + '">' + esc(U.classLabel(f.properties['class'])) + ' ' + esc(f.properties.id) + '<br><small>' + d + '</small> ' + U.statusChip(M.featureStatus(U.holeRecords(), f.properties.id, A.hole)) + '</button>';
    }).join('') + '<button data-a="x">Cancel</button></div>', { x: U.closeSheet, f: function (b) { U.closeSheet(); go(list[+b.getAttribute('data-i')]); } });
  }

  /* ---------------------------------------------------------------- results */
  function setStatus(p, t, st, note) {
    var k = key(p, t.id), at = new Date().toISOString(), v = visits[k] || { key: k, plan: p.id, plan_rev: p.rev, target: t.id, course: p.course, hole: t.hole, sim: A.mode === 'sim', history: [] };
    v = Object.assign({}, v, { status: st, at: at, note: note || '', history: v.history.concat([{ status: st, at: at, note: note || '' }]) });
    return A.extras.put('visits', v).then(function () { visits[k] = v; renderBar(); });
  }
  function next(p, t) {
    var l = ordered(p, t.visit), i = l.indexOf(t); l = l.slice(i + 1).concat(l.slice(0, i));
    return l.filter(function (x) { var s = status(p, x); return s === 'open' || s === 'started'; })[0];
  }
  function marked(a, msg) {
    var n = next(a.p, a.t), c = count(a.p, a.t.visit);
    U.sheet('<h2>' + esc(a.t.id) + ': ' + esc(msg) + ' ✓</h2><p>' + c.done + ' of ' + c.total + ' done on this visit.' + (n ? '' : ' Nothing left to do here. Make a full backup before you leave.') + '</p><div class="opts">' +
      (n ? '<button data-a="n" class="primary">Next: ' + esc(n.id) + ' · Hole ' + n.hole + '<br><small>' + esc(n.title) + '</small></button>' : '<button data-a="b" class="primary">Export / backup</button>') + '<button data-a="l">Back to the checklist</button><button data-a="x">Stay on this hole</button></div>',
      { x: U.closeSheet, n: function () { U.closeSheet(); openTarget(a.p, n, true); }, b: function () { U.closeSheet(); $('btnBackup').onclick(); }, l: function () { U.closeSheet(); renderVisits(); U.show('visit'); } });
  }
  function markSheet() {
    var a = active(); if (!a || A.busy) return; var t = a.t, recs = targetRecords(a.p, t), st = status(a.p, t);
    var fresh = feats(t).filter(function (f) { return !f.added && f.properties['class'] !== 'tee' && M.featureStatus(U.holeRecords(), f.properties.id, A.hole) === 'not_surveyed'; });
    U.sheet('<h2>Mark ' + esc(t.id) + '</h2><p>' + esc(t.title) + ' ' + chip(st) + '</p><label>Note<textarea id="mkNote" rows="2">' + esc((visits[key(a.p, t.id)] || {}).note || '') + '</textarea></label><div class="opts">' +
      '<button data-a="done" class="primary">Completed' + (recs.length ? ' (' + recs.length + ' saved)' : ' (nothing captured)') + '</button>' +
      '<button data-a="same">Unchanged' + (fresh.length ? ': ' + fresh.map(function (f) { return esc(f.properties.id); }).join(', ') + ' still right on the map' : ': nothing new to record here') + '</button>' +
      '<button data-a="inv">Look again: needs more investigation</button>' + (st !== 'open' && st !== 'started' ? '<button data-a="open">Reopen</button>' : '') + '<button data-a="x">Cancel</button></div>',
      { x: U.closeSheet, done: function () { var n = $('mkNote').value.trim(); if (!recs.length && !n) return U.toast('Nothing was captured: add a short note, or choose Unchanged.', 3500); setStatus(a.p, t, 'done', n).then(function () { marked(a, 'completed'); }); },
        same: function () {
          var n = $('mkNote').value.trim();
          fresh.reduce(function (q, f) { return q.then(function () { return U.commit(M.createRecord(U.baseRec(f, { op: 'verify', method: 'visual', source: 'field', notes: n || 'Unchanged (field checklist ' + t.id + ')', verification: { method: 'visual', at: new Date().toISOString(), position: null, acc_m: null, dist_to_feature_m: null, dist_to_edge_m: null } })), 'Saved ✓', true); }); }, Promise.resolve())
            .then(function () { return setStatus(a.p, t, 'unchanged', n); }).then(function () { marked(a, 'unchanged'); });
        },
        inv: function () { var n = $('mkNote').value.trim(); if (!n) return U.toast('Add a short note: what still needs checking?', 3500); setStatus(a.p, t, 'investigate', n).then(function () { marked(a, 'look again'); }); },
        open: function () { setStatus(a.p, t, 'open', $('mkNote').value.trim()).then(function () { U.closeSheet(); U.toast('Reopened'); }); } });
  }
  A.hooks.saved = function (rec) {
    var a = active(); if (!a || !rec.target || rec.target.id !== a.t.id) return;
    renderBar();
    U.sheet('<h2>Saved for ' + esc(a.t.id) + ' ✓</h2><p>' + esc(a.t.title) + '</p><div class="opts"><button data-a="d" class="primary">' + esc(a.t.id) + ' is complete</button><button data-a="m">Record something else for ' + esc(a.t.id) + '</button><button data-a="p">Add a photo</button><button data-a="x">Leave it open</button></div>',
      { d: function () { setStatus(a.p, a.t, 'done', (visits[key(a.p, a.t.id)] || {}).note).then(function () { marked(a, 'completed'); }); }, m: function () { U.closeSheet(); guideSheet(); }, p: function () { A.hooks.photo({ target: key(a.p, a.t.id), featureId: rec.featureId }); }, x: U.closeSheet });
  };
  A.hooks.undone = function (rec) {      // a withdrawn capture reopens the target it completed
    var p = rec.target && plans.filter(function (x) { return x.id === rec.target.plan; })[0], t = p && target(p, rec.target.id);
    if (t && status(p, t) === 'done' && !targetRecords(p, t).length) setStatus(p, t, 'open', 'Reopened: the capture was undone'); else renderBar();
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
  A.visits = { openVisits: openVisits, status: function (id) { var p = planFor(A.courseId); return status(p, target(p, id)); }, open: function (id) { var p = planFor(A.courseId); openTarget(p, target(p, id)); }, plans: function () { return plans; }, photos: function () { return photos; } };
})();
