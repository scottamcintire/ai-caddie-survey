/* AI Caddie Survey - application controller (UI, workflow, storage, offline). */
(function () {
  'use strict';
  var G = window.SVGeo, GP = window.SVGps, M = window.SVModel, S = window.SVStore;
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var CH = window.SV_CHANNEL || { id: 'release', db: 'aic_survey', cache: 'aic-survey', ls: 'aicsurvey_v1:' };
  var LS = CH.ls;   // localStorage prefix (tiny preferences only; survey data lives in IndexedDB)
  var DATA_CACHE = CH.cache + '-data-v1';
  var TIER_SHAPE = { green: '●', yellow: '▲', orange: '◆', red: '✖', none: '○' };

  var A = window.AICS = {
    version: '?', mode: 'real', store: null, index: null, courseId: null, course: null, hole: null, session: null,
    records: [], measurements: {}, cfg: Object.assign({}, GP.DEFAULTS), image: null, imageFor: null,
    gps: { src: null, on: false, last: null, state: 'off', msg: '' }, sel: null, orient: 'hole', busy: null,
    holeGeoms: null, coursePlane: null, suggestDismissed: {}, lastExport: null, map: null, tool: null,
    extras: null, target: null, hooks: {}     // field checklist (visits.js)
  };

  /* ------------------------------------------------------------------ helpers */
  function toast(msg, ms) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, ms || 2200); }
  function show(id) { ['home', 'survey', 'review', 'backup', 'visit'].forEach(function (s) { $(s).hidden = s !== id; }); if (id === 'survey') A.map.resize(); }
  function fmtAcc(m) { return m.toFixed(1) + ' m / ' + Math.round(m / G.YD) + ' yd'; }
  function fmtTime(iso) { if (!iso) return 'never'; var d = new Date(iso); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function classLabel(c) { return (M.CLASSES[c] || { label: c || 'feature' }).label; }
  function statusChip(st) {
    var cls = { not_surveyed: 'dim', partial: 'warn', verified: 'ok', correction_proposed: 'warn', needs_review: 'bad', approved: 'ok', surveyed: 'ok', not_applicable: 'dim' }[st] || 'dim';
    return '<span class="chip ' + cls + '">' + esc(M.STATUS_LABEL[st] || st) + '</span>';
  }
  function tierChip(t) { var c = { green: 'ok', yellow: 'ok', orange: 'warn', red: 'bad' }[t] || 'dim'; return '<span class="chip ' + c + '">' + TIER_SHAPE[t || 'none'] + ' ' + GP.TIER_LABEL[t || 'none'] + '</span>'; }

  var sheetHandlers = {};
  function sheet(html, handlers, opts) {
    sheetHandlers = handlers || {}; $('sheet').className = 'sheet';
    $('sheet').innerHTML = html; $('sheet').hidden = false; $('sheetBack').hidden = !!(opts && opts.noBack);
    if (!(opts && opts.noBack)) $('sheetBack').hidden = false;
    $('sheet').scrollTop = 0;
    // a page too long for the screen gets a Back button that stays at the top while it scrolls; opts.back = {label, go}
    var bk = opts && opts.back;
    if (!(opts && opts.noBack) && !sheetHandlers.$modal && (bk || $('sheet').scrollHeight > $('sheet').clientHeight + 4)) {
      $('sheet').insertAdjacentHTML('afterbegin', '<div class="sheetbar"><button data-a="$back">&#8249; ' + esc(bk ? bk.label : 'Back') + '</button></div>');
      sheetHandlers.$back = bk ? bk.go : closeSheet; $('sheet').classList.add('hasbar');
    }
  }
  function closeSheet() { $('sheet').hidden = true; $('sheetBack').hidden = true; $('sheet').innerHTML = ''; sheetHandlers = {}; }
  $('sheet').addEventListener('click', function (e) {
    var b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
    var fn = sheetHandlers[b.getAttribute('data-a')]; if (fn) fn(b, e);
  });
  $('sheetBack').addEventListener('click', function () { if (!sheetHandlers.$modal) closeSheet(); });
  function confirmSheet(title, body, okLabel, onOk, danger, onCancel) {
    sheet('<h2>' + esc(title) + '</h2><p>' + body + '</p><div class="row"><button data-a="no">Cancel</button><button data-a="ok" class="' + (danger ? 'danger' : 'primary') + '">' + esc(okLabel) + '</button></div>',
      { $modal: !!onCancel, no: function () { closeSheet(); if (onCancel) onCancel(); }, ok: function () { closeSheet(); onOk(); } }, onCancel ? { noBack: true } : null);
  }

  /* ------------------------------------------------------------------ storage */
  function openMode(mode) {
    if (A.store) A.store.close();
    if (A.extras) A.extras.close();
    A.mode = mode; document.body.classList.toggle('sim', mode === 'sim'); $('simBanner').hidden = mode !== 'sim';
    return Promise.all([S.open(mode), S.openExtras(mode)]).then(function (st) { A.store = st[0]; A.extras = st[1]; return A.hooks.mode && A.hooks.mode(); });
  }
  function loadRecords() {
    return Promise.all([A.store.all('records'), A.store.all('measurements')]).then(function (r) {
      A.records = r[0]; A.measurements = {}; checkKept(); r[1].forEach(function (m) { A.measurements[m.id] = m; });
    });
  }
  function saveRecord(rec) {
    return A.store.put('records', rec).then(function () {
      var i = A.records.findIndex(function (r) { return r.id === rec.id; });
      if (i >= 0) A.records[i] = rec; else A.records.push(rec);
      checkKept();
      requestPersist();
      return rec;
    });
  }
  // If records that were here at the last start are gone (the browser cleared its storage), say so; never start silently empty.
  function checkKept() {
    var k = LS + 'kept:' + A.mode, had = +(localStorage.getItem(k) || 0);
    if (A.mode === 'real') A.lost = Math.max(0, had - A.records.length);
    if (!A.lost) localStorage.setItem(k, A.records.length);
  }
  function saveMeasurement(m) { return A.store.put('measurements', m).then(function () { A.measurements[m.id] = m; return m; }); }
  var persistAsked = false;
  function requestPersist() {
    if (persistAsked || !(navigator.storage && navigator.storage.persist)) return; persistAsked = true;
    navigator.storage.persisted().then(function (p) { if (!p) return navigator.storage.persist(); }).catch(function () {});
  }

  /* ------------------------------------------------------------------ course data */
  function fetchJSON(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(url + ' HTTP ' + r.status); return r.json(); }); }
  function loadCourse(id) {
    if (A.course && A.course.id === id) return Promise.resolve(A.course);
    return fetchJSON('data/' + id + '.json').then(function (c) {
      A.course = c; A.courseId = id; c.byHole = {}; c.holes.forEach(function (h) { c.byHole[h.hole] = h; });
      A.coursePlane = new G.Plane(c.holes[0].origin[0], c.holes[0].origin[1]);
      A.holeGeoms = c.holes.map(function (h) { return { hole: h.hole, geoms: h.features.map(function (f) { return G.toPlane(A.coursePlane, f.geometry); }) }; });
      if (c.imagery && A.imageFor !== c.imagery.file) {
        return new Promise(function (res) {
          var im = new Image(); im.onload = function () { A.image = im; A.imageFor = c.imagery.file; res(c); };
          im.onerror = function () { A.image = null; A.imageFor = null; toast('Aerial imagery could not be loaded; vector map only.'); res(c); };
          im.src = 'data/' + c.imagery.file;
        });
      }
      if (!c.imagery) { A.image = null; A.imageFor = null; }
      return c;
    });
  }

  /* ------------------------------------------------------------------ home */
  function courseSummary(cid) {
    var recs = A.records.filter(function (r) { return r.course === cid && r.status === 'active'; });
    var holes = {}; recs.forEach(function (r) { holes[r.hole] = 1; });
    return { records: recs.length, holes: Object.keys(holes).length };
  }
  function renderHome() {
    $('appVersion').textContent = 'v' + A.version + (A.mode === 'sim' ? ' · SIMULATION' : '');
    var last = localStorage.getItem(LS + 'lastCourse') || 'falmouth-osprey';
    if (!A.index.courses.some(function (c) { return c.id === last; })) last = A.index.courses[0].id;
    A.homeCourse = last;
    Promise.all(A.index.courses.map(function (c) { return A.store.meta('offline:' + c.id); })).then(function (off) {
      $('courseList').innerHTML = A.index.courses.map(function (c, i) {
        var s = courseSummary(c.id), o = off[i];
        var st = c.status === 'available' ? '<span class="chip ok">Available</span>' : c.status === 'pending' ? '<span class="chip warn">Pending integration</span>' : '<span class="chip bad">Missing required data</span>';
        var im = c.imagery ? '<span class="chip ok">Imagery calibrated</span>' : '<span class="chip warn">Vector map only</span>';
        var of = o && o.version === c.version && (o.cache || (CH.id === 'test' ? '' : CH.cache)) === CH.cache ? '<span class="chip ok">Offline ready</span>' : (o ? '<span class="chip warn">Offline copy outdated</span>' : '<span class="chip dim">Not prepared offline</span>');
        return '<button class="course' + (c.id === last ? ' sel' : '') + '" data-c="' + c.id + '"><div class="nm">' + esc(c.name) + '</div><div class="st">' + st + im + of + '</div><div class="st">' +
          c.holes + ' holes · ' + (s.records ? s.records + ' survey records on ' + s.holes + ' hole' + (s.holes === 1 ? '' : 's') : 'not surveyed yet') + (c.note ? '<br>' + esc(c.note) : '') + '</div></button>';
      }).join('');
    });
    A.store.all('sessions').then(function (ss) { $('btnResume').disabled = !ss.some(function (s) { return s.course === last; }); });
    A.store.meta('lastBackup').then(function (lb) {
      var n = unexported(lb).records, h = '';
      if (CH.id === 'test') h += '<div class="warnbox"><b>Test version.</b> It keeps its own records, apart from the current Survey Tool.</div>';
      if (A.lost && A.mode === 'real') h += '<div class="badbox"><b>' + A.lost + ' saved record' + (A.lost > 1 ? 's are' : ' is') + ' missing from this phone.</b> The browser may have cleared its storage. Restore your last backup file: Export / Backup › Import. <button id="keptOk" class="small">I know, hide this</button></div>';
      if (n && A.mode === 'real') h += '<div class="warnbox">' + n + ' record' + (n > 1 ? 's' : '') + ' not backed up yet. Export / Backup › Full backup.</div>';
      if (A.mode !== 'sim') $('homeNotes').innerHTML = h;
      if ($('keptOk')) $('keptOk').onclick = function () { localStorage.setItem(LS + 'kept:real', A.records.length); A.lost = 0; renderHome(); };
    });
    if (A.hooks.home) A.hooks.home();
    $('homeNotes').innerHTML = A.mode === 'sim' ? '<div class="warnbox">Simulation mode: everything you record goes to a separate simulation store and can never become an approved correction.</div>' : '';
  }
  $('courseList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-c]'); if (!b) return;
    localStorage.setItem(LS + 'lastCourse', b.getAttribute('data-c')); renderHome();
  });
  $('btnStart').onclick = function () {
    var cid = A.homeCourse;
    loadCourse(cid).then(function () {
      A.session = { schema: M.SCHEMA.session, id: M.uid('ses'), course: cid, started: new Date().toISOString(), ended: null, lastHole: 1, sim: A.mode === 'sim', app: A.version };
      return A.store.put('sessions', A.session);
    }).then(function () { enterSurvey(1); }).catch(function (e) { toast('Could not open course: ' + e.message, 5000); });
  };
  $('btnResume').onclick = function () {
    var cid = A.homeCourse;
    A.store.all('sessions').then(function (ss) {
      ss = ss.filter(function (s) { return s.course === cid; }).sort(function (a, b) { return (a.touched || a.started) < (b.touched || b.started) ? 1 : -1; });
      if (!ss.length) return toast('No earlier survey for this course.');
      return loadCourse(cid).then(function () { A.session = ss[0]; A.session.ended = null; return A.store.put('sessions', A.session); })
        .then(function () { enterSurvey(A.session.lastHole || 1); checkDrafts(); });
    }).catch(function (e) { toast('Could not resume: ' + e.message, 5000); });
  };
  $('btnReview').onclick = function () { loadCourse(A.homeCourse).then(function () { renderReview(); show('review'); }); };
  $('btnBackup').onclick = function () { renderBackup(); show('backup'); };
  $('btnOffline').onclick = function () { prepareOffline(A.homeCourse); };
  $('simToggle').onchange = function () {
    var on = this.checked;
    stopGPS();
    openMode(on ? 'sim' : 'real').then(loadRecords).then(renderHome);
  };

  /* ------------------------------------------------------------------ survey screen */
  function enterSurvey(n) {
    show('survey'); showHole(n, true);
  }
  function showHole(n, fit) {
    var c = A.course; n = ((n - 1 + c.holes.length) % c.holes.length) + 1;
    A.hole = c.byHole[n]; A.sel = null; A.map.data.measure = null; endEdit(true);
    $('courseName').textContent = c.name; $('holeName').textContent = 'Hole ' + n + (A.hole.par ? ' · Par ' + A.hole.par : '');
    A.map.setPlane(A.hole.origin);
    A.map.rot = A.orient === 'hole' ? A.hole.bearing_deg * Math.PI / 180 : 0;
    var hi = A.hole.imagery;
    A.map.data.estimates = A.hole.estimates || [];
    A.map.data.image = hi && A.image ? A.image : null; A.map.data.imageAffine = hi ? hi.affine : null;
    refreshMapData();
    if (fit !== false) fitHole();
    var msg = !c.imagery ? 'No aerial photo of this course: vector map only.' :
      (hi && !hi.editing ? 'Imagery not calibrated for this hole (' + hi.status + '): desktop geometry editing is off.' : '');
    A.mapNote(msg);
    if (A.session) { A.session.lastHole = n; A.session.touched = new Date().toISOString(); A.store.put('sessions', A.session); }
    updateSel(); updateSuggest();
    if (A.hooks.hole) A.hooks.hole();
  }
  A.mapNote = function (msg) { $('mapMsg').hidden = !msg; $('mapMsg').textContent = msg || ''; };
  function fitHole() {
    if (A.map.onUser) A.map.onUser();
    var pts = []; A.hole.features.forEach(function (f) { if (f.properties['class'] !== 'path') pts = pts.concat(G.vertices(f.geometry)); });
    A.map.fit(pts.length ? pts : [A.hole.origin], 28);
  }
  function allHoleRecords() { return M.activeRecords(A.records, A.courseId, A.hole.hole); }
  // records already built into the map are history, not open proposals: never drawn, counted or listed a second time
  function holeRecords() { return allHoleRecords().filter(function (r) { return !M.appliedAs(r, A.hole); }); }
  function addedFeatures() {
    var out = {};
    holeRecords().filter(function (r) { return r.op === 'add'; }).forEach(function (r) {
      out[r.featureId] = { type: 'Feature', added: true, properties: { id: r.featureId, 'class': r.featureClass, geometry_status: 'survey', role: r.role, tee_sets: r.teeSets }, geometry: r.proposed.geometry };
    });
    // later corrections of an added feature move it
    holeRecords().filter(function (r) { return r.op === 'update' && out[r.featureId]; }).forEach(function (r) {
      var latest = M.latestFor(holeRecords().filter(function (x) { return x.proposed; }), r.featureId); if (latest) out[r.featureId].geometry = latest.proposed.geometry;
    });
    return Object.keys(out).map(function (k) { return out[k]; });
  }
  function allFeatures() { return A.hole.features.concat(addedFeatures()); }
  function findFeature(id) { return allFeatures().filter(function (f) { return f.properties.id === id; })[0] || null; }
  function proposalStyle(r) {
    if (M.conflictOf(r, A.hole) || r.approval.status === 'needs_review') return 'review';
    if (r.approval.status === 'approved') return 'approved';
    if (r.partial) return 'partial';
    return r.source === 'desktop' ? 'desktop' : 'field';
  }
  function refreshMapData() {
    var recs = holeRecords(), latest = {};
    recs.forEach(function (r) { if (r.proposed && r.proposed.geometry && r.op !== 'add') { var l = latest[r.featureId]; if (!l || r.updated > l.updated) latest[r.featureId] = r; } });
    var props = Object.keys(latest).map(function (k) {
      var r = latest[k]; return { id: r.id, style: proposalStyle(r), geometry: r.proposed.geometry, original: r.original && r.original.geometry,
        label: r.displacement ? (r.displacement.max_m < 10 ? r.displacement.max_m.toFixed(1) : Math.round(r.displacement.max_m)) + ' m' + (r.displacement.size === 'substantial' ? ' !' : '') : '' };
    });
    recs.filter(function (r) { return r.op === 'add'; }).forEach(function (r) { props.push({ id: r.id, style: proposalStyle(r), geometry: (findFeatureAdded(r.featureId) || r.proposed).geometry, label: 'new' }); });
    recs.filter(function (r) { return r.op === 'remove'; }).forEach(function (r) { if (r.original) props.push({ id: r.id, style: 'review', geometry: r.original.geometry, label: 'remove?' }); });
    A.map.data.features = A.hole.features; A.map.data.proposals = props; A.map.data.selected = A.sel;
    A.map.draw();
  }
  function findFeatureAdded(id) { return addedFeatures().filter(function (f) { return f.properties.id === id; })[0]; }

  function updateSel() {
    var f = A.sel && findFeature(A.sel);
    $('selBar').classList.toggle('has', !!f);
    if (!f) { $('selText').innerHTML = 'Tap a feature on the map, or use ⋯ › Features'; return; }
    var st = M.featureStatus(holeRecords(), f.properties.id, A.hole);
    $('selText').innerHTML = '<b>' + esc(classLabel(f.properties['class'])) + '</b> ' + esc(f.properties.id) + '&nbsp;' + statusChip(st) + ' <span style="margin-left:auto">ⓘ</span>';
    A.map.data.selected = A.sel; A.map.draw();
  }
  $('selBar').onclick = function () { if (A.sel) featureSheet(A.sel); else featuresSheet(); };

  function select(id) { A.sel = id; updateSel(); }
  function hitTest(ll) {
    var P = A.map.plane, p = P.fwd(ll), tol = 16 / A.map.scale, best = null;
    allFeatures().forEach(function (f) {
      var g = G.toPlane(P, f.geometry), d = G.geomDist(p, g), t = f.geometry.type;
      var rank = t === 'Point' ? 0 : t === 'LineString' ? 1 : 2, size = t === 'Polygon' ? G.area(g.coordinates[0]) : 0;
      if (t === 'Polygon' && d === 0) d = Math.min(tol * 0.9, G.edgeDist(p, g));
      if (d <= tol && (!best || rank < best.rank || (rank === best.rank && (d < best.d - 1e-6 || (Math.abs(d - best.d) < 1e-6 && size < best.size))))) best = { id: f.properties.id, d: d, rank: rank, size: size };
    });
    return best && best.id;
  }

  /* map tap routing */
  function onMapTap(ll, px, vertex) {
    var t = A.tool;
    if (t && t.kind === 'measure') { A.map.data.measure.push(ll); A.map.draw(); measureHud(); return; }
    if (t && t.kind === 'simplace') { A.gps.src && A.gps.src.setPosition && A.gps.src.setPosition(ll); A.simPos = ll; A.tool = null; $('hud').hidden = true; toast('Simulated position set'); return; }
    if (t && t.kind === 'draw') { t.points.push(ll); A.map.data.candidate = drawGeom(t); A.map.draw(); drawHud(); return; }
    if (t && t.kind === 'edit') {
      if (vertex && vertex.mid) { insertVertex(vertex); return; }
      if (vertex) { t.active = vertex.i; A.map.data.edit.active = vertex; A.map.draw(); editHud(); return; }
      return;
    }
    if (A.busy) return;
    var id = hitTest(ll); select(id);
  }

  /* ------------------------------------------------------------------ GPS */
  function startGPS() {
    if (A.gps.on) return;
    var Src = A.mode === 'sim' ? window.SVGpsSrc.SimGPS : window.SVGpsSrc.RealGPS, src;
    // answers that arrive after GPS was turned off (or off and on again) belong to an older source: ignored
    src = A.gps.src = new Src(function (r) { if (A.gps.src === src) onReading(r); }, function (st, msg) { if (A.gps.src === src || (st === 'denied' && !A.gps.on)) onGpsState(st, msg); });
    if (A.mode === 'sim') {
      var s = A.gps.src; s.rateMs = A.simRateMs || 1000; s.scenario = A.simScenario || 'stationary';
      s.setPosition(A.simPos || (A.hole ? A.hole.origin : A.course.holes[0].origin));
      if (A.simWalk && s.scenario === 'walk') { s.setPath(A.simWalk.path); s.walkM = A.simWalk.walkM; s.speed = A.simWalk.speed; }   // a practice walk goes on where it stopped
    }
    A.gps.on = true; A.gps.last = null; A.gps.state = 'starting'; A.gps.src.start(); renderGps(); if (A.hooks.gps) A.hooks.gps();
  }
  function stopGPS() {
    if (A.gps.src) A.gps.src.stop();
    A.simWalk = A.gps.src && A.gps.src.path ? { path: A.gps.src.path, walkM: A.gps.src.walkM, speed: A.gps.src.speed } : null;
    A.gps.last = null; A.gps.on = false; A.gps.src = null; A.gps.state = 'off'; A.gps.msg = ''; A.map && (A.map.data.gps = null);
    renderGps(); A.map && A.map.draw(); if (A.hooks.gps) A.hooks.gps();
  }
  function onGpsState(state, msg) { A.gps.state = state; A.gps.msg = msg; if (state === 'denied') { A.gps.on = false; A.gps.src = null; toast(msg, 7000); } renderGps(); }
  function onReading(r) {
    if (!A.gps.on) return;
    if (A.mode === 'sim') r.sim = true;
    A.gps.raw = (A.gps.raw || 0) + 1;
    if (GP.valid(r)) { A.gps.last = r; A.gps.state = 'fix'; }
    if (A.busy && A.busy.collect) A.busy.collect(r);
    renderGps(); maybeSuggest(); if (A.hooks.reading) A.hooks.reading(r);
  }
  function renderGps() {
    var pill = $('gpsPill'), txt = $('gpsText'), shape = pill.querySelector('.shape'), now = Date.now(), r = A.gps.last;
    pill.className = 'gpspill'; pill.setAttribute('aria-pressed', String(A.gps.on));
    var sw = pill.querySelector('.sw'); if (!sw) { sw = document.createElement('span'); pill.appendChild(sw); }
    sw.className = 'sw' + (A.gps.on ? ' on' : ''); var lab = A.gps.on ? 'ON<small>tap to stop</small>' : 'OFF<small>tap to start</small>'; if (sw.innerHTML !== lab) sw.innerHTML = lab;
    if (!A.gps.on) {
      pill.classList.add('off'); shape.textContent = '○';
      txt.textContent = A.gps.state === 'denied' ? 'GPS OFF: permission denied' : 'GPS OFF';
      if (A.map) { A.map.data.gps = null; A.map.draw(); } return;
    }
    if (!r) { pill.classList.add('wait'); shape.textContent = '…'; txt.textContent = (A.mode === 'sim' ? 'SIM ' : '') + (A.gps.msg || 'Waiting for GPS fix…'); if (A.map) { A.map.data.gps = null; A.map.draw(); } return; }
    var age = GP.ageS(r, now), cur = GP.fresh(r, now, A.cfg), t = GP.tier(r.acc, A.cfg);
    if (!cur) {
      pill.classList.add('stale'); shape.textContent = '!';
      txt.textContent = (A.mode === 'sim' ? 'SIM ' : '') + 'NO CURRENT FIX — last reading ' + Math.round(age) + ' s old (not used)';
    } else {
      pill.classList.add('t-' + t); shape.textContent = TIER_SHAPE[t];
      txt.textContent = (A.mode === 'sim' ? 'SIM ' : '') + '±' + fmtAcc(r.acc) + ' · ' + GP.TIER_LABEL[t] + ' · ' + Math.max(0, Math.round(age)) + ' s';
    }
    if (A.map) {
      A.map.data.gps = age > 120 ? null : { lon: r.lon, lat: r.lat, acc: r.acc, current: cur, sim: !!r.sim };
      A.map.draw();
    }
  }
  setInterval(function () { if (!$('survey').hidden) renderGps(); }, 1000);
  $('gpsPill').onclick = function () {
    if (A.gps.on) {
      gpsOff();
    } else if (A.gps.state === 'denied') {
      sheet('<h2>Location permission</h2><p>' + esc(A.gps.msg) + '</p><div class="row"><button data-a="x">Close</button><button data-a="t" class="primary">Try again</button></div>', { x: closeSheet, t: function () { closeSheet(); A.gps.state = 'off'; startGPS(); } });
    } else startGPS();
  };
  /* One tap turns GPS off. While a capture is using it, say what would happen first; nothing recorded is lost either way. */
  function gpsOff() {
    var b = A.busy, stop = stopGPS;
    if (b && !$('sheet').hidden) return toast('Save or discard this capture first, then turn GPS off.', 4000);
    if (b && b.kind === 'trace') return sheet('<h2>You are recording an outline</h2><p>Turning GPS off pauses it. The part you walked is kept, and you can turn GPS on and resume. The piece in between will be a gap.</p><div class="opts"><button data-a="x" class="primary">Keep GPS on and keep recording</button><button data-a="off" class="danger">Pause the recording and turn GPS off</button></div>',
      { x: closeSheet, off: function () { closeSheet(); if (A.busy !== b) return stop(); if (!b.paused) { b.paused = true; b.raw.push({ mark: 'pause', t: Date.now() }); } stopGPS(); saveDraft(true); traceUpdate(true); toast('Recording paused, GPS is off. Tap Resume to go on.', 4000); } });
    if (b && (b.kind === 'avg' || b.kind === 'quick')) return sheet('<h2>You are capturing a point</h2><p>Turning GPS off cancels this point. The raw readings so far are kept, but no point is saved.</p><div class="opts"><button data-a="x" class="primary">Keep GPS on and finish the point</button><button data-a="off" class="danger">Cancel the point and turn GPS off</button></div>',
      { x: closeSheet, off: function () { closeSheet(); if (A.busy === b) { saveRawOnly(b, 'avg-cancelled'); endBusy(); } stop(); toast('Point cancelled, GPS is off. Raw readings kept.'); } });
    stop();
  }
  var lastSuggestAt = 0;
  function maybeSuggest() { if (Date.now() - lastSuggestAt > 3000) { lastSuggestAt = Date.now(); updateSuggest(); } }
  function updateSuggest() {
    var box = $('suggest'); box.hidden = true;
    if (!A.gps.on || !A.gps.last || !A.holeGeoms || $('survey').hidden) return;
    var s = GP.suggestHole(A.gps.last, Date.now(), A.coursePlane, A.holeGeoms, A.cfg);
    A.lastSuggestion = s;
    if (!s.hole || s.hole === A.hole.hole || (A.suggestDismissed[s.hole] && Date.now() - A.suggestDismissed[s.hole] < 120000)) return;
    box.innerHTML = '<span>GPS suggests <b>Hole ' + s.hole + '</b> (' + Math.round(s.dist_m) + ' m from its mapped features). Advisory only.</span><button id="sgGo">Go</button><button id="sgNo" aria-label="Dismiss">✕</button>';
    box.hidden = false;
    $('sgGo').onclick = function () { box.hidden = true; showHole(s.hole); };
    $('sgNo').onclick = function () { A.suggestDismissed[s.hole] = Date.now(); box.hidden = true; };
  }
  function currentReading(maxAge) { var r = A.gps.last; return r && A.gps.on && GP.fresh(r, Date.now(), A.cfg) && GP.ageS(r, Date.now()) <= (maxAge || A.cfg.stale_s) ? r : null; }
  function needGps(then) {
    if (A.gps.on) return then();
    sheet('<h2>GPS is off</h2><p>This action uses your position. Turn GPS on now? (Location permission is only requested when you do.)</p><div class="row"><button data-a="n">Cancel</button><button data-a="y" class="primary">Turn GPS on</button></div>',
      { n: closeSheet, y: function () { closeSheet(); startGPS(); then(); } });
  }

  /* ------------------------------------------------------------------ navigation & buttons */
  $('btnPrev').onclick = function () { if (A.busy) return toast('Finish or cancel the current measurement first.'); showHole(A.hole.hole - 1); };
  $('btnNext').onclick = function () { if (A.busy) return toast('Finish or cancel the current measurement first.'); showHole(A.hole.hole + 1); };
  $('holeTitle').onclick = function () { if (!A.busy) holeListSheet(); };
  $('btnFit').onclick = fitHole;
  $('btnOrient').onclick = function () {
    A.orient = A.orient === 'hole' ? 'north' : 'hole';
    var mid = A.map.screenToLL([A.map.W / 2, A.map.H / 2]);
    A.map.rot = A.orient === 'hole' ? A.hole.bearing_deg * Math.PI / 180 : 0; A.map.centerOn(mid);
    $('btnOrient').textContent = A.orient === 'hole' ? '↑' : 'N'; toast(A.orient === 'hole' ? 'Hole-up view' : 'North-up view');
  };
  if ($('btnKey')) $('btnKey').onclick = keySheet;   // absent for one opening when a phone goes back to an older version
  $('btnMe').onclick = function () { if (A.map.onUser) A.map.onUser(); var r = currentReading(); if (r) A.map.centerOn([r.lon, r.lat]); else toast('No current GPS position.'); };
  $('btnHome').onclick = function () {
    if (A.busy) return toast('Finish or cancel the current measurement first.');
    confirmSheet('End survey?', 'Everything you confirmed is already saved. You can resume later.', 'End survey', function () {
      stopGPS(); if (A.session) { A.session.ended = new Date().toISOString(); A.store.put('sessions', A.session); }
      renderHome(); show('home');
    });
  };
  $('actVerify').onclick = function () { if (A.busy) return; if (!A.sel) return featuresSheet('Select a feature to verify'); verifySheet(A.sel); };
  $('actCapture').onclick = function () { if (A.busy) return; captureSheet(); };
  $('actTrace').onclick = function () { if (A.busy) return; traceSheet(); };
  $('actUndo').onclick = undo;
  $('actMore').onclick = function () { if (A.busy && A.busy.kind !== 'trace') return; moreSheet(); };

  /* ------------------------------------------------------------------ sheets: hole & features */
  function holeListSheet() {
    var html = '<h2>' + esc(A.course.name) + ' — holes</h2><div class="list">' + A.course.holes.map(function (h) {
      var p = M.holeProgress(A.records, h, A.courseId);
      return '<button class="item" data-a="h" data-h="' + h.hole + '"><div class="t">Hole ' + h.hole + (h.hole === A.hole.hole ? ' (current)' : '') + '</div><div class="s">' + holeStatusText(p) + '</div><div class="prog"><i style="width:' + Math.round(100 * p.done / Math.max(1, p.total)) + '%"></i></div></button>';
    }).join('') + '</div>';
    sheet(html, { h: function (b) { closeSheet(); showHole(+b.getAttribute('data-h')); } });
  }
  function holeStatusText(p) {
    var lbl = { not_surveyed: 'Not surveyed', partial: 'Partially surveyed', complete: 'All features accounted for', needs_review: 'Needs review' }[p.status];
    return lbl + ' · ' + p.done + '/' + p.total + ' features' + (p.counts.correction_proposed ? ' · ' + p.counts.correction_proposed + ' proposed' : '') + (p.missing_open ? ' · ' + p.missing_open + ' missing-data item' + (p.missing_open > 1 ? 's' : '') : '');
  }
  function featuresSheet(title) {
    var recs = holeRecords();
    var rows = allFeatures().map(function (f) {
      var st = M.featureStatus(recs, f.properties.id, A.hole);
      return '<button class="item" data-a="f" data-id="' + esc(f.properties.id) + '"><div class="t">' + esc(classLabel(f.properties['class'])) + (f.properties.tee_sets && f.properties.tee_sets.length ? ' (' + esc(f.properties.tee_sets.join('/')) + ')' : '') + (f.added ? ' — added' : '') + '</div><div class="s">' + esc(f.properties.id) + ' ' + statusChip(st) + '</div></button>';
    });
    var miss = M.missingItems(A.hole).map(function (m) {
      var st = M.featureStatus(recs, m.id, A.hole);
      return '<div class="item"><div class="t">' + esc(m.label) + '</div><div class="s">' + statusChip(st) + ' Not mapped in the existing data (not fabricated).</div><div class="row"><button data-a="na" data-id="' + m.id + '">Not applicable</button><button data-a="addm" data-cls="' + m.cls + '" data-tee="' + esc(m.teeSet || '') + '">Add it</button></div></div>';
    });
    sheet('<h2>' + esc(title || 'Hole ' + A.hole.hole + ' features') + '</h2><div class="list">' + rows.join('') + '</div>' + (miss.length ? '<h2 style="margin-top:14px">Missing data</h2><div class="list">' + miss.join('') + '</div>' : '') + '<div class="row"><button data-a="x">Close</button></div>',
      { f: function (b) { closeSheet(); select(b.getAttribute('data-id')); var f = findFeature(A.sel); if (f) A.map.fit(G.vertices(f.geometry).length > 1 ? G.vertices(f.geometry) : [f.geometry.coordinates, f.geometry.coordinates], 90); },
        na: function (b) { markNA(b.getAttribute('data-id')); },
        addm: function (b) { closeSheet(); addSheet(b.getAttribute('data-cls'), b.getAttribute('data-tee')); }, x: closeSheet });
  }
  function featureSheet(id) {
    var f = findFeature(id); if (!f) return;
    var recs = A.records.filter(function (r) { return r.course === A.courseId && r.hole === A.hole.hole && r.featureId === id; }).sort(function (a, b) { return a.created < b.created ? 1 : -1; });
    var st = M.featureStatus(holeRecords(), id, A.hole), p = f.properties, cls = p['class'], haz = f.geometry.type !== 'Point' && !f.added && ['bunker', 'water', 'tee'].indexOf(cls) >= 0;
    if (p.survey) recs = recs.concat(A.records.filter(function (r) { return r.id === p.survey.record; }));
    var hist = recs.map(function (r) {
      return '<div class="item"><div class="t">' + esc(opLabel(r)) + (r.status !== 'active' ? ' (withdrawn)' : '') + '</div><div class="s">' + fmtTime(r.updated) + ' · ' + esc(r.method || '') + (r.quality ? ' ' + tierChip(r.quality.tier) : '') +
        (r.displacement ? ' · moved ' + r.displacement.max_m + ' m (' + r.displacement.size + ')' : '') + (r.sim ? ' · SIMULATED' : '') + (M.conflictOf(r, A.hole) ? '<br><b>Conflict:</b> ' + esc(M.conflictOf(r, A.hole)) : '') + (r.notes ? '<br>' + esc(r.notes) : '') + '</div></div>';
    }).join('') || '<p>No survey records yet.</p>';
    var canEdit = A.hole.imagery && A.hole.imagery.editing;
    sheet('<h2>' + esc(classLabel(p['class'])) + ' ' + esc(id) + '</h2>' + statusChip(st) + surveyedBox(f) +
      '<table class="kv"><tr><td>Source</td><td>' + esc(f.added ? 'Added in survey' : (p.source_ref || '') + ' ' + (p.source_licence || '')) + '</td></tr><tr><td>Data status</td><td>' + esc(p.geometry_status || '') + '</td></tr>' +
      (p.tee_sets ? '<tr><td>Tee sets</td><td>' + esc((p.tee_sets || []).join(', ') || 'not assigned') + '</td></tr>' : '') + '<tr><td>Geometry</td><td>' + f.geometry.type + '</td></tr></table>' +
      '<div class="grid2" style="margin-top:10px"><button data-a="v">Verify</button><button data-a="c">' + (f.geometry.type === 'Point' ? 'Capture new position' : haz ? 'Reshaped: trace outline' : 'Trace outline') + '</button>' +
      (haz && cls !== 'tee' ? '<button data-a="m">Moved: trace at new place</button>' : '') + (cls === 'tee' ? '<button data-a="tp">Capture tee point and colours</button>' : '') +
      '<button data-a="e"' + (canEdit ? '' : ' disabled') + '>Edit on map (desktop)</button><button data-a="r">' + (haz ? 'Gone: propose removal' : 'Propose removal') + '</button><button data-a="ph">Add photo</button><button data-a="n">Note / flag for field check</button><button data-a="x">Close</button></div>' +
      (canEdit ? '' : '<p>Desktop editing needs calibrated imagery; it is off for this hole.</p>') +
      (A.hooks.photosOf ? A.hooks.photosOf(id) : '') + '<h2 style="margin-top:12px">History</h2><div class="list">' + hist + '</div>',
      { v: function () { verifySheet(id); }, c: function () { closeSheet(); if (f.geometry.type === 'Point') captureSheet(); else if (haz) beginCorrection(f, 'reshape'); else traceSheet(); },
        m: function () { closeSheet(); beginCorrection(f, 'move'); }, tp: function () { closeSheet(); teePointSheet(id); }, ph: function () { closeSheet(); A.hooks.photo({ featureId: id }); },
        e: function () { closeSheet(); startEdit(id); }, r: function () { removalSheet(id); }, n: function () { flagSheet(id); }, x: closeSheet });
  }
  function surveyedBox(f) {
    var s = f.properties.survey; if (!s) return '';
    return '<div class="okbox"><b>Surveyed ' + esc(s.date) + ' (±' + s.accuracy_m.toFixed(1) + ' m) and already in the map.</b> No need to survey it again.</div>';
  }
  function beginCorrection(f, change) {
    var go = function () { needGps(function () { startTrace({ mode: 'update', featureId: f.properties.id, cls: f.properties['class'], geomType: f.geometry.type, change: change }); }); };
    var s = f.properties.survey;
    if (s) confirmSheet('Survey it again?', esc(f.properties.id) + ' was surveyed on ' + esc(s.date) + ' and is already in the map. Only continue if it really changed since.', 'Survey again', go);
    else go();
  }
  function teePointSheet(relatedId, sets) {
    sheet('<h2>Capture a tee</h2><p>Stand in the middle of the tee box. Tick every colour you see on it.</p><div id="tpX"></div><div class="opts"><button data-a="go" class="primary">Capture point here</button><button data-a="tr">Walk its edge instead</button><button data-a="x">Cancel</button></div>',
      { x: closeSheet, go: function () { var ex = readExtra(); closeSheet(); needGps(function () { runCapture({ mode: 'add', cls: 'tee', teeSets: ex.teeSets, related: relatedId || null }); }); },
        tr: function () { var ex = readExtra(); closeSheet(); needGps(function () { startTrace({ mode: 'add', cls: 'tee', teeSets: ex.teeSets, geomType: 'Polygon' }); }); } });
    renderExtra('tee', $('tpX'), sets);
  }
  function opLabel(r) {
    if (M.appliedAs(r, A.course && A.course.byHole[r.hole])) return 'Surveyed; in the map as ' + M.appliedAs(r, A.course.byHole[r.hole]);
    return { verify: 'Verified — no change (' + (r.verification && r.verification.method) + ')', add: 'Added feature', update: r.partial ? 'Partial trace' : (r.change === 'move' ? 'Moved' : r.change === 'reshape' ? 'Reshaped' : 'Correction proposed') + (r.replaces ? ' (joins ' + r.replaces.join(', ') + ')' : ''), remove: 'Removal proposed', not_applicable: 'Not applicable', flag: 'Flagged for field verification' }[r.op] +
      (r.approval && r.approval.status !== 'none' && r.approval.status !== 'proposed' ? ' — ' + r.approval.status.replace('_', ' ') : '');
  }

  /* ------------------------------------------------------------------ record creation */
  function baseRec(f, extra) {
    return Object.assign({ course: A.courseId, hole: A.hole.hole, holeVersion: A.hole.version, sessionId: A.session && A.session.id, sim: A.mode === 'sim',
      feature: f && !f.added ? f : (f ? { properties: f.properties, geometry: f.geometry } : null),
      target: A.target && A.target.hole === A.hole.hole ? Object.assign({ plan: A.target.plan, id: A.target.id }, A.target.finding ? { finding: A.target.finding } : null) : null }, extra);
  }
  function commit(rec, msg, quiet) {
    return saveRecord(rec).then(function () { refreshMapData(); updateSel(); toast(msg || 'Saved ✓'); if (A.hooks.saved && !quiet) A.hooks.saved(rec); return rec; })
      .catch(function (e) { toast('NOT SAVED: ' + e.message, 6000); throw e; });
  }
  function markNA(id) {
    var rec = M.createRecord(baseRec(null, { op: 'not_applicable', featureId: id, featureClass: id.split(':')[1], notes: 'Marked not applicable in the field' }));
    commit(rec, 'Marked not applicable ✓').then(function () { featuresSheet(); });
  }

  /* Verify */
  function verifySheet(id) {
    var f = findFeature(id); if (!f) return;
    var r = currentReading(), d = null;
    if (r) { var P = A.map.plane, g = G.toPlane(P, f.geometry), q = P.fwd([r.lon, r.lat]); d = { inside: G.geomDist(q, g), edge: G.edgeDist(q, g) }; }
    var tees = f.properties['class'] === 'tee' ? '<label>Tee markers seen on this tee today:</label><div class="grid2">' + A.course.tee_sets.map(function (s) { return '<label><input type="checkbox" class="teechk" value="' + esc(s) + '"> ' + esc(s) + '</label>'; }).join('') + '</div>' : '';
    sheet('<h2>Verify ' + esc(classLabel(f.properties['class'])) + ' ' + esc(id) + '</h2><p>Mark as <b>Verified — No Change Required</b>. No new coordinates are needed; the existing geometry is kept unchanged.</p>' + tees +
      '<label>Notes (optional)<textarea id="vNotes" rows="2"></textarea></label><div class="opts">' +
      '<button data-a="vis" class="primary">Looks right — visual check</button>' +
      '<button data-a="gps"' + (r ? '' : ' disabled') + '>Confirmed with GPS' + (r ? ' (' + TIER_SHAPE[GP.tier(r.acc, A.cfg)] + ' ±' + r.acc.toFixed(1) + ' m; you are ' + (d.inside === 0 ? 'inside it, ' + d.edge.toFixed(1) + ' m from its edge' : d.inside.toFixed(1) + ' m from it') + ')' : ' — needs a current GPS fix') + '</button>' +
      '<button data-a="x">Cancel</button></div>',
      { x: closeSheet, vis: function () { doVerify(f, 'visual', null, null); }, gps: function () { doVerify(f, 'gps', currentReading(), d); } });
  }
  function doVerify(f, method, r, d) {
    var notes = ($('vNotes') || {}).value || '', tees = [].slice.call(document.querySelectorAll('.teechk:checked')).map(function (x) { return x.value; });
    var p = Promise.resolve(null);
    if (method === 'gps') {
      if (!r) return toast('No current GPS fix.');
      var m = { schema: M.SCHEMA.measurement, id: M.uid('mea'), kind: 'verify-point', course: A.courseId, hole: A.hole.hole, featureId: f.properties.id, sessionId: A.session && A.session.id, sim: A.mode === 'sim', created: new Date().toISOString(), readings: [r], result: { lon: G.round7([r.lon, r.lat])[0], lat: G.round7([r.lon, r.lat])[1], acc: r.acc, quality: GP.tier(r.acc, A.cfg) } };
      p = saveMeasurement(m);
    }
    p.then(function (m) {
      var rec = M.createRecord(baseRec(f, { op: 'verify', method: method === 'gps' ? 'gps-point' : 'visual', source: 'field', notes: notes, teeSets: tees.length ? tees : null,
        measurementIds: m ? [m.id] : [], quality: m ? { tier: m.result.quality, median_acc_m: r.acc, n: 1 } : null,
        verification: { method: method, at: new Date().toISOString(), position: m ? [m.result.lon, m.result.lat] : null, acc_m: m ? r.acc : null,
          dist_to_feature_m: d ? Math.round(d.inside * 10) / 10 : null, dist_to_edge_m: d ? Math.round(d.edge * 10) / 10 : null } }));
      closeSheet(); return commit(rec, 'Verified ✓ saved');
    });
  }

  /* Capture (point) */
  function pointClasses() { return Object.keys(M.CLASSES).filter(function (k) { return M.CLASSES[k].geoms.indexOf('Point') >= 0 && k !== 'pin'; }); }
  function captureSheet() {
    var f = A.sel && findFeature(A.sel), isPt = f && f.geometry.type === 'Point';
    var html = '<h2>Capture a GPS point</h2><p>Stand still on the spot. Averaged capture collects readings for ' + A.cfg.avg_duration_s + ' s.</p><div class="opts">';
    if (isPt) html += '<button data-a="corr" class="primary">Correct the position of ' + esc(classLabel(f.properties['class'])) + ' ' + esc(f.properties.id) + '</button>';
    html += '<label>Or add a new point feature' + (f && !isPt ? ' (linked to ' + esc(f.properties.id) + ')' : '') + ':</label><select id="cCls">' + pointClasses().map(function (k) { return '<option value="' + k + '"' + (f && f.properties['class'] === 'green' && k === 'green_ref' ? ' selected' : '') + '>' + esc(M.CLASSES[k].label) + '</option>'; }).join('') + '</select>' +
      '<div id="cExtra"></div><button data-a="new">Add new point feature</button>' +
      '<label><input type="checkbox" id="cQuick"> Quick capture (single current reading) instead of averaged</label><button data-a="x">Cancel</button></div>';
    sheet(html, {
      x: closeSheet,
      corr: function () { var q = $('cQuick').checked; closeSheet(); needGps(function () { runCapture({ mode: 'update', feature: f, quick: q }); }); },
      'new': function () {
        var cls = $('cCls').value, ex = readExtra(cls), q = $('cQuick').checked; closeSheet();
        needGps(function () { runCapture({ mode: 'add', cls: cls, role: ex.role, teeSets: ex.teeSets, related: f && !isPt ? f.properties.id : null, quick: q }); });
      }
    });
    $('cCls').onchange = function () { renderExtra(this.value, $('cExtra')); }; renderExtra($('cCls').value, $('cExtra'));
  }
  function renderExtra(cls, el, tee) {
    var c = M.CLASSES[cls] || {};
    el.innerHTML = (c.roles ? '<label>Which point?<select id="xRole">' + c.roles.map(function (r) { return '<option>' + esc(r) + '</option>'; }).join('') + '</select></label>' : '') +
      (c.teeSets ? '<label>Tee colours on this box (tick all; none = unknown)</label><div class="grid2">' + A.course.tee_sets.map(function (s) { return '<label><input type="checkbox" class="xTee" value="' + esc(s) + '"' + ([].concat(tee || []).indexOf(s) >= 0 ? ' checked' : '') + '> ' + esc(s) + '</label>'; }).join('') + '</div>' : '');
  }
  function readExtra() { var r = $('xRole'), t = [].map.call(document.querySelectorAll('.xTee:checked'), function (x) { return x.value; }); return { role: r ? r.value : null, teeSets: t.length ? t : null }; }

  function wakeLock(on) {
    try {
      if (on && navigator.wakeLock && !A.wl) navigator.wakeLock.request('screen').then(function (l) { A.wl = l; }).catch(function () {});
      if (!on && A.wl) { A.wl.release(); A.wl = null; }
    } catch (e) { /* optional */ }
  }
  function runCapture(target) {
    if (target.quick) return quickCapture(target);
    var b = A.busy = { kind: 'avg', target: target, buf: [], start: Date.now(), dur: A.cfg.avg_duration_s * 1000, done: false };
    b.collect = function (r) { if (!b.done) { b.buf.push(r); avgHud(); } };
    wakeLock(true);
    b.timer = setInterval(function () { if (!b.done && Date.now() - b.start >= b.dur) { b.done = true; avgHud(); } else avgHud(); }, 500);
    avgHud();
  }
  function avgHud() {
    var b = A.busy; if (!b || b.kind !== 'avg') return;
    var res = GP.average(b.buf, A.cfg), el = (Date.now() - b.start) / 1000;
    b.res = res;
    var stab = res.n ? (res.movement ? '<b>Movement detected</b>' : res.spread_m <= 1.5 ? 'Stable' : 'Some scatter') + ' (spread ' + res.spread_m + ' m)' : '—';
    $('hud').hidden = false; $('actions').hidden = true;
    $('hud').innerHTML = '<b>' + (b.done ? 'Averaging finished' : 'Averaging… stand still') + '</b>' +
      '<div class="stat"><span class="k">Usable readings</span><span>' + res.n + ' of ' + b.buf.length + (res.rejected && Object.keys(res.rejected).length ? ' (left out: ' + Object.keys(res.rejected).map(function (k) { return res.rejected[k] + ' ' + k.replace('_', ' '); }).join(', ') + ')' : '') + '</span>' +
      '<span class="k">Elapsed</span><span>' + Math.min(el, b.dur / 1000).toFixed(0) + ' / ' + (b.dur / 1000) + ' s</span>' +
      '<span class="k">Reported accuracy</span><span>' + (res.n ? '±' + fmtAcc(res.median_acc_m) + ' (median)' : '—') + '</span>' +
      '<span class="k">Estimated position</span><span class="mono">' + (res.n ? res.lat.toFixed(7) + ', ' + res.lon.toFixed(7) : '—') + '</span>' +
      '<span class="k">Stability</span><span>' + stab + '</span>' +
      '<span class="k">Quality</span><span>' + (res.n ? tierChip(res.quality) + (res.notes.length ? ' ' + esc(res.notes.join(', ')) : '') : '—') + '</span></div>' +
      '<p style="font-size:13px;color:var(--dim);margin:4px 0">Device-reported accuracy, not survey-grade. Repeated readings are correlated: averaging does not remove systematic GPS error.</p>' +
      '<div class="row">' + (b.done ? '<button id="hAccept" class="primary"' + (res.n ? '' : ' disabled') + '>Accept</button><button id="hExt">Extend +' + A.cfg.avg_extend_s + ' s</button><button id="hRetry">Retry</button>' : '') + '<button id="hCancel">Cancel</button></div>';
    if (b.done) {
      $('hAccept').onclick = function () { finishCapture(b, 'gps-avg'); };
      $('hExt').onclick = function () { b.dur += A.cfg.avg_extend_s * 1000; b.done = false; avgHud(); };
      $('hRetry').onclick = function () { saveRawOnly(b, 'avg-retried'); b.buf = []; b.start = Date.now(); b.dur = A.cfg.avg_duration_s * 1000; b.done = false; avgHud(); };
    }
    $('hCancel').onclick = function () { saveRawOnly(b, 'avg-cancelled'); endBusy(); toast('Capture cancelled (raw readings kept)'); };
    if (res.n) { A.map.data.candidate = { type: 'Point', coordinates: [res.lon, res.lat] }; A.map.draw(); }
  }
  function saveRawOnly(b, kind) {
    if (!b.buf || !b.buf.length) return;
    saveMeasurement({ schema: M.SCHEMA.measurement, id: M.uid('mea'), kind: kind, course: A.courseId, hole: A.hole.hole, sessionId: A.session && A.session.id, sim: A.mode === 'sim', created: new Date().toISOString(), readings: b.buf.slice(), result: null });
  }
  function endBusy() {
    var b = A.busy; if (b && b.timer) clearInterval(b.timer);
    A.busy = null; wakeLock(false); $('hud').hidden = true; $('hud').innerHTML = ''; $('actions').hidden = false;
    A.map.data.candidate = null; A.map.data.trace = null; A.map.draw(); if (A.hooks.busy) A.hooks.busy(null);
  }
  function quickCapture(target) {
    var r = currentReading(A.cfg.quick_max_age_s);
    if (r) return finishCapture({ target: target, buf: [r], res: quickResult(r) }, 'gps-quick');
    var b = A.busy = { kind: 'quick', target: target, buf: [], start: Date.now() };
    $('hud').hidden = false; $('actions').hidden = true; $('hud').innerHTML = '<b>Waiting for a current GPS reading…</b><div class="row"><button id="hCancel">Cancel</button></div>';
    $('hCancel').onclick = function () { endBusy(); };
    b.collect = function (x) { if (GP.fresh(x, Date.now(), A.cfg)) { b.collect = null; finishCapture({ target: target, buf: [x], res: quickResult(x) }, 'gps-quick'); } };
    b.timer = setInterval(function () { if (Date.now() - b.start > 15000) { endBusy(); toast('No current GPS reading in 15 s. Nothing saved.', 4000); } }, 1000);
  }
  function quickResult(r) {
    var ll = G.round7([r.lon, r.lat]);
    return { n: 1, raw_n: 1, lon: ll[0], lat: ll[1], median_acc_m: r.acc, spread_m: null, movement: false, uncertainty_m: r.acc, quality: GP.tier(r.acc, A.cfg), notes: ['single reading'], alt_m: isFinite(r.alt) ? r.alt : null, alt_acc_m: isFinite(r.altAcc) ? r.altAcc : null, duration_s: 0, usable: true };
  }
  function finishCapture(b, method) {
    var res = b.res, t = b.target, geom = { type: 'Point', coordinates: [res.lon, res.lat] };
    if (b.timer) clearInterval(b.timer);
    A.busy = { kind: 'review' }; $('actions').hidden = true; $('hud').hidden = true;
    var ckey = 'capture:' + A.courseId;
    A.store.put('drafts', { key: ckey, kind: 'capture', course: A.courseId, hole: A.hole.hole, method: method, readings: b.buf.slice(), res: res, sessionId: A.session && A.session.id, sim: A.mode === 'sim', saved: new Date().toISOString(),
      target: { mode: t.mode, featureId: t.feature ? t.feature.properties.id : null, cls: t.cls || null, role: t.role || null, teeSets: t.teeSets || null, related: t.related || null } });
    A.map.data.candidate = geom; A.map.draw();
    var disp = '';
    if (t.mode === 'update') { var P = A.map.plane, dd = G.dist(P.fwd(t.feature.geometry.coordinates), P.fwd(geom.coordinates)); disp = '<p>Moves the point <b>' + G.fmtDist(dd) + '</b> from its current position (' + (dd < 2 ? 'small adjustment' : dd <= 5 ? 'moderate' : 'substantial discrepancy') + ').</p>'; }
    if (t.mode !== 'update') {
      var sim = M.similar(geom, t.cls, A.course, A.records)[0];
      if (sim) disp = t.cls === 'tee' && !sim.record ? '<p>Inside or beside mapped tee ' + esc(sim.id) + ' (Hole ' + sim.hole + ').</p>' : '<div class="warnbox"><b>Possible duplicate:</b> ' + sim.gap_m + ' m from ' + esc(sim.id) + (sim.surveyed ? ', captured ' + esc(sim.surveyed) : ', already in the map') + '. Discard this one if it is the same.</div>';
      if (t.teeSets) disp += '<p>Tee colours: <b>' + esc(t.teeSets.join(', ')) + '</b></p>';
    }
    var warn = res.quality === 'red' ? '<div class="badbox">Poor quality. It will be saved as a flagged draft and cannot be approved. Consider Retry in a clearer spot.</div>' : res.quality === 'orange' ? '<div class="warnbox">Fair quality: treat with caution.</div>' : '';
    sheet('<h2>' + (t.mode === 'update' ? 'Save corrected position?' : 'Save new ' + esc(classLabel(t.cls)) + '?') + '</h2>' + tierChip(res.quality) + ' ±' + fmtAcc(res.median_acc_m) + ' · ' + res.n + ' reading' + (res.n > 1 ? 's' : '') + disp + warn +
      '<label>Notes (optional)<textarea id="cNotes" rows="2"></textarea></label><div class="row"><button data-a="d">Discard</button><button data-a="s" class="primary">Save</button></div>',
      { $modal: true, d: function () { closeSheet(); saveRawOnly(b, 'capture-discarded'); A.store.del('drafts', ckey); endBusy(); toast('Discarded (raw readings kept)'); },
        s: function () {
          var notes = $('cNotes').value; closeSheet();
          var m = { schema: M.SCHEMA.measurement, id: M.uid('mea'), kind: method === 'gps-avg' ? 'averaged' : 'quick', course: A.courseId, hole: A.hole.hole, sessionId: A.session && A.session.id, sim: A.mode === 'sim', created: new Date().toISOString(), readings: b.buf.slice(), result: res, config: { duration_s: A.cfg.avg_duration_s, reject_acc_m: A.cfg.avg_reject_acc_m } };
          saveMeasurement(m).then(function () {
            var q = { tier: res.quality, median_acc_m: res.median_acc_m, n: res.n, spread_m: res.spread_m, movement: res.movement, uncertainty_m: res.uncertainty_m, notes: res.notes, alt_m: res.alt_m, alt_acc_m: res.alt_acc_m };
            var rec = t.mode === 'update' ? M.createRecord(baseRec(t.feature, { op: 'update', proposed: geom, method: method, source: 'field', measurementIds: [m.id], quality: q, notes: notes }))
              : M.createRecord(baseRec(null, { op: 'add', featureId: M.newFeatureId(A.hole.hole, t.cls), featureClass: t.cls, proposed: geom, method: method, source: 'field', measurementIds: [m.id], quality: q, notes: notes, role: t.role, teeSets: t.teeSets, related: t.related }));
            if (res.quality === 'red') rec = M.revise(rec, { approval: { status: 'needs_review', at: null, note: 'poor GPS quality (draft)' } }, 'flag-poor-quality');
            endBusy(); return A.store.del('drafts', ckey).then(function () { return commit(rec); }).then(function () { if (rec.op === 'add') select(rec.featureId); });
          }).catch(function (e) { endBusy(); toast('NOT SAVED: ' + e.message, 6000); });
        } }, { noBack: true });
  }

  /* Trace */
  // Standard method on every course (owner, 24 Dec 2026): bunkers are walked on the grass, never in the sand. The outline comes out
  // slightly large on purpose; nothing is moved inward and the raw readings are kept.
  var WALK = { bunker: 'Stay on the grass, phone close to the sand. Back where you started? Tap Stop.', water: 'Stay on dry, safe ground. Back where you started? Tap Stop.',
    tree_line: 'Walk along the trunks. Tap Stop at the end.', cleared_area: 'Walk around the cleared ground. Back where you started? Tap Stop.', fairway: 'Walk along the edge of the short grass. Part of it is fine: tap Stop.' };
  function traceClasses() { return Object.keys(M.CLASSES).filter(function (k) { var g = M.CLASSES[k].geoms; return (g.indexOf('Polygon') >= 0 || g.indexOf('LineString') >= 0) && k !== 'centerline'; }); }
  function traceSheet() {
    var f = A.sel && findFeature(A.sel), isOutline = f && f.geometry.type !== 'Point';
    sheet('<h2>Trace while walking</h2><div class="warnbox">Keep this app open with the screen on: iOS stops GPS when the screen locks or you switch apps. Stay out of unsafe, restricted or environmentally sensitive areas — a partial trace is fine.<br><b>Bunkers:</b> walk around the outside on the grass, phone as close to the sand as is safe. Do not enter the sand.</div><div class="opts">' +
      (isOutline ? '<button data-a="corr" class="primary">Trace the outline of ' + esc(classLabel(f.properties['class'])) + ' ' + esc(f.properties.id) + ' (all or part)</button>' : '') +
      '<label>Or trace a new feature:</label><select id="tCls">' + traceClasses().map(function (k) { return '<option value="' + k + '">' + esc(M.CLASSES[k].label) + '</option>'; }).join('') + '</select><div id="tExtra"></div>' +
      '<button data-a="new">Start new trace</button><button data-a="x">Cancel</button></div>',
      { x: closeSheet, corr: function () { closeSheet(); beginCorrection(f, f.properties['class'] === 'bunker' || f.properties['class'] === 'water' || f.properties['class'] === 'tee' ? 'reshape' : null); },
        'new': function () { var cls = $('tCls').value, ex = readExtra(); closeSheet(); needGps(function () { startTrace({ mode: 'add', cls: cls, role: ex.role, teeSets: ex.teeSets, geomType: M.CLASSES[cls].geoms.indexOf('Polygon') >= 0 ? 'Polygon' : 'LineString' }); }); } });
    $('tCls').onchange = function () { renderExtra(this.value, $('tExtra')); };
  }
  function draftKey() { return 'trace:' + A.courseId; }
  function startTrace(target, raw) {
    var b = A.busy = { kind: 'trace', target: target, raw: raw || [], paused: false, hole: A.hole.hole, started: new Date().toISOString() };
    if (raw) b.raw.push({ mark: 'interrupted', t: Date.now() });
    b.collect = function (r) { if (b.paused) return; b.raw.push(r); traceUpdate(); };
    wakeLock(true);
    var tf = target.featureId && findFeature(target.featureId);
    if (tf && target.change !== 'move') A.map.fit(G.vertices(tf.geometry), 70);
    if (A.hooks.busy) A.hooks.busy(raw ? null : target);
    traceUpdate(true);
  }
  var lastDraftSave = 0;
  function saveDraft(force) {
    var b = A.busy; if (!b || b.kind !== 'trace') return Promise.resolve();
    var n = b.pr ? b.pr.points.length + ':' + b.raw.length : '';
    if (!force && n.split(':')[0] === String(lastDraftSave).split(':')[0] && Date.now() - (b.lastSaveT || 0) < 5000) return Promise.resolve();
    lastDraftSave = n; b.lastSaveT = Date.now();
    return A.store.put('drafts', { key: draftKey(), kind: 'trace', course: A.courseId, hole: b.hole, target: b.target, raw: b.raw, started: b.started, sessionId: A.session && A.session.id, sim: A.mode === 'sim', saved: new Date().toISOString() });
  }
  function traceUpdate(force) {
    var b = A.busy; if (!b || b.kind !== 'trace') return;
    var pr = GP.processTrace(b.raw, A.cfg); b.pr = pr;
    A.map.data.trace = pr.points.map(function (p, i) { return { lon: p.lon, lat: p.lat, brk: pr.breaks.indexOf(i) >= 0 }; }); A.map.draw();
    var len = 0, P = A.map.plane; for (var i = 1; i < pr.points.length; i++) if (pr.breaks.indexOf(i) < 0) len += G.dist(P.fwd([pr.points[i - 1].lon, pr.points[i - 1].lat]), P.fwd([pr.points[i].lon, pr.points[i].lat]));
    var last = A.gps.last, cur = last && GP.fresh(last, Date.now(), A.cfg);
    if (cur) { var sp = A.map.llToScreen([last.lon, last.lat]); if (sp[0] < 30 || sp[1] < 30 || sp[0] > A.map.W - 30 || sp[1] > A.map.H - 30) A.map.centerOn([last.lon, last.lat]); }
    $('hud').hidden = false; $('actions').hidden = true;
    $('hud').innerHTML = '<b>' + (b.paused ? '⏸ Paused' : '● Recording') + '</b> — ' + esc(classLabel(b.target.cls)) + (b.target.featureId ? ' ' + esc(b.target.featureId) : ' (new)') +
      (WALK[b.target.cls] ? '<div class="tip">' + WALK[b.target.cls] + '</div>' : '') +
      '<div class="stat"><span class="k">Points</span><span>' + pr.points.length + ' · ' + Math.round(len) + ' m walked</span><span class="k">GPS</span><span>' + (cur ? TIER_SHAPE[GP.tier(last.acc, A.cfg)] + ' ±' + fmtAcc(last.acc) : '<b>no current fix</b>') + '</span>' +
      (pr.jumps || pr.gaps ? '<span class="k">Issues</span><span>' + pr.jumps + ' GPS jump(s) left out, ' + pr.gaps + ' interruption(s)</span>' : '') + '</div>' +
      '<div class="row"><button id="tPause">' + (b.paused ? 'Resume' : 'Pause') + '</button><button id="tUndo">Undo point</button><button id="tStop" class="primary">Stop</button></div>';
    $('tPause').onclick = function () { b.paused = !b.paused; if (!b.paused && !A.gps.on) startGPS(); b.raw.push({ mark: b.paused ? 'pause' : 'resume', t: Date.now() }); saveDraft(true); traceUpdate(); };
    $('tUndo').onclick = undo;
    $('tStop').onclick = function () { saveDraft(true); traceReview(); };
    saveDraft(force);
  }
  document.addEventListener('visibilitychange', function () {
    var b = A.busy;
    if (document.hidden && b && b.kind === 'trace') { b.raw.push({ mark: 'interrupted', t: Date.now() }); saveDraft(true); }
    if (!document.hidden && b && b.kind === 'trace') { toast('Recording was interrupted while the app was in the background. The gap is marked.', 5000); traceUpdate(); }
  });
  function traceGeom(pr, close) {
    var pts = pr.points.map(function (p) { return [p.lon, p.lat]; });
    if (close) { pts = pts.concat([pts[0]]); return { type: 'Polygon', coordinates: [pts] }; }
    return { type: 'LineString', coordinates: pts };
  }
  function traceReview() {
    var b = A.busy, pr = GP.processTrace(b.raw, A.cfg); b.pr = pr; b.paused = true;
    var isPoly = b.target.geomType === 'Polygon' || b.target.geomType === 'MultiPolygon', n = pr.points.length, P = A.map.plane;
    var closeOk = isPoly && n >= 3, why = '';
    b.untangle = null;
    if (isPoly && n >= 3) {
      var ring = traceGeom(pr, true).coordinates[0].map(function (c) { return P.fwd(c); }), si = G.selfIntersections(ring, true);
      var gapClose = G.dist(ring[0], ring[ring.length - 2]);
      if (si.length) {
        var un = G.untangle(pr.points.map(function (q) { return P.fwd([q.lon, q.lat]); }), true, 4);
        if (un.crossings === 0 && un.keep.length >= 3) { b.untangle = un.keep; why = 'GPS scatter made ' + si.length + ' small knot(s) in the outline; ' + (pr.points.length - un.keep.length) + ' point(s) will be left out when closing (raw readings kept).'; }
        else { closeOk = false; why = 'The outline crosses itself (' + si.length + ' place' + (si.length > 1 ? 's' : '') + '); save it as partial or resume and fix it.'; }
      } else if (pr.breaks.length) why = 'Note: the trace has ' + pr.breaks.length + ' break(s); closing joins them with straight lines.';
      if (gapClose > 25 && closeOk) why += ' Start and end are ' + Math.round(gapClose) + ' m apart: closing would invent a straight edge. Prefer partial unless that edge is right.';
    } else if (isPoly) why = 'At least 3 points are needed to close a boundary.';
    var lineOk = !isPoly && n >= 2;
    A.map.data.candidate = n >= 2 ? traceGeom(pr, false) : null; A.map.draw();
    sheet('<h2>Review trace</h2><p>' + n + ' points · ' + pr.jumps + ' jump(s) and ' + pr.gaps + ' interruption(s) left out · ' + tierChip(pr.quality) + (pr.median_acc_m ? ' median ±' + fmtAcc(pr.median_acc_m) : '') + '</p>' +
      (why ? '<div class="warnbox">' + esc(why) + '</div>' : '') + '<label>Notes (optional)<textarea id="trNotes" rows="2"></textarea></label><div class="opts">' +
      (isPoly ? '<button data-a="close" class="primary"' + (closeOk ? '' : ' disabled') + '>Close boundary and save</button><button data-a="part"' + (n >= 2 ? '' : ' disabled') + '>Save as partial trace (not closed)</button>' : '<button data-a="line" class="primary"' + (lineOk ? '' : ' disabled') + '>Save line</button>') +
      '<button data-a="res">Resume tracing</button><button data-a="disc" class="danger">Discard trace (raw readings kept)</button></div>',
      { $modal: true, close: function () { saveTrace(true, false); }, part: function () { saveTrace(false, true); }, line: function () { saveTrace(false, !!b.target.edge); },
        res: function () { closeSheet(); if (!A.gps.on) startGPS(); b.paused = false; b.raw.push({ mark: 'resume', t: Date.now() }); traceUpdate(true); },
        disc: function () { confirmSheet('Discard this trace?', 'No feature change is recorded. The raw GPS readings are kept in the measurement history.', 'Discard', function () { saveTraceMeasurement(b, 'trace-discarded').then(function () { return A.store.del('drafts', draftKey()); }).then(function () { endBusy(); toast('Trace discarded'); }); }, true, traceReview); } }, { noBack: true });
  }
  function saveTraceMeasurement(b, kind) {
    var pr = b.pr || GP.processTrace(b.raw, A.cfg);
    return saveMeasurement({ schema: M.SCHEMA.measurement, id: M.uid('mea'), kind: kind, course: A.courseId, hole: b.hole, featureId: b.target.featureId || null, sessionId: A.session && A.session.id, sim: A.mode === 'sim', created: new Date().toISOString(), readings: b.raw.slice(),
      method_note: b.target.cls === 'bunker' ? 'outside edge walked on the grass; not corrected inward' : undefined,
      result: { points: pr.points.length, breaks: pr.breaks, jumps: pr.jumps, gaps: pr.gaps, median_acc_m: pr.median_acc_m, quality: pr.quality, status: pr.status }, config: { min_spacing_m: A.cfg.trace_min_spacing_m, max_acc_m: A.cfg.trace_max_acc_m, jump_speed_mps: A.cfg.trace_jump_speed_mps, gap_s: A.cfg.trace_gap_s } });
  }
  /* A new outline that repeats something already mapped or captured: ask what it is before anything is saved. */
  function similarSheet(list, geom, notes, go) {
    var here = list.filter(function (s) { return s.hole === A.hole.hole; }).slice(0, 4), mapped = here.filter(function (s) { return !s.record; });
    var label = function (s) { return esc(classLabel(s.cls)) + ' ' + esc(s.id) + (s.surveyed ? ' (surveyed ' + esc(s.surveyed) + ')' : ''); };
    var done = here.some(function (s) { return s.surveyed; }), away = list.filter(function (s) { return s.hole !== A.hole.hole; })[0];
    sheet('<h2>Is this one already on the map?</h2><div class="warnbox">Your trace ' + (list[0].overlap ? 'overlaps ' : 'is within ' + list[0].gap_m + ' m of ') + '<b>' + label(list[0]) + '</b>' + (away === list[0] ? ' on Hole ' + away.hole : '') + '. ' +
      (done ? 'It has already been surveyed, so you normally do not need this trace.' : 'Choosing it keeps one record per feature.') + '</div><div class="opts">' +
      here.map(function (s, i) { return '<button data-a="as" data-i="' + i + '"' + (i || done ? '' : ' class="primary"') + '>It is ' + label(s) + ': save as its new outline</button>'; }).join('') +
      (mapped.length > 1 ? '<button data-a="join">It replaces all ' + mapped.length + ' (now one joined ' + esc(classLabel(list[0].cls).toLowerCase()) + ')</button>' : '') +
      '<button data-a="sep">It is a different, new one</button><button data-a="drop"' + (done ? ' class="primary"' : '') + '>Do not save it (raw readings kept)</button><button data-a="back">Back</button></div>',
      { $modal: true, as: function (b) { var s = here[+b.getAttribute('data-i')]; closeSheet(); go({ mode: 'update', featureId: s.id, cls: s.cls, change: 'reshape' }); },
        join: function () { closeSheet(); go({ mode: 'update', featureId: mapped[0].id, cls: mapped[0].cls, change: 'reshape', replaces: mapped.slice(1).map(function (s) { return s.id; }) }); },
        sep: function () { closeSheet(); go(null); },
        drop: function () { closeSheet(); saveTraceMeasurement(A.busy, 'trace-discarded').then(function () { return A.store.del('drafts', draftKey()); }).then(function () { endBusy(); toast('Not saved as a feature (raw readings kept)'); }); },
        back: function () { traceReview(); $('trNotes').value = notes; } }, { noBack: true });
  }
  function saveTrace(close, partial) {
    var b = A.busy, notes = $('trNotes').value, pr = b.pr;
    if (close && b.untangle) { pr = Object.assign({}, pr, { points: b.untangle.map(function (i) { return b.pr.points[i]; }) }); notes = (notes ? notes + '\n' : '') + (b.pr.points.length - b.untangle.length) + ' trace point(s) in small GPS knots left out when closing.'; }
    var geom = traceGeom(pr, close); closeSheet();
    var sims = b.target.mode === 'add' && !partial ? M.similar(geom, b.target.cls, A.course, A.records) : [];
    if (sims.length) return similarSheet(sims, geom, notes, function (t) { if (t) b.target = Object.assign({}, b.target, t); storeTrace(b, geom, partial, notes); });
    storeTrace(b, geom, partial, notes);
  }
  function storeTrace(b, geom, partial, notes) {
    saveTraceMeasurement(b, partial ? 'trace-partial' : 'trace').then(function (m) {
      var q = { tier: b.pr.quality, median_acc_m: b.pr.median_acc_m, n: b.pr.points.length, jumps: b.pr.jumps, gaps: b.pr.gaps };
      var t = b.target, rec;
      if (t.mode === 'update') rec = M.createRecord(baseRec(findFeature(t.featureId), { op: 'update', proposed: geom, method: partial ? 'gps-trace-partial' : 'gps-trace', source: 'field', partial: partial, measurementIds: [m.id], quality: q, notes: notes, change: t.change, replaces: t.replaces, teeSets: t.teeSets || null }));
      else rec = M.createRecord(baseRec(null, { op: 'add', featureId: M.newFeatureId(A.hole.hole, t.cls), featureClass: t.cls, proposed: geom, method: partial ? 'gps-trace-partial' : 'gps-trace', source: 'field', partial: partial, measurementIds: [m.id], quality: q, notes: notes, teeSets: t.teeSets, role: t.role }));
      if (q.tier === 'red') rec = M.revise(rec, { approval: { status: 'needs_review', at: null, note: 'poor GPS quality (draft)' } }, 'flag-poor-quality');
      return A.store.del('drafts', draftKey()).then(function () { endBusy(); return commit(rec, partial ? 'Partial trace saved ✓' : 'Trace saved ✓'); });
    }).catch(function (e) { toast('NOT SAVED: ' + e.message, 6000); });
  }
  function checkDrafts() {
    A.store.get('drafts', 'capture:' + A.courseId).then(function (c) {
      if (!c) return checkTraceDraft();
      if (A.hole.hole !== c.hole) showHole(c.hole);
      var t = c.target; if (t.mode === 'update') { t.feature = findFeature(t.featureId); if (!t.feature) { A.store.del('drafts', c.key); return checkTraceDraft(); } }
      finishCapture({ target: t, buf: c.readings, res: c.res }, c.method);
    });
  }
  function checkTraceDraft() {
    A.store.get('drafts', draftKey()).then(function (d) {
      if (!d || !d.raw) return;
      var pr = GP.processTrace(d.raw, A.cfg);
      sheet('<h2>Unfinished trace found</h2><p>Hole ' + d.hole + ' · ' + esc(classLabel(d.target.cls)) + (d.target.featureId ? ' ' + esc(d.target.featureId) : ' (new)') + ' · ' + pr.points.length + ' points · last saved ' + fmtTime(d.saved) + '</p><div class="opts">' +
        '<button data-a="cont" class="primary">Continue tracing</button><button data-a="rev">Review and save</button><button data-a="disc" class="danger">Discard (raw readings kept)</button><button data-a="later">Decide later</button></div>',
        { later: closeSheet,
          cont: function () { closeSheet(); if (A.hole.hole !== d.hole) showHole(d.hole); needGps(function () { startTrace(d.target, d.raw); }); },
          rev: function () { closeSheet(); if (A.hole.hole !== d.hole) showHole(d.hole); A.busy = { kind: 'trace', target: d.target, raw: d.raw, paused: true, hole: d.hole, started: d.started }; A.busy.collect = function () {}; traceReview(); },
          disc: function () { closeSheet(); var b = { target: d.target, raw: d.raw, hole: d.hole }; saveTraceMeasurement(b, 'trace-discarded').then(function () { return A.store.del('drafts', draftKey()); }).then(function () { toast('Discarded (raw kept)'); }); } }, { noBack: true });
    });
  }

  /* Undo */
  function undo() {
    var b = A.busy;
    if (b && b.kind === 'trace') { b.raw.push({ mark: 'undo', t: Date.now() }); saveDraft(true); traceUpdate(); return; }
    if (b && b.kind === 'draw') { b.points.pop(); A.map.data.candidate = drawGeom(b); A.map.draw(); return; }
    if (b) return;
    var mine = A.records.filter(function (r) { return r.status === 'active' && r.course === A.courseId && A.session && r.sessionId === A.session.id && r.rev === r.revisions.length; })
      .sort(function (x, y) { return x.updated < y.updated ? 1 : -1; });
    if (!mine.length) return toast('Nothing to undo in this session.');
    var r = mine[0];
    confirmSheet('Undo last action?', esc(opLabel(r)) + ' — Hole ' + r.hole + ' ' + esc(r.featureId) + '. It is withdrawn (kept in the history), not deleted.', 'Undo', function () { commit(M.withdraw(r, 'undo'), 'Undone (kept in history)', true).then(function () { if (A.hooks.undone) A.hooks.undone(r); }); });
  }

  /* Remove / flag */
  function removalSheet(id, why) {
    var f = findFeature(id);
    sheet('<h2>Propose removal of ' + esc(id) + '</h2><p>The production record is not deleted; this proposes that the feature is obsolete.</p><label>Reason (required)<textarea id="rmWhy" rows="2">' + esc(why || '') + '</textarea></label><div class="row"><button data-a="x">Cancel</button><button data-a="ok" class="danger">Propose removal</button></div>',
      { x: closeSheet, ok: function () { var w = $('rmWhy').value.trim(); if (!w) return toast('Please give a reason.'); closeSheet(); commit(M.createRecord(baseRec(f, { op: 'remove', method: 'field-observation', source: 'field', notes: w })), 'Removal proposed ✓'); } });
  }
  function flagSheet(id) {
    var f = id && findFeature(id), nid = id || M.newFeatureId(A.hole.hole, 'other');
    sheet('<h2>Note / flag ' + (f ? esc(id) : 'for Hole ' + A.hole.hole) + '</h2><label>Note<textarea id="flNote" rows="3"></textarea></label><div class="row"><button data-a="x">Cancel</button><button data-a="ok" class="primary">Save and flag for field verification</button></div>',
      { x: closeSheet, ok: function () { var n = $('flNote').value.trim(); closeSheet(); commit(M.createRecord(baseRec(f, { op: 'flag', featureId: nid, featureClass: f ? f.properties['class'] : 'other', method: A.mode === 'sim' ? 'note' : 'note', source: 'desktop', notes: n || 'Flagged for field verification' })), 'Flagged ✓'); } });
  }

  /* ------------------------------------------------------------------ desktop editing & drawing */
  function editableGeom(id) {
    var recs = holeRecords().filter(function (r) { return r.proposed && r.featureId === id; }), l = M.latestFor(recs, id);
    return JSON.parse(JSON.stringify(l ? l.proposed.geometry : findFeature(id).geometry));
  }
  function startEdit(id) {
    if (!(A.hole.imagery && A.hole.imagery.editing)) return toast('Desktop editing is off: no calibrated imagery for this hole.', 4000);
    var g = editableGeom(id);
    if (g.type === 'MultiPolygon') return toast('Multi-part outlines cannot be edited here.');
    A.tool = { kind: 'edit', id: id, geometry: g, active: null }; A.busy = { kind: 'edit' };
    rebuildHandles(); editHud();
  }
  function ringOf(t) { return t.geometry.type === 'Polygon' ? t.geometry.coordinates[0] : t.geometry.type === 'LineString' ? t.geometry.coordinates : [t.geometry.coordinates]; }
  function rebuildHandles() {
    var t = A.tool, g = t.geometry, hs = [], r = ringOf(t), closed = g.type === 'Polygon', n = closed ? r.length - 1 : r.length;
    for (var i = 0; i < n; i++) {
      hs.push({ i: i, ll: r[i] });
      if (g.type !== 'Point' && (closed || i < n - 1)) { var j = (i + 1) % (closed ? n : r.length); hs.push({ mid: true, i: i, ll: [(r[i][0] + r[j][0]) / 2, (r[i][1] + r[j][1]) / 2] }); }
    }
    A.map.data.edit = { geometry: g, handles: hs, active: hs.filter(function (h) { return !h.mid && h.i === t.active; })[0] || null }; A.map.draw();
  }
  function onVertexDrag(h, ll) {
    var t = A.tool; if (!t || t.kind !== 'edit' || h.mid) return;
    ll = G.round7(ll); var g = t.geometry, r = ringOf(t);
    if (g.type === 'Point') g.coordinates = ll;
    else { r[h.i] = ll; if (g.type === 'Polygon' && h.i === 0) r[r.length - 1] = ll; }
    t.active = h.i; rebuildHandles();
  }
  function insertVertex(h) {
    var t = A.tool, r = ringOf(t); r.splice(h.i + 1, 0, G.round7(h.ll)); t.active = h.i + 1; rebuildHandles(); editHud();
  }
  function editHud() {
    var t = A.tool; $('hud').hidden = false; $('actions').hidden = true;
    $('hud').innerHTML = '<b>Desktop edit</b> ' + esc(t.id) + ' — drag points; tap a small circle to add a point; tap a point then Delete.<div class="row"><button id="eDel"' + (t.active == null || t.geometry.type === 'Point' ? ' disabled' : '') + '>Delete point</button><button id="eCancel">Cancel</button><button id="eSave" class="primary">Save proposal</button></div>';
    $('eDel').onclick = function () { var r = ringOf(t), closed = t.geometry.type === 'Polygon', min = closed ? 4 : 2; if (r.length - (closed ? 1 : 0) <= min - (closed ? 1 : 0)) return toast('Too few points.'); r.splice(t.active, 1); if (closed) { if (t.active === 0) r[r.length - 1] = r[0]; } t.active = null; rebuildHandles(); editHud(); };
    $('eCancel').onclick = function () { endEdit(); };
    $('eSave').onclick = function () {
      var g = t.geometry, P = A.map.plane;
      if (g.type === 'Polygon' && G.selfIntersections(g.coordinates[0].map(function (c) { return P.fwd(c); }), true).length) return toast('The outline crosses itself; fix it before saving.', 4000);
      var f = findFeature(t.id), added = f.added;
      var rec = M.createRecord(baseRec(added ? { properties: f.properties, geometry: f.geometry } : f, { op: 'update', proposed: g, method: 'desktop', source: 'desktop', notes: 'Desktop edit on ' + (A.course.imagery ? A.course.imagery.label : 'map') }));
      endEdit(); commit(rec, 'Desktop proposal saved ✓');
    };
  }
  function endEdit(silent) { if (A.tool && (A.tool.kind === 'edit' || A.tool.kind === 'draw')) { A.tool = null; A.busy = null; if (A.map) { A.map.data.edit = null; A.map.data.candidate = null; A.map.draw(); } $('hud').hidden = true; $('actions').hidden = false; } else if (!silent) { $('hud').hidden = true; } }
  function addSheet(cls, tee) {
    var canDraw = A.hole.imagery && A.hole.imagery.editing;
    sheet('<h2>Add a missing feature</h2><label>Feature type<select id="aCls">' + Object.keys(M.CLASSES).filter(function (k) { return k !== 'centerline' && k !== 'pin'; }).map(function (k) { return '<option value="' + k + '"' + (k === cls ? ' selected' : '') + '>' + esc(M.CLASSES[k].label) + '</option>'; }).join('') + '</select></label><div id="aExtra"></div><div class="opts">' +
      '<button data-a="cap">Capture a GPS point here</button><button data-a="tr">Trace it while walking</button><button data-a="draw"' + (canDraw ? '' : ' disabled') + '>Draw on the aerial map (desktop)</button><button data-a="x">Cancel</button></div>' + (canDraw ? '' : '<p>Drawing needs calibrated imagery; off for this hole.</p>'),
      { x: closeSheet,
        cap: function () { var c = $('aCls').value, ex = readExtra(); if (M.CLASSES[c].geoms.indexOf('Point') < 0) return toast('This feature type is an outline: trace or draw it.'); closeSheet(); needGps(function () { runCapture({ mode: 'add', cls: c, role: ex.role, teeSets: ex.teeSets }); }); },
        tr: function () { var c = $('aCls').value, ex = readExtra(), gs = M.CLASSES[c].geoms; if (gs.indexOf('Polygon') < 0 && gs.indexOf('LineString') < 0) return toast('This feature type is a point: capture it.'); closeSheet(); needGps(function () { startTrace({ mode: 'add', cls: c, role: ex.role, teeSets: ex.teeSets, geomType: gs.indexOf('Polygon') >= 0 ? 'Polygon' : 'LineString' }); }); },
        draw: function () { var c = $('aCls').value, ex = readExtra(); closeSheet(); startDraw(c, ex); } });
    $('aCls').onchange = function () { renderExtra(this.value, $('aExtra')); }; renderExtra($('aCls').value, $('aExtra'), tee);
  }
  function startDraw(cls, ex) {
    var gs = M.CLASSES[cls].geoms;
    A.tool = { kind: 'draw', cls: cls, ex: ex, points: [], geomType: gs[0] }; A.busy = A.tool; drawHud();
  }
  function drawGeom(t) {
    var p = t.points; if (!p.length) return null;
    if (t.geomType === 'Point') return { type: 'Point', coordinates: G.round7(p[p.length - 1]) };
    if (t.geomType === 'Polygon' && p.length >= 3) return { type: 'Polygon', coordinates: [p.map(G.round7).concat([G.round7(p[0])])] };
    return p.length >= 2 ? { type: 'LineString', coordinates: p.map(G.round7) } : { type: 'Point', coordinates: G.round7(p[0]) };
  }
  function drawHud() {
    var t = A.tool; $('hud').hidden = false; $('actions').hidden = true;
    $('hud').innerHTML = '<b>Draw ' + esc(classLabel(t.cls)) + '</b> (' + t.geomType + ') — tap the map to place ' + (t.geomType === 'Point' ? 'the point' : 'points') + '. ' + t.points.length + ' placed.<div class="row"><button id="dUndo">Undo point</button><button id="dCancel">Cancel</button><button id="dSave" class="primary">Save proposal</button></div>';
    $('dUndo').onclick = function () { t.points.pop(); A.map.data.candidate = drawGeom(t); A.map.draw(); drawHud(); };
    $('dCancel').onclick = function () { endEdit(); };
    $('dSave').onclick = function () {
      var g = drawGeom(t), need = { Point: 1, LineString: 2, Polygon: 3 }[t.geomType];
      if (!g || t.points.length < need) return toast('Place at least ' + need + ' point(s).');
      if (g.type === 'Polygon' && G.selfIntersections(g.coordinates[0].map(function (c) { return A.map.plane.fwd(c); }), true).length) return toast('The outline crosses itself.');
      var rec = M.createRecord(baseRec(null, { op: 'add', featureId: M.newFeatureId(A.hole.hole, t.cls), featureClass: t.cls, proposed: g, method: 'desktop', source: 'desktop', role: t.ex.role, teeSets: t.ex.teeSets, notes: 'Drawn on ' + (A.course.imagery ? A.course.imagery.label : 'map') }));
      endEdit(); commit(rec, 'Desktop feature saved ✓').then(function () { select(rec.featureId); });
    };
  }

  /* ------------------------------------------------------------------ more menu, layers, measure, simulation */
  function moreSheet() {
    var sim = A.mode === 'sim';
    sheet('<h2>More</h2><div class="grid2">' +
      '<button data-a="feat">Features &amp; missing data</button><button data-a="holes">Go to hole…</button>' +
      '<button data-a="add">Add missing feature</button><button data-a="edit"' + (A.sel ? '' : ' disabled') + '>Edit selected on map</button>' +
      '<button data-a="rm"' + (A.sel ? '' : ' disabled') + '>Propose removal</button><button data-a="flag">Note / flag</button><button data-a="photo">Add photo</button>' +
      '<button data-a="meas">Measure distance</button><button data-a="layers">Layers</button>' +
      '<button data-a="rev">Review progress</button><button data-a="bak">Export / backup</button>' +
      (sim ? '<button data-a="simpl">Place sim position (tap map)</button><button data-a="simsc">Sim scenario…</button>' : '') +
      '<button data-a="end">End survey</button><button data-a="x">Close</button></div>',
      { x: closeSheet, feat: function () { featuresSheet(); }, holes: function () { holeListSheet(); }, add: function () { addSheet('bunker'); },
        edit: function () { closeSheet(); startEdit(A.sel); }, rm: function () { removalSheet(A.sel); }, flag: function () { flagSheet(A.sel); }, photo: function () { closeSheet(); A.hooks.photo({ featureId: A.sel }); },
        meas: function () { closeSheet(); A.tool = { kind: 'measure' }; A.map.data.measure = []; measureHud(); }, layers: layersSheet,
        rev: function () { closeSheet(); renderReview(); show('review'); }, bak: function () { closeSheet(); renderBackup(); show('backup'); },
        simpl: function () { closeSheet(); A.tool = { kind: 'simplace' }; $('hud').hidden = false; $('hud').innerHTML = '<b>Tap the map to place the simulated position.</b>'; },
        simsc: simSheet, end: function () { closeSheet(); $('btnHome').onclick(); } });
  }
  function measureHud() {
    var pts = A.map.data.measure || [], tot = 0, P = A.map.plane;
    for (var i = 1; i < pts.length; i++) tot += G.dist(P.fwd(pts[i - 1]), P.fwd(pts[i]));
    var r = currentReading(), fromMe = r && pts.length ? G.dist(P.fwd([r.lon, r.lat]), P.fwd(pts[pts.length - 1])) : null;
    $('hud').hidden = false; $('actions').hidden = true;
    $('hud').innerHTML = '<b>Measure</b> — tap points on the map.<div class="stat"><span class="k">Total</span><span>' + (pts.length > 1 ? G.fmtDist(tot) : '—') + '</span>' + (fromMe != null ? '<span class="k">From me to last point</span><span>' + G.fmtDist(fromMe) + '</span>' : '') + '</div><div class="row"><button id="mClear">Clear</button><button id="mDone" class="primary">Done</button></div>';
    $('mClear').onclick = function () { A.map.data.measure = []; A.map.draw(); measureHud(); };
    $('mDone').onclick = function () { A.tool = null; A.map.data.measure = null; A.map.draw(); $('hud').hidden = true; $('actions').hidden = false; };
  }
  /* The key: the same symbols the map draws, in the words the instructions use. */
  var KEY = [['<circle cx="22" cy="14" r="11" fill="rgba(255,204,51,.2)" stroke="#ffcc33" stroke-width="3" stroke-dasharray="6 4"/>', 'Look here', 'Estimated search area. Nobody has measured it.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="rgba(240,220,160,.4)" stroke="#c8a95a" stroke-width="2" stroke-dasharray="6 4"/>', 'Old map', 'What the map shows now, from before the renovation. White when it is the one to check.'],
    ['<circle cx="22" cy="14" r="12" fill="rgba(41,121,255,.25)" stroke="#2979ff"/><circle cx="22" cy="14" r="6" fill="#2979ff" stroke="#fff" stroke-width="2"/>', 'You (live GPS)', 'The blue line points to the place to look. The ring is how far off GPS may be. Gray means the position is old.'],
    ['<path d="M22 5l9 9-9 9-9-9z" fill="#ff4081" stroke="#fff" stroke-width="2"/>', 'Practice position', 'Simulated, not your real position.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="none" stroke="#ff9100" stroke-width="4"/>', 'Captured by you', 'New GPS outline or point, marked F. P means part of an outline.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="none" stroke="#00e5ff" stroke-width="4"/>', 'Surveyed, in the map', 'Measured earlier and already built in, marked S. No need to do it again.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="none" stroke="#00e676" stroke-width="4"/>', 'Approved', 'Approved by you, not yet in the map, marked ✓.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="none" stroke="#ff1744" stroke-width="4" stroke-dasharray="3 5"/>', 'Needs review', 'Something to sort out, or proposed for removal, marked !.'],
    ['<rect x="5" y="5" width="34" height="18" rx="8" fill="rgba(161,136,127,.25)" stroke="#d7b8a8" stroke-width="2" stroke-dasharray="2 5"/>', 'Estimate', 'Trees reported as cleared. The extent was not surveyed.']];
  function keyHtml() { return '<div class="key">' + KEY.map(function (k) { return '<div><svg viewBox="0 0 44 28" width="44" height="28" aria-hidden="true">' + k[0] + '</svg><span><b>' + k[1] + '</b><small>' + k[2] + '</small></span></div>'; }).join('') + '</div>'; }
  function keySheet() { if (A.busy) return; sheet('<h2>What the map shows</h2>' + keyHtml() + (A.hooks.photoNote ? A.hooks.photoNote() : '') + '<div class="row"><button data-a="x" class="primary">Close</button></div>', { x: closeSheet }); }
  function layersSheet() {
    var L = A.map.layers, names = { imagery: 'Aerial imagery', production: 'Existing production geometry', proposed: 'Proposed survey geometry', approved: 'Reviewed and approved geometry', gps: 'Live GPS position', accuracy: 'GPS accuracy radius', labels: 'Labels and badges', estimates: 'Estimated areas (not surveyed)', targets: 'Checklist: place to look' };
    sheet('<h2>Layers</h2>' + Object.keys(names).map(function (k) { return '<label><input type="checkbox" class="lyr" data-k="' + k + '"' + (L[k] ? ' checked' : '') + '> ' + names[k] + '</label>'; }).join('') +
      keyHtml() +
      (A.course.imagery ? '<p>' + esc(A.course.imagery.label) + ' — ' + esc(A.course.imagery.accuracy_note) + '</p>' : '') + '<div class="row"><button data-a="x" class="primary">Done</button></div>', { x: closeSheet });
    [].forEach.call(document.querySelectorAll('.lyr'), function (c) { c.onchange = function () { L[c.getAttribute('data-k')] = c.checked; A.map.draw(); }; });
  }
  function simSheet() {
    var sc = ['stationary', 'drift', 'poor', 'stale', 'interrupt', 'walk', 'jump'];
    sheet('<h2>Simulation scenario</h2><p>Current: ' + esc(A.simScenario || 'stationary') + '. "walk" follows the selected feature\'s outline.</p><div class="grid2">' + sc.map(function (s) { return '<button data-a="s" data-s="' + s + '">' + s + '</button>'; }).join('') + '</div><div class="row"><button data-a="x">Close</button></div>',
      { x: closeSheet, s: function (b) { setSimScenario(b.getAttribute('data-s')); closeSheet(); } });
  }
  function setSimScenario(s) {
    A.simScenario = s;
    if (A.gps.src && A.gps.src.scenario !== undefined) {
      A.gps.src.scenario = s;
      if (s === 'walk') { var f = A.sel && findFeature(A.sel); var path = f ? (f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.type === 'LineString' ? f.geometry.coordinates : null) : null; A.gps.src.setPath(path); if (!path) toast('Select an outline first for "walk".'); }
    }
    toast('Simulation: ' + s);
  }
  A.setSimScenario = setSimScenario;

  /* ------------------------------------------------------------------ review & approval */
  function renderReview() {
    var c = A.course; $('reviewTitle').textContent = c.name + ' — progress';
    var prog = c.holes.map(function (h) { return M.holeProgress(A.records, h, A.courseId); });
    var tot = prog.reduce(function (s, p) { return s + p.total; }, 0), done = prog.reduce(function (s, p) { return s + p.done; }, 0);
    var recs = A.records.filter(function (r) { return r.course === A.courseId && r.status === 'active' && ['add', 'update', 'remove', 'flag'].indexOf(r.op) >= 0; }).sort(function (a, b) { return a.hole - b.hole || (a.updated < b.updated ? 1 : -1); });
    var html = '<div class="item"><div class="t">' + esc(c.long_name) + '</div><div class="s">' + done + ' of ' + tot + ' features accounted for · ' + prog.filter(function (p) { return p.status !== 'not_surveyed'; }).length + ' of ' + c.holes.length + ' holes started' + (A.mode === 'sim' ? ' · SIMULATION DATA' : '') + '</div><div class="prog"><i style="width:' + Math.round(100 * done / Math.max(1, tot)) + '%"></i></div></div>' +
      '<div class="row" style="display:flex;gap:8px;margin:8px 0"><button id="rvNext" class="primary" style="flex:1">Continue where I stopped</button></div>' +
      '<h3>Holes</h3><div class="list">' + prog.map(function (p) { return '<button class="item" data-h="' + p.hole + '"><div class="t">Hole ' + p.hole + '</div><div class="s">' + holeStatusText(p) + '</div><div class="prog"><i style="width:' + Math.round(100 * p.done / Math.max(1, p.total)) + '%"></i></div></button>'; }).join('') + '</div>' +
      '<h3>Proposals to review (' + recs.length + ')</h3><div class="list">' + (recs.map(reviewItem).join('') || '<p>None yet.</p>') + '</div>' + landmarkChecks();
    $('reviewBody').innerHTML = html;
    $('rvNext').onclick = function () {
      var start = (A.session && A.session.lastHole) || 1, order = c.holes.map(function (h, i) { return c.holes[(start - 1 + i) % c.holes.length]; });
      var next = order.filter(function (h) { var p = M.holeProgress(A.records, h, A.courseId); return p.status !== 'complete'; })[0];
      openHoleFromReview(next ? next.hole : start);
    };
  }
  function checksHtml(r) {
    return M.checkProposal(r, A.course, A.records).map(function (c) { return '<br><b style="color:var(--' + (c.level === 'stop' ? 'bad' : 'warn') + ')">' + (c.level === 'stop' ? 'Problem: ' : 'Check: ') + esc(c.text) + '</b>'; }).join('');
  }
  function reviewItem(r) {
    var hole = A.course.byHole[r.hole], conf = M.conflictOf(r, hole), applied = M.appliedAs(r, hole);
    return '<div class="item" data-rid="' + r.id + '"><div class="t">Hole ' + r.hole + ' · ' + esc(classLabel(r.featureClass)) + ' ' + esc(r.featureId) + '</div><div class="s">' + esc(opLabel(r)) + ' · ' + esc(r.method || '') + ' · ' + esc(r.source || '') +
      (r.quality ? ' ' + tierChip(r.quality.tier) : '') + (r.displacement ? ' · max ' + r.displacement.max_m + ' m (' + r.displacement.size + ')' : '') + (r.teeSets ? ' · ' + esc(r.teeSets.join(', ')) : '') + (r.partial ? ' · PARTIAL' : '') + (r.sim ? ' · SIMULATED' : '') +
      ' · ' + fmtTime(r.updated) + (conf ? '<br><b style="color:var(--bad)">Conflict: ' + esc(conf) + '</b>' : '') + (applied ? '' : checksHtml(r)) + (r.notes ? '<br>' + esc(r.notes) : '') + '</div><div class="row">' +
      '<button data-act="view">View</button>' + (applied ? '</div></div>' : (r.op === 'flag' ? '' : '<button data-act="ba">Before / after</button>') + (r.partial && r.original && r.original.geometry.type === 'Polygon' ? '<button data-act="combine">Combine with existing</button>' : '') +
      '<button data-act="approve"' + (r.sim ? ' disabled' : '') + '>Approve</button><button data-act="needs_review">Needs review</button><button data-act="rejected">Reject</button></div></div>');
  }
  /* Two small maps of the same place: as it is, and as it would be. Nothing is changed by looking. */
  function beforeAfter(r) {
    var hole = A.course.byHole[r.hole], g = r.proposed && r.proposed.geometry, og = r.original && r.original.geometry, v = (g ? G.vertices(g) : []).concat(og ? G.vertices(og) : []);
    if (!v.length) return toast('Nothing to draw for this record.');
    var P = new G.Plane(v[0][0], v[0][1]), b = G.bbox(v.map(function (c) { return P.fwd(c); })), pad = 12, w = Math.max(b[2] - b[0], b[3] - b[1], 20) + 2 * pad, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    var col = { green: '#4caf50', bunker: '#f0dca0', water: '#4285f4', fairway: '#33691e', tee: '#00897b' };
    function shape(q, fill, stroke, dash, wd) {
      if (q.type === 'Point') { var p = P.fwd(q.coordinates); return '<circle cx="' + (p[0] - cx) + '" cy="' + (cy - p[1]) + '" r="' + w / 40 + '" fill="' + stroke + '" stroke="#000" stroke-width="' + w / 200 + '"/>'; }
      var rs = q.type === 'Polygon' ? q.coordinates : q.type === 'MultiPolygon' ? [].concat.apply([], q.coordinates) : [q.coordinates];
      return '<path d="' + rs.map(function (l) { return 'M' + l.map(function (c) { var p = P.fwd(c); return (p[0] - cx).toFixed(2) + ' ' + (cy - p[1]).toFixed(2); }).join('L'); }).join('') + (q.type === 'LineString' ? '' : 'Z') + '" fill="' + (q.type === 'LineString' ? 'none' : fill) + '" stroke="' + stroke + '" stroke-width="' + (wd || 1) * w / 160 + '"' + (dash ? ' stroke-dasharray="' + w / 40 + ' ' + w / 60 + '"' : '') + '/>';
    }
    var gone = (r.replaces || []).concat(r.op === 'remove' || (g && g.type === 'Polygon' && r.op === 'update') ? [r.featureId] : []);
    function panel(after) {
      return '<svg viewBox="' + [-w / 2, -w / 2, w, w].join(' ') + '" role="img" aria-label="' + (after ? 'After' : 'Before') + '">' + hole.features.map(function (f) {
        var c = f.properties['class'], out = after && gone.indexOf(f.properties.id) >= 0, me = f.properties.id === r.featureId || (r.replaces || []).indexOf(f.properties.id) >= 0;
        return shape(f.geometry, out ? 'none' : col[c] || 'none', out ? '#ff8a80' : me ? '#fff' : '#0008', out, me ? 2 : 1);
      }).join('') + (after && g ? shape(g, r.featureClass === 'bunker' ? '#ffe9a8' : 'rgba(0,230,118,.25)', '#00e676', false, 3) : '') + '</svg>';
    }
    sheet('<h2>Hole ' + r.hole + ' · ' + esc(classLabel(r.featureClass)) + '</h2><p>' + esc(opLabel(r)) + (r.displacement ? ' · moves up to ' + G.fmtDist(r.displacement.max_m) : '') + (r.displacement && r.displacement.area_change_m2 != null ? ' · area ' + (r.displacement.area_change_m2 > 0 ? '+' : '') + r.displacement.area_change_m2 + ' m²' : '') + '</p>' +
      '<div class="ba"><figure>' + panel(false) + '<figcaption>Map now</figcaption></figure><figure>' + panel(true) + '<figcaption>With your correction</figcaption></figure></div><p>North is up; each picture is ' + Math.round(w) + ' m wide. Green = your survey, dashed red = no longer there.' + checksHtml(r) + '</p><div class="row"><button data-a="x" class="primary">Close</button></div>', { x: closeSheet });
  }
  function landmarkChecks() {
    var lm = {}; A.records.filter(function (r) { return r.course === A.courseId && r.status === 'active' && r.featureClass === 'landmark' && r.proposed; }).forEach(function (r) { (lm[r.featureId] = lm[r.featureId] || []).push(r); });
    var rows = Object.keys(lm).map(function (id) {
      var g = lm[id].filter(function (r) { return r.source === 'field'; }).pop(), d = lm[id].filter(function (r) { return r.source === 'desktop'; }).pop();
      if (!g || !d) return '';
      var P = new G.Plane(g.proposed.geometry.coordinates[0], g.proposed.geometry.coordinates[1]), v = P.fwd(d.proposed.geometry.coordinates);
      var brg = (Math.atan2(v[0], v[1]) * 180 / Math.PI + 360) % 360;
      return '<div class="item"><div class="t">Landmark ' + esc(id) + '</div><div class="s">Imagery shows it ' + G.fmtDist(Math.hypot(v[0], v[1])) + ' from the GPS position (bearing ' + Math.round(brg) + '°). This is an imagery-alignment check, not a feature correction. Nothing is recalibrated automatically.</div></div>';
    }).join('');
    return rows ? '<h3>Imagery alignment checks</h3><div class="list">' + rows + '</div>' : '';
  }
  function openHoleFromReview(n) {
    (A.session ? Promise.resolve() : (A.session = { schema: M.SCHEMA.session, id: M.uid('ses'), course: A.courseId, started: new Date().toISOString(), ended: null, lastHole: n, sim: A.mode === 'sim', app: A.version }, A.store.put('sessions', A.session)))
      .then(function () { enterSurvey(n); });
  }
  $('reviewBody').addEventListener('click', function (e) {
    var hb = e.target.closest('[data-h]'); if (hb) return openHoleFromReview(+hb.getAttribute('data-h'));
    var b = e.target.closest('[data-act]'); if (!b) return;
    var id = b.closest('[data-rid]').getAttribute('data-rid'), r = A.records.filter(function (x) { return x.id === id; })[0], act = b.getAttribute('data-act');
    if (act === 'view') { openHoleFromReview(r.hole); setTimeout(function () { select(r.featureId); }, 50); return; }
    if (act === 'combine') return combinePartial(r);
    if (act === 'ba') return beforeAfter(r);
    try {
      var stop = act === 'approve' && M.checkProposal(r, A.course, A.records).filter(function (c) { return c.level === 'stop'; })[0];
      if (stop) throw new Error('Cannot approve yet: ' + stop.text);
      var nr = M.setApproval(r, act === 'approve' ? 'approved' : act, '');
      saveRecord(nr).then(function () { toast('Marked ' + (act === 'approve' ? 'approved' : act.replace('_', ' ')) + ' ✓'); renderReview(); });
    } catch (err) { toast(err.message, 5000); }
  });
  function combinePartial(r) {
    var P = new G.Plane(r.original.geometry.coordinates[0][0][0], r.original.geometry.coordinates[0][0][1]);
    var ring = r.original.geometry.coordinates[0].map(function (c) { return P.fwd(c); }), part = r.proposed.geometry.coordinates.map(function (c) { return P.fwd(c); });
    var out = G.spliceRing(ring, part);
    if (!out || G.selfIntersections(out, true).length) return toast('Could not combine cleanly (ends too close together or the result crosses itself). Edit on the map instead.', 5000);
    var geom = { type: 'Polygon', coordinates: [out.map(function (q) { return G.round7(P.inv(q)); })] };
    geom.coordinates[0][geom.coordinates[0].length - 1] = geom.coordinates[0][0];
    var hole = A.course.byHole[r.hole], f = hole.features.filter(function (x) { return x.properties.id === r.featureId; })[0];
    if (!f) return toast('The production feature is no longer present; cannot combine.');
    var rec = M.createRecord({ op: 'update', course: r.course, hole: r.hole, holeVersion: hole.version, feature: f, proposed: geom, method: 'combined', source: 'mixed', measurementIds: r.measurementIds, quality: r.quality,
      related: r.id, sessionId: A.session && A.session.id, sim: A.mode === 'sim', notes: 'Partial trace ' + r.id + ' combined with the existing outline (unmeasured part kept as existing)' });
    saveRecord(rec).then(function () { toast('Combined proposal saved ✓'); renderReview(); });
  }
  $('btnRevBack').onclick = function () { if (A.session && !A.session.ended && A.hole) show('survey'); else { renderHome(); show('home'); } };

  /* ------------------------------------------------------------------ export / import / backup */
  function unexported(meta) {
    var revs = (meta && meta.revs) || {}, ms = (meta && meta.measurements) || {};
    return { records: A.records.filter(function (r) { return !(revs[r.id] >= r.rev); }).length, measurements: Object.keys(A.measurements).filter(function (id) { return !ms[id]; }).length };
  }
  function renderBackup() {
    Promise.all([A.store.meta('lastBackup'), navigator.storage && navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(null), navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : Promise.resolve(null)]).then(function (x) {
      var lb = x[0], ux = unexported(lb), other = CH.id === 'test' ? ['aic_survey', 'current'] : ['aic_survey_test11', 'test'];
      $('backupBody').innerHTML = (A.mode === 'sim' ? '<div class="warnbox">SIMULATION data store. Exports are marked simulated.</div>' : '') +
        '<table class="kv"><tr><td>Last full backup</td><td>' + fmtTime(lb && lb.at) + '</td></tr><tr><td>New or changed since</td><td><b>' + ux.records + '</b> records, ' + ux.measurements + ' measurements</td></tr>' +
        '<tr><td>Records stored</td><td>' + A.records.length + ' (' + Object.keys(A.measurements).length + ' measurements)</td></tr>' +
        '<tr><td>Persistent storage</td><td>' + (x[1] === null ? 'not supported' : x[1] ? 'granted' : 'not granted (browser may clear data if space runs low)') + '</td></tr>' +
        (x[2] ? '<tr><td>Space used</td><td>' + (x[2].usage / 1048576).toFixed(1) + ' MB</td></tr>' : '') + '</table>' +
        '<div class="okbox">After each field session, tap <b>Full backup</b> and choose <b>Save to Files</b>. Browser storage is not permanent.</div>' +
        '<div class="opts"><button id="bFull" class="primary">Full backup (JSON)</button><button id="bGeo">Export GeoJSON (for map review)</button><button id="bAppr">Export approved corrections</button><button id="bImp">Import a backup or field checklist…</button>' +
        (A.mode === 'sim' ? '' : '<button id="bOther">Copy records from the ' + other[1] + ' Survey Tool on this phone</button>') +
        (A.mode === 'sim' ? '<button id="bReset" class="danger">Reset simulation data</button>' : '') + '</div><div id="impReport"></div>';
      $('bFull').onclick = fullBackup; $('bGeo').onclick = exportGeo; $('bAppr').onclick = exportApproved; $('bImp').onclick = function () { $('importFile').value = ''; $('importFile').click(); };
      if ($('bOther')) $('bOther').onclick = function () {
        S.readOther(other[0]).then(function (d) {
          if (!d || !d.records || !d.records.length) return impReport('<div class="warnbox">No records found from the ' + other[1] + ' Survey Tool in this browser. If you use it from the Home Screen, its storage is separate: make a Full backup there and import the file here.</div>');
          return importBackup(M.backup({ name: d.name, sim: false }, { records: d.records, measurements: d.measurements || [], sessions: d.sessions || [], drafts: d.drafts, photos: d.photos, visits: d.visits }, { name: 'AI Caddie Survey', version: 'copied on this phone' }));
        }).catch(function (e) { impReport('<div class="badbox">Could not read them: ' + esc(e.message) + '. Nothing was changed.</div>'); });
      };
      if ($('bReset')) $('bReset').onclick = function () { confirmSheet('Reset simulation data?', 'Deletes the separate simulation store only. Real survey records are not touched.', 'Reset', resetSim, true); };
    });
  }
  $('btnBakBack').onclick = function () { if (A.session && !A.session.ended && A.hole) show('survey'); else { renderHome(); show('home'); } };
  function stamp() { var d = new Date(); function p(n) { return String(n).padStart(2, '0'); } return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()); }
  function saveFile(name, obj) {
    var text = JSON.stringify(obj, null, 1); A.lastExport = { name: name, text: text };
    var blob = new Blob([text], { type: 'application/json' });
    try {
      var file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|iPod/.test(navigator.userAgent)) return navigator.share({ files: [file], title: name }).then(function () { return true; });
    } catch (e) { /* fall back to download */ }
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return Promise.resolve(true);
  }
  function versions() { var v = {}; A.index.courses.forEach(function (c) { v[c.id] = c.version; }); return v; }
  function fullBackup() {
    Promise.all([A.store.all('records'), A.store.all('measurements'), A.store.all('sessions'), A.store.all('drafts'), A.extras.all('photos'), A.extras.all('visits')]).then(function (x) {
      var b = M.backup(A.store, { records: x[0], measurements: x[1], sessions: x[2], drafts: x[3], photos: x[4], visits: x[5], versions: versions() }, { name: 'AI Caddie Survey', version: A.version });
      return saveFile('aic-survey-backup' + (A.mode === 'sim' ? '-SIMULATION' : '') + '_' + stamp() + '.json', b).then(function () {
        var revs = {}, ms = {}; x[0].forEach(function (r) { revs[r.id] = r.rev; }); x[1].forEach(function (m) { ms[m.id] = 1; });
        return A.store.setMeta('lastBackup', { at: new Date().toISOString(), revs: revs, measurements: ms, records: x[0].length });
      });
    }).then(function () { toast('Backup exported ✓'); renderBackup(); }).catch(function (e) { if (e && e.name === 'AbortError') toast('Backup not saved (cancelled).'); else toast('Backup failed: ' + e.message, 5000); });
  }
  function exportGeo() {
    var recs = A.records.filter(function (r) { return r.status === 'active'; });
    saveFile('aic-survey' + (A.mode === 'sim' ? '-SIMULATION' : '') + '_' + stamp() + '.geojson', M.geojson(recs)).then(function () { toast('GeoJSON exported ✓'); });
  }
  function exportApproved() {
    var ids = {}; A.records.forEach(function (r) { ids[r.course] = 1; });
    Promise.all(Object.keys(ids).map(function (id) { return fetchJSON('data/' + id + '.json').then(function (c) { c.byHole = {}; return [id, c]; }); })).then(function (list) {
      var cs = {}; list.forEach(function (p) { cs[p[0]] = p[1]; });
      var out = M.approvedExport(A.records, cs, A.measurements);
      if (!out.corrections.length) return toast('No approved corrections yet.');
      return saveFile('aic-survey-approved-corrections_' + stamp() + '.json', out).then(function () { toast(out.corrections.length + ' approved correction(s) exported ✓'); });
    }).catch(function (e) { toast('Export failed: ' + e.message, 5000); });
  }
  $('importFile').onchange = function () {
    var f = this.files[0]; if (!f) return;
    f.text().then(function (txt) { var o; try { o = JSON.parse(txt); } catch (e) { throw new Error('not valid JSON'); } return importBackup(o); })
      .catch(function (e) { impReport('<div class="badbox">Import refused: ' + esc(e.message) + '</div>'); });
  };
  function importBackup(o) {
    if (o && A.hooks.importPlan && A.hooks.isPlan(o)) return A.hooks.importPlan(o).then(function (msg) { impReport('<div class="okbox">' + esc(msg) + '</div>'); return null; });
    var errs = M.validateBackup(o, { real: A.mode === 'real' });
    if (errs.length) { impReport('<div class="badbox"><b>Import refused</b> — nothing was changed.<br>' + errs.slice(0, 8).map(esc).join('<br>') + (errs.length > 8 ? '<br>…' : '') + '</div>'); return Promise.resolve(null); }
    return Promise.all([A.store.all('records'), A.store.all('measurements'), A.store.all('sessions'), A.store.all('drafts'), A.extras.all('photos'), A.extras.all('visits')]).then(function (x) {
      var plan = M.planMerge(x[0], o.records), mid = {}, sid = {};
      x[1].forEach(function (m) { mid[m.id] = 1; }); x[2].forEach(function (s) { sid[s.id] = 1; });
      var newM = o.measurements.filter(function (m) { return !mid[m.id]; }), newS = o.sessions.filter(function (s) { return !sid[s.id]; });
      var has = function (list, k) { var m = {}; list.forEach(function (e) { m[e[k]] = e; }); return m; }, dr = has(x[3], 'key'), ph = has(x[4], 'id'), vi = has(x[5], 'key');
      var newD = (o.drafts || []).filter(function (d) { return d.key && !dr[d.key]; }), newP = (o.photos || []).filter(function (p) { return p.id && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(p.data) && !ph[p.id]; });
      var newV = (o.visits || []).filter(function (v) { return v.key && Array.isArray(v.history) && v.history.length; }).map(function (v) { return M.mergeVisit(vi[v.key], v); });
      return A.store.putAll('records', plan.add.concat(plan.update)).then(function () { return A.store.putAll('measurements', newM); }).then(function () { return A.store.putAll('sessions', newS); })
        .then(function () { return Promise.all([A.store.putAll('drafts', newD), A.extras.putAll('photos', newP), A.extras.putAll('visits', newV)]); })
        .then(function () { return A.hooks.mode && A.hooks.mode(); }).then(loadRecords).then(function () {
          A.lastImport = { added: plan.add.length, updated: plan.update.length, same: plan.same.length, older: plan.older.length, conflicts: plan.conflicts.length, measurements: newM.length, photos: newP.length, drafts: newD.length };
          var conf = plan.conflicts.map(function (c, i) { return '<div class="item" data-ci="' + i + '"><div class="t">Conflict: ' + esc(c.existing.id) + '</div><div class="s">Hole ' + c.existing.hole + ' ' + esc(c.existing.featureId) + ' — yours: rev ' + c.existing.rev + ' (' + fmtTime(c.existing.updated) + '), imported: rev ' + c.incoming.rev + ' (' + fmtTime(c.incoming.updated) + '). Yours is kept.</div><div class="row"><button data-k="both">Also keep the imported version as a separate record</button></div></div>'; }).join('');
          impReport('<div class="okbox"><b>Import complete</b><br>' + plan.add.length + ' new records, ' + plan.update.length + ' updated (newer revisions of yours), ' + plan.same.length + ' already present, ' + plan.older.length + ' older copies ignored, ' + newM.length + ' measurements' + (newP.length ? ', ' + newP.length + ' photos' : '') + (newD.length ? ', ' + newD.length + ' unfinished capture (offered when you resume)' : '') + ' added.</div>' +
            (plan.conflicts.length ? '<div class="badbox"><b>' + plan.conflicts.length + ' conflicting revision(s)</b> — nothing was overwritten.</div>' + conf : ''));
          A.pendingConflicts = plan.conflicts;
          renderBackupStatsOnly();
          return A.lastImport;
        });
    });
  }
  $('backupBody').addEventListener('click', function (e) {
    var b = e.target.closest('[data-k="both"]'); if (!b) return;
    var c = A.pendingConflicts[+b.closest('[data-ci]').getAttribute('data-ci')], r = JSON.parse(JSON.stringify(c.incoming));
    r.id = M.uid('rec'); r.notes = (r.notes ? r.notes + '\n' : '') + 'Imported conflicting copy of ' + c.incoming.id; r.revisions = []; r.rev = 1; r.hash = M.contentHash(r);
    r.revisions.push({ rev: 1, at: new Date().toISOString(), action: 'import-conflict-copy', hash: r.hash, prev: null, from: c.incoming.id, from_hash: c.incoming.hash });
    saveRecord(r).then(function () { b.disabled = true; b.textContent = 'Kept as ' + r.id; });
  });
  function impReport(html) { var el = $('impReport'); if (el) el.innerHTML = html; else toast(html.replace(/<[^>]+>/g, ' ').slice(0, 160), 6000); }
  function renderBackupStatsOnly() { /* keep import report visible; numbers refresh on next open */ }
  function resetSim() {
    stopGPS(); A.store.close(); A.store = null; A.extras.close(); A.extras = null;
    S.resetSim().then(function () { return openMode('sim'); }).then(loadRecords).then(function () { toast('Simulation data reset ✓'); renderBackup(); });
  }

  /* ------------------------------------------------------------------ offline preparation */
  function prepareOffline(cid) {
    if (!('caches' in window)) return toast('Offline storage is not available in this browser.', 5000);
    var c = A.index.courses.filter(function (x) { return x.id === cid; })[0];
    toast('Preparing ' + c.name + ' for offline use…', 60000);
    requestPersist();
    fetchJSON('shell.json').then(function (shell) {
      var dataFiles = ['data/courses.json'].concat(c.files), bytes = 0;
      return caches.open(DATA_CACHE).then(function (cache) {
        return Promise.all(dataFiles.map(function (u) {
          return fetch(u, { cache: 'reload' }).then(function (r) { if (!r.ok) throw new Error(u + ' HTTP ' + r.status); return r.clone().arrayBuffer().then(function (b) { bytes += b.byteLength; return cache.put(u, r); }); });
        }));
      }).then(function () {
        return caches.open(CH.cache + '-app-' + shell.version).then(function (ac) {
          return Promise.all(shell.files.map(function (u) { return caches.match(u).then(function (hit) { return hit || ac.add(u); }); }));
        });
      }).then(function () {   // verify every file really is in a cache before claiming readiness
        return Promise.all(shell.files.concat(dataFiles).map(function (u) { return caches.match(u).then(function (hit) { return hit ? null : u; }); }));
      }).then(function (missing) {
        missing = missing.filter(Boolean);
        var sw = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (missing.length) throw new Error('missing after download: ' + missing.join(', '));
        if (!sw) throw new Error('the offline helper (service worker) is not active yet — reload the app once and try again');
        return A.store.setMeta('offline:' + cid, { version: c.version, app: shell.version, cache: CH.cache, at: new Date().toISOString(), bytes: bytes, files: dataFiles.length + shell.files.length });
      }).then(function () { toast(c.name + ' is ready for offline survey ✓ (' + (bytes / 1048576).toFixed(1) + ' MB)', 4000); renderHome(); });
    }).catch(function (e) { toast('Offline preparation NOT complete: ' + e.message, 7000); });
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    A.map = new window.SVMap.MapView($('map'));
    A.map.onTap = onMapTap; A.map.onVertexDrag = onVertexDrag;
    window.addEventListener('resize', function () { A.map.resize(); });
    // bars above and below the map come and go: keep the drawing at the map's real size, or it is stretched and taps miss
    if (window.ResizeObserver) new ResizeObserver(function () { if (!$('survey').hidden) A.map.resize(); }).observe($('mapWrap'));
    $('simToggle').checked = false;   // simulation is never on at launch
    Promise.all([fetchJSON('version.json'), fetchJSON('data/courses.json')]).then(function (x) {
      A.version = x[0].version; A.index = x[1];
      return openMode('real');
    }).then(loadRecords).then(function () {
      renderHome(); show('home');
      return A.store.meta('config').then(function (cfg) { if (cfg) Object.assign(A.cfg, cfg); });
    }).catch(function (e) { $('homeNotes').innerHTML = '<div class="badbox">The app could not start: ' + esc(e.message) + '</div>'; });
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});
      var had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', function () { if (had) toast('App updated. Your survey data is unchanged. Reload when convenient.', 5000); had = true; });
    }
  }
  A.ui = { openMode: openMode, loadRecords: loadRecords, sheetClass: function (c) { $('sheet').classList.add(c); }, fitHole: fitHole, WALK: WALK, startGPS: startGPS, stopGPS: stopGPS, $: $, esc: esc, toast: toast, show: show, sheet: sheet, closeSheet: closeSheet, statusChip: statusChip, classLabel: classLabel, needGps: needGps, startTrace: startTrace, beginCorrection: beginCorrection,
    teePointSheet: teePointSheet, runCapture: runCapture, removalSheet: removalSheet, flagSheet: flagSheet, featureSheet: featureSheet, baseRec: baseRec, commit: commit, showHole: showHole, enterSurvey: enterSurvey, loadCourse: loadCourse, renderHome: renderHome,
    currentReading: currentReading, holeRecords: holeRecords, checkDrafts: checkDrafts, renderExtra: renderExtra, readExtra: readExtra, addSheet: addSheet, fmtTime: fmtTime, pickFile: function () { $('importFile').value = ''; $('importFile').click(); } };
  A.api = { showHole: showHole, select: select, startGPS: startGPS, stopGPS: stopGPS, importBackup: importBackup, loadRecords: loadRecords, prepareOffline: prepareOffline, findFeature: findFeature, hitTest: hitTest, refresh: refreshMapData };
  boot();
})();
