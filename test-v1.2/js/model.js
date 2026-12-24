/* AI Caddie Survey - survey records, revisions, status, progress, import merge and exports.
   Production course data is never modified: every survey action is a separate, versioned record.
   Browser: window.SVModel; Node: module.exports. */
(function (root) {
  'use strict';
  var G = (typeof module !== 'undefined' && module.exports) ? require('./geo.js') : root.SVGeo;

  var SCHEMA = { record: 'aic-survey/record@1', measurement: 'aic-survey/measurement@1', session: 'aic-survey/session@1',
    backup: 'aic-survey/backup@1', approved: 'aic-survey/approved-corrections@1' };
  var DATA_SCHEMA_VERSION = 1;
  var OPS = ['verify', 'add', 'update', 'remove', 'not_applicable', 'flag'];
  var STATUS_LABEL = {
    not_surveyed: 'Not Surveyed', partial: 'Partially Surveyed', verified: 'Verified — No Change Required',
    surveyed: 'Surveyed — In The Map', correction_proposed: 'Correction Proposed', needs_review: 'Needs Review', approved: 'Approved', not_applicable: 'Not Applicable'
  };
  var CLASSES = {
    green: { label: 'Green', geoms: ['Polygon'], code: 'GR' },
    green_ref: { label: 'Green reference point', geoms: ['Point'], code: 'GP', roles: ['Front', 'Centre', 'Back', 'Other'] },
    bunker: { label: 'Bunker', geoms: ['Polygon'], code: 'BK' },
    water: { label: 'Water hazard', geoms: ['Polygon'], code: 'WA' },
    hazard_ref: { label: 'Hazard reference point', geoms: ['Point'], code: 'HP', roles: ['Front edge', 'Carry', 'Back edge', 'Other'] },
    tee: { label: 'Tee box', geoms: ['Polygon', 'Point'], code: 'TE', teeSets: true },
    landmark: { label: 'Calibration landmark', geoms: ['Point'], code: 'LM' },
    fairway: { label: 'Fairway', geoms: ['Polygon'], code: 'FW' },
    landing_area: { label: 'Preferred landing area', geoms: ['Point', 'Polygon'], code: 'LA' },
    layup_target: { label: 'Safe layup target', geoms: ['Point'], code: 'LT' },
    tree: { label: 'Significant tree', geoms: ['Point'], code: 'TR' },
    obstruction: { label: 'Obstruction', geoms: ['Point', 'Polygon'], code: 'OB' },
    tree_line: { label: 'Edge of woods / tree line', geoms: ['LineString'], code: 'TL' },
    cleared_area: { label: 'Trees removed (cleared area)', geoms: ['Polygon'], code: 'CA' },
    penalty: { label: 'Penalty area or out-of-bounds edge', geoms: ['LineString', 'Point'], code: 'PA', roles: ['Red stakes or line', 'Yellow stakes or line', 'White stakes (out of bounds)', 'No stakes or line seen'] },
    path: { label: 'Cart path', geoms: ['LineString'], code: 'CP' },
    centerline: { label: 'Playing line', geoms: ['LineString'], code: 'CL' },
    pin: { label: 'Pin', geoms: ['Point'], code: 'PN' },
    other: { label: 'Other strategic location', geoms: ['Point', 'LineString', 'Polygon'], code: 'OT' }
  };

  /* cyrb53 string hash (sync; content fingerprint, not security) */
  function hash(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0, ch; i < str.length; i++) { ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  function stable(o) {
    if (Array.isArray(o)) return '[' + o.map(stable).join(',') + ']';
    if (o && typeof o === 'object') return '{' + Object.keys(o).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(o[k]); }).join(',') + '}';
    return JSON.stringify(o === undefined ? null : o);
  }
  function contentHash(rec) {
    var c = {}; Object.keys(rec).forEach(function (k) { if (k !== 'revisions' && k !== 'hash') c[k] = rec[k]; });
    return hash(stable(c));
  }
  function geomHash(g) { return g ? hash(stable(g)) : null; }
  var _seq = 0;
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + (++_seq).toString(36) + Math.random().toString(36).slice(2, 7); }
  function newFeatureId(hole, cls) {
    return 'S-H' + String(hole).padStart(2, '0') + '-' + ((CLASSES[cls] || CLASSES.other).code) + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
  }
  function nowISO(t) { return new Date(t || Date.now()).toISOString(); }

  /* Create a record. f: {op, course, hole, holeVersion, feature (production feature or null), featureId, featureClass,
     proposed (geometry or null), method, source, partial, measurementIds, quality, verification, notes, teeSets,
     role, sim, sessionId, related} */
  function createRecord(f, t) {
    if (OPS.indexOf(f.op) < 0) throw new Error('unknown op ' + f.op);
    var feat = f.feature || null, at = nowISO(t);
    var rec = {
      schema: SCHEMA.record, data_schema: DATA_SCHEMA_VERSION, id: uid('rec'), op: f.op,
      course: f.course, hole: f.hole, featureId: f.featureId || (feat && feat.properties.id),
      featureClass: f.featureClass || (feat && feat.properties['class']) || null,
      sessionId: f.sessionId || null, baseVersion: f.holeVersion || null,
      original: feat ? { geometry: feat.geometry, geomHash: geomHash(feat.geometry), source_ref: feat.properties.source_ref || null,
        geometry_status: feat.properties.geometry_status || null, tee_sets: feat.properties.tee_sets || null } : null,
      proposed: f.proposed ? { geometry: f.proposed } : null,
      method: f.method || null, source: f.source || null, partial: !!f.partial,
      measurementIds: f.measurementIds || [], quality: f.quality || null, verification: f.verification || null,
      notes: f.notes || '', teeSets: f.teeSets || null, role: f.role || null, related: f.related || null,
      displacement: null, status: 'active',
      approval: { status: f.op === 'verify' || f.op === 'not_applicable' ? 'none' : (f.op === 'flag' ? 'needs_review' : 'proposed'), at: null, note: '' },
      sim: !!f.sim, created: at, updated: at, rev: 1, hash: null, revisions: []
    };
    ['change', 'replaces', 'target'].forEach(function (k) { if (f[k]) rec[k] = f[k]; });   // reshape/move, joined features, checklist item
    rec.displacement = computeDisplacement(rec);
    rec.hash = contentHash(rec);
    rec.revisions.push({ rev: 1, at: at, action: 'create', hash: rec.hash, prev: null });
    return rec;
  }
  function computeDisplacement(rec) {
    if (!rec.original || !rec.proposed || !rec.original.geometry || !rec.proposed.geometry) return null;
    var a = rec.original.geometry, b = rec.proposed.geometry, v = G.vertices(a).concat(G.vertices(b));
    var P = new G.Plane(v[0][0], v[0][1]), pa = G.toPlane(P, a), pb = G.toPlane(P, b), d = G.displacement(pa, pb);
    var out = { max_m: Math.round(d.max * 100) / 100, mean_m: Math.round(d.mean * 100) / 100 };
    if (a.type === 'Polygon' && b.type === 'Polygon') out.area_change_m2 = Math.round(G.area(pb.coordinates[0]) - G.area(pa.coordinates[0]));
    out.size = out.max_m < 2 ? 'small' : out.max_m <= 5 ? 'moderate' : 'substantial';
    return out;
  }
  /* New revision: never edits in place; returns a new object with history appended. */
  function revise(rec, changes, action, t) {
    var r = JSON.parse(JSON.stringify(rec)), at = nowISO(t);
    Object.keys(changes).forEach(function (k) { r[k] = changes[k]; });
    r.displacement = computeDisplacement(r);
    r.rev = rec.rev + 1; r.updated = at;
    r.hash = contentHash(r);
    r.revisions.push({ rev: r.rev, at: at, action: action, hash: r.hash, prev: rec.hash, changed: Object.keys(changes) });
    return r;
  }
  function withdraw(rec, why, t) { return revise(rec, { status: 'withdrawn', notes: (rec.notes ? rec.notes + '\n' : '') + 'Withdrawn: ' + (why || 'undo') }, 'withdraw', t); }
  function setApproval(rec, status, note, t) {
    if (rec.sim && status === 'approved') throw new Error('Simulated measurements can never be approved.');
    if (status === 'approved' && rec.quality && rec.quality.tier === 'red') throw new Error('Poor-quality (red) GPS data cannot be approved; re-measure it.');
    if (status === 'approved' && rec.partial) throw new Error('A partial trace cannot be approved on its own; combine it with the existing outline first.');
    return revise(rec, { approval: { status: status, at: nowISO(t), note: note || '' } }, 'approval:' + status, t);
  }

  /* id of the map feature that was made from this survey record, or null */
  function appliedAs(rec, hole) {
    var f = hole && hole.features.filter(function (x) { return x.properties.survey && x.properties.survey.record === rec.id; })[0];
    return f ? f.properties.id : null;
  }

  /* Existing features and earlier captures that a new geometry may repeat. course: {holes}. Same class only.
     Returns [{id, hole, cls, gap_m, overlap, surveyed (date or null), record}] nearest first. */
  var NEAR_M = { bunker: 4, water: 4, tee: 4, green: 6, fairway: 0, cleared_area: 4 };
  function similar(geom, cls, course, records, skipId) {
    var v = G.vertices(geom), P = new G.Plane(v[0][0], v[0][1]), g = G.toPlane(P, geom), out = [], tol = NEAR_M[cls] == null ? 5 : NEAR_M[cls];
    function test(id, hole, og, surveyed, record) {
      if (!og || id === skipId) return;
      var o = G.toPlane(P, og), gap;
      if (g.type === 'Polygon' && o.type === 'Polygon') gap = G.ringGap(g.coordinates[0], o.coordinates[0]);
      else if (g.type === 'LineString' && o.type === 'LineString') gap = g.coordinates.reduce(function (s, q) { return s + G.geomDist(q, o); }, 0) / g.coordinates.length;
      else gap = g.type === 'Point' ? G.geomDist(g.coordinates, o) : o.type === 'Point' ? G.geomDist(o.coordinates, g) : Infinity;
      if (gap <= tol) out.push({ id: id, hole: hole, cls: cls, gap_m: Math.round(gap * 10) / 10, overlap: gap === 0, surveyed: surveyed, record: record });
    }
    course.holes.forEach(function (h) {
      h.features.forEach(function (f) { if (f.properties['class'] === cls) test(f.properties.id, h.hole, f.geometry, f.properties.survey ? f.properties.survey.date : null, null); });
    });
    var latest = {};
    records.forEach(function (r) {
      if (r.status !== 'active' || r.course !== course.id || r.featureClass !== cls || !r.proposed) return;
      var h = course.holes.filter(function (x) { return x.hole === r.hole; })[0];
      if (appliedAs(r, h)) return;
      if (!latest[r.featureId] || latest[r.featureId].updated < r.updated) latest[r.featureId] = r;
    });
    Object.keys(latest).forEach(function (id) {
      var r = latest[id]; out = out.filter(function (x) { return x.id !== id; });   // the corrected outline counts, not the old one
      test(id, r.hole, r.proposed.geometry, r.created.slice(0, 10), r.id);
    });
    return out.sort(function (a, b) { return a.gap_m - b.gap_m; });
  }

  /* Checks of a proposed correction. level 'stop' = cannot be approved, 'warn' = look at it first. */
  var AREA = { bunker: [5, 800], tee: [8, 2000], green: [150, 1500], water: [10, 60000], cleared_area: [10, 60000] };
  function checkProposal(rec, course, records) {
    var out = [], hole = course.holes.filter(function (h) { return h.hole === rec.hole; })[0];
    function add(level, code, text) { out.push({ level: level, code: code, text: text }); }
    var act = activeRecords(records, rec.course, rec.hole), others = act.filter(function (r) { return r.id !== rec.id && r.featureId === rec.featureId; });
    if (rec.op === 'remove' && others.some(function (r) { return r.op === 'update'; })) add('stop', 'contradiction', 'The same feature has both a removal and a correction.');
    if (rec.op === 'update' && others.some(function (r) { return r.op === 'remove'; })) add('stop', 'contradiction', 'The same feature has both a removal and a correction.');
    if (rec.op === 'update' && others.some(function (r) { return r.op === 'update' && !r.partial && r.updated > rec.updated; })) add('stop', 'superseded', 'A newer correction of the same feature exists.');
    if (rec.op === 'update' || rec.op === 'remove') {
      var cur = hole && hole.features.filter(function (f) { return f.properties.id === rec.featureId; })[0];
      if (cur && rec.original && geomHash(cur.geometry) !== rec.original.geomHash) add('stop', 'map-changed', 'The map outline changed since this was recorded.');
    }
    var g = rec.proposed && rec.proposed.geometry; if (!g || rec.partial) return out;
    var v = G.vertices(g), P = new G.Plane(v[0][0], v[0][1]), pg = G.toPlane(P, g);
    if (g.type === 'Polygon') {
      var ring = g.coordinates[0], a = ring[0], b = ring[ring.length - 1], m = G.area(pg.coordinates[0]), lim = AREA[rec.featureClass];
      if (ring.length < 4 || a[0] !== b[0] || a[1] !== b[1]) add('stop', 'open', 'The outline is not closed.');
      else if (G.selfIntersections(pg.coordinates[0], true).length) add('stop', 'crossing', 'The outline crosses itself.');
      if (lim && (m < lim[0] || m > lim[1])) add('warn', 'size', 'Unusual size for this feature: ' + Math.round(m) + ' m².');
      if (rec.op === 'update' && rec.original && rec.original.geometry.type === 'Polygon') {
        var m0 = G.area(G.toPlane(P, rec.original.geometry).coordinates[0]);
        if (m > 2 * m0 || m < m0 / 2) add('warn', 'area-change', 'Area changes from ' + Math.round(m0) + ' to ' + Math.round(m) + ' m².');
      }
      if (hole) hole.features.forEach(function (f) {
        var id = f.properties.id, c = f.properties['class'];
        if (id === rec.featureId || (rec.replaces || []).indexOf(id) >= 0 || f.geometry.type !== 'Polygon' || rec.featureClass === 'cleared_area') return;
        if (c === 'fairway' || rec.featureClass === 'fairway') return;     // hazards and tees may sit in a mapped fairway
        if (act.some(function (r) { return r.op === 'remove' && r.featureId === id; })) return;
        if (G.ringsOverlap(pg.coordinates[0], G.toPlane(P, f.geometry).coordinates[0])) add(c === rec.featureClass ? 'stop' : 'warn', 'overlap', 'Overlaps ' + id + '.');
      });
    }
    if (rec.op === 'update' && rec.change !== 'move' && rec.displacement && rec.displacement.max_m > 25) add('warn', 'moved', 'Moves up to ' + Math.round(rec.displacement.max_m) + ' m: is it the same feature?');
    if (rec.op === 'add') similar(g, rec.featureClass, course, records, rec.featureId).forEach(function (s) {
      if (rec.featureClass !== 'tee' && !out.some(function (o) { return o.text.indexOf(s.id) >= 0; })) add('warn', 'duplicate', 'Next to ' + s.id + (s.surveyed ? ' (surveyed ' + s.surveyed + ')' : '') + ': is it a duplicate?');
    });
    var ctr = G.centroid(pg), lines = course.holes.map(function (h) {
      var cl = h.features.filter(function (f) { return f.properties['class'] === 'centerline'; })[0];
      return { hole: h.hole, d: cl ? G.geomDist(ctr, G.toPlane(P, cl.geometry)) : Infinity };
    }).sort(function (x, y) { return x.d - y.d; }), mine = lines.filter(function (l) { return l.hole === rec.hole; })[0];
    if (lines[0].hole !== rec.hole && mine && mine.d - lines[0].d > 10 && rec.featureClass !== 'tree_line') add('warn', 'other-hole', 'Closer to the playing line of Hole ' + lines[0].hole + '.');
    return out;
  }

  /* conflict: production data changed since the record was made */
  function conflictOf(rec, hole) {
    if (!hole) return 'hole not in current course data';
    if (appliedAs(rec, hole)) return null;
    if (rec.baseVersion && rec.baseVersion !== hole.version) {
      if (rec.original) {
        var f = hole.features.filter(function (x) { return x.properties.id === rec.featureId; })[0];
        if (!f) return 'feature no longer in production data';
        if (geomHash(f.geometry) !== rec.original.geomHash) return 'production geometry changed since this record';
      }
      return 'production data version changed (' + rec.baseVersion + ' → ' + hole.version + ')';
    }
    return null;
  }

  function activeRecords(records, course, hole) {
    return records.filter(function (r) { return r.status === 'active' && r.course === course && (hole == null || r.hole === hole); });
  }
  function latestFor(records, featureId) {
    var best = null;
    records.forEach(function (r) { if (r.featureId === featureId && r.op !== 'flag' && (!best || r.updated > best.updated || (r.updated === best.updated && r.created > best.created))) best = r; });
    return best;
  }
  function featureStatus(records, featureId, hole) {
    var list = records.filter(function (r) { return r.featureId === featureId; }), r = latestFor(list, featureId);
    var flagged = list.some(function (x) { return x.op === 'flag' && x.approval.status === 'needs_review'; });
    if (!r || appliedAs(r, hole)) return flagged ? 'needs_review' : (hole && hole.features.some(function (f) { return f.properties.id === featureId && f.properties.survey; })) ? 'surveyed' : 'not_surveyed';
    if (hole && conflictOf(r, hole)) return 'needs_review';
    if (flagged || r.approval.status === 'needs_review') return 'needs_review';
    if (r.approval.status === 'approved') return 'approved';
    if (r.op === 'not_applicable') return 'not_applicable';
    if (r.partial) return 'partial';
    if (r.op === 'verify') return 'verified';
    return 'correction_proposed';
  }
  /* missing-data items a hole should account for (never fabricated: they are questions, not features) */
  function missingItems(hole) {
    var items = [];
    (hole.missing.tee_sets_not_mapped || []).forEach(function (s) { items.push({ id: 'missing:tee:' + s, label: s + ' tee not mapped', cls: 'tee', teeSet: s }); });
    (hole.missing.classes_not_in_source || []).forEach(function (c) { if (c === 'water' || c === 'bunker' || c === 'fairway') items.push({ id: 'missing:' + c, label: 'No ' + c + ' in source data', cls: c }); });
    return items;
  }
  function holeProgress(records, hole, course) {
    var recs = activeRecords(records, course, hole.hole), counts = {}, total = 0;
    Object.keys(STATUS_LABEL).forEach(function (k) { counts[k] = 0; });
    hole.features.forEach(function (f) { counts[featureStatus(recs, f.properties.id, hole)]++; total++; });
    var added = {}; recs.forEach(function (r) { if (r.op === 'add' && !appliedAs(r, hole)) added[r.featureId] = 1; });
    Object.keys(added).forEach(function (id) { counts[featureStatus(recs, id, hole)]++; total++; });
    var miss = missingItems(hole), missOpen = miss.filter(function (m) {
      if (featureStatus(recs, m.id, hole) !== 'not_surveyed') return false;
      if (m.teeSet) return !recs.some(function (r) { return r.op !== 'not_applicable' && r.teeSets && r.teeSets.indexOf(m.teeSet) >= 0; });
      return !recs.some(function (r) { return r.op === 'add' && r.featureClass === m.cls; });
    });
    var done = total - counts.not_surveyed - counts.partial;
    var st = !recs.length ? 'not_surveyed' : counts.needs_review ? 'needs_review' :
      (done === total && !missOpen.length) ? 'complete' : 'partial';
    return { hole: hole.hole, status: st, total: total, done: done, counts: counts, missing_open: missOpen.length, records: recs.length };
  }

  /* -------- import / merge ------------------------------------------------------------------------------ */
  function validateBackup(o, opts) {
    var errs = [];
    if (!o || typeof o !== 'object') return ['not a JSON object'];
    if (o.schema !== SCHEMA.backup) errs.push('not an AI Caddie Survey backup (schema ' + o.schema + ')');
    if (o.data_schema > DATA_SCHEMA_VERSION) errs.push('made by a newer app version (data schema ' + o.data_schema + ')');
    ['records', 'measurements', 'sessions'].forEach(function (k) { if (!Array.isArray(o[k])) errs.push('missing ' + k + ' list'); });
    if (errs.length) return errs;
    o.records.forEach(function (r, i) {
      if (r.schema !== SCHEMA.record || !r.id || OPS.indexOf(r.op) < 0 || !r.course || !(r.hole > 0) || !r.hash || !Array.isArray(r.revisions)) errs.push('record ' + i + ' malformed');
      else if (contentHash(r) !== r.hash) errs.push('record ' + r.id + ' fails its integrity check');
      if (opts && opts.real && r.sim) errs.push('record ' + r.id + ' is SIMULATED and cannot be imported into real survey data');
    });
    o.measurements.forEach(function (m, i) { if (!m.id || !Array.isArray(m.readings)) errs.push('measurement ' + i + ' malformed'); if (opts && opts.real && m.sim) errs.push('measurement ' + m.id + ' is simulated'); });
    if (opts && opts.real) {   // practice never enters the real survey, not even as an unfinished trace, photo or checklist tick
      var simRd = function (l) { return (l || []).some(function (q) { return q && (q.sim || q.src === 'sim'); }); };
      if (o.simulation) errs.push('this is a PRACTICE (simulation) backup');
      (o.drafts || []).concat(o.photos || [], o.visits || [], o.sessions).forEach(function (d) { if (d.sim || simRd(d.raw) || simRd(d.readings)) errs.push('practice data: ' + (d.id || d.key)); });
      o.measurements.forEach(function (m) { if (!m.sim && simRd(m.readings)) errs.push('measurement ' + m.id + ' holds simulated readings'); });
    }
    return errs;
  }
  /* classify incoming records against existing ones (by id). Nothing is overwritten unless the incoming
     record is a strict continuation (its history contains the existing record's current hash). */
  function planMerge(existing, incoming) {
    var byId = {}; existing.forEach(function (r) { byId[r.id] = r; });
    var plan = { add: [], same: [], older: [], update: [], conflicts: [] };
    incoming.forEach(function (r) {
      var e = byId[r.id];
      if (!e) plan.add.push(r);
      else if (e.hash === r.hash) plan.same.push(r);
      else if (r.revisions.some(function (v) { return v.hash === e.hash; })) plan.update.push(r);
      else if (e.revisions.some(function (v) { return v.hash === r.hash; })) plan.older.push(r);
      else plan.conflicts.push({ existing: e, incoming: r });
    });
    return plan;
  }

  /* checklist progress: union of both histories; the newest entry decides */
  function mergeVisit(a, b) {
    if (!a) return b; if (!b) return a;
    var seen = {}, h = a.history.concat(b.history).filter(function (x) { var k = x.at + x.status; if (seen[k]) return false; seen[k] = 1; return true; }).sort(function (x, y) { return x.at < y.at ? -1 : 1; });
    var l = h[h.length - 1], out = Object.assign({}, a, { status: l.status, at: l.at, note: l.note || '', history: h }), fs = {};
    var f = (a.findings || []).concat(b.findings || []).filter(function (x) { var k = x.at + x.what; if (fs[k]) return false; fs[k] = 1; return true; }).sort(function (x, y) { return x.at < y.at ? -1 : 1; });
    if (f.length) out.findings = f;
    return out;
  }

  /* -------- exports ------------------------------------------------------------------------------------- */
  function backup(db, data, app) {
    return { schema: SCHEMA.backup, data_schema: DATA_SCHEMA_VERSION, app: app, exported: nowISO(), database: db.name,
      simulation: db.sim, course_data_versions: data.versions || {}, records: data.records, measurements: data.measurements,
      sessions: data.sessions, drafts: data.drafts || [], photos: data.photos || [], visits: data.visits || [] };
  }
  function geojson(records) {
    var feats = [];
    records.forEach(function (r) {
      var props = { record: r.id, op: r.op, course: r.course, hole: r.hole, feature_id: r.featureId, class: r.featureClass,
        method: r.method, source: r.source, partial: r.partial, quality: r.quality && r.quality.tier, approval: r.approval.status,
        status: r.status, simulated: r.sim, updated: r.updated, displacement_max_m: r.displacement && r.displacement.max_m, notes: r.notes };
      if (r.proposed && r.proposed.geometry) feats.push({ type: 'Feature', properties: Object.assign({ role: 'proposed' }, props), geometry: r.proposed.geometry });
      if (r.original && r.original.geometry) feats.push({ type: 'Feature', properties: Object.assign({ role: 'original' }, props), geometry: r.original.geometry });
      if (r.verification && r.verification.position) feats.push({ type: 'Feature', properties: Object.assign({ role: 'verification_position' }, props), geometry: { type: 'Point', coordinates: r.verification.position } });
    });
    return { type: 'FeatureCollection', name: 'aic-survey-export', crs_note: 'WGS84 longitude/latitude (RFC 7946 order)', features: feats };
  }
  function approvedExport(records, courses, measurementsById) {
    var out = { schema: SCHEMA.approved, data_schema: DATA_SCHEMA_VERSION, exported: nowISO(),
      note: 'Reviewed corrections only. Approval is not authorisation to deploy into a playing application.', courses: {}, corrections: [] };
    records.filter(function (r) { return r.status === 'active' && !r.sim && r.approval.status === 'approved'; }).forEach(function (r) {
      var c = courses[r.course]; if (!c) return;
      out.courses[r.course] = { name: c.name, data_version: c.version, production: c.production };
      var hole = c.holes.filter(function (h) { return h.hole === r.hole; })[0];
      if (appliedAs(r, hole)) return;      // already in the map
      out.corrections.push({ record: r.id, rev: r.rev, hash: r.hash, op: r.op, course: r.course, hole: r.hole, feature_id: r.featureId,
        class: r.featureClass, role: r.role, tee_sets: r.teeSets, base_hole_version: r.baseVersion,
        current_hole_version: hole && hole.version, conflict: conflictOf(r, hole),
        source_ref: r.original && r.original.source_ref, original_geometry: r.original && r.original.geometry,
        original_geometry_hash: r.original && r.original.geomHash, approved_geometry: r.proposed && r.proposed.geometry,
        method: r.method, source: r.source, quality: r.quality, displacement: r.displacement, change: r.change || null, replaces: r.replaces || null, checks: checkProposal(r, c, records), approved_at: r.approval.at,
        approval_note: r.approval.note, notes: r.notes, created: r.created,
        measurements: (r.measurementIds || []).map(function (id) { var m = measurementsById[id]; return m ? { id: id, kind: m.kind, n_raw: m.readings.length, result: m.result } : { id: id, missing: true }; }) });
    });
    return out;
  }

  var api = { SCHEMA: SCHEMA, DATA_SCHEMA_VERSION: DATA_SCHEMA_VERSION, OPS: OPS, STATUS_LABEL: STATUS_LABEL, CLASSES: CLASSES,
    hash: hash, stable: stable, contentHash: contentHash, geomHash: geomHash, uid: uid, newFeatureId: newFeatureId,
    createRecord: createRecord, revise: revise, withdraw: withdraw, setApproval: setApproval, conflictOf: conflictOf,
    appliedAs: appliedAs, similar: similar, checkProposal: checkProposal, mergeVisit: mergeVisit, activeRecords: activeRecords, latestFor: latestFor, featureStatus: featureStatus, missingItems: missingItems,
    holeProgress: holeProgress, validateBackup: validateBackup, planMerge: planMerge, backup: backup, geojson: geojson,
    approvedExport: approvedExport, computeDisplacement: computeDisplacement };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SVModel = api;
})(this);
