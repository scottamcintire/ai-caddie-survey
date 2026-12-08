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
    correction_proposed: 'Correction Proposed', needs_review: 'Needs Review', approved: 'Approved', not_applicable: 'Not Applicable'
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

  /* conflict: production data changed since the record was made */
  function conflictOf(rec, hole) {
    if (!hole) return 'hole not in current course data';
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
    if (!r) return flagged ? 'needs_review' : 'not_surveyed';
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
    var added = {}; recs.forEach(function (r) { if (r.op === 'add') added[r.featureId] = 1; });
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

  /* -------- exports ------------------------------------------------------------------------------------- */
  function backup(db, data, app) {
    return { schema: SCHEMA.backup, data_schema: DATA_SCHEMA_VERSION, app: app, exported: nowISO(), database: db.name,
      simulation: db.sim, course_data_versions: data.versions || {}, records: data.records, measurements: data.measurements,
      sessions: data.sessions, drafts: data.drafts || [] };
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
      out.corrections.push({ record: r.id, rev: r.rev, hash: r.hash, op: r.op, course: r.course, hole: r.hole, feature_id: r.featureId,
        class: r.featureClass, role: r.role, tee_sets: r.teeSets, base_hole_version: r.baseVersion,
        current_hole_version: hole && hole.version, conflict: conflictOf(r, hole),
        source_ref: r.original && r.original.source_ref, original_geometry: r.original && r.original.geometry,
        original_geometry_hash: r.original && r.original.geomHash, approved_geometry: r.proposed && r.proposed.geometry,
        method: r.method, source: r.source, quality: r.quality, displacement: r.displacement, approved_at: r.approval.at,
        approval_note: r.approval.note, notes: r.notes, created: r.created,
        measurements: (r.measurementIds || []).map(function (id) { var m = measurementsById[id]; return m ? { id: id, kind: m.kind, n_raw: m.readings.length, result: m.result } : { id: id, missing: true }; }) });
    });
    return out;
  }

  var api = { SCHEMA: SCHEMA, DATA_SCHEMA_VERSION: DATA_SCHEMA_VERSION, OPS: OPS, STATUS_LABEL: STATUS_LABEL, CLASSES: CLASSES,
    hash: hash, stable: stable, contentHash: contentHash, geomHash: geomHash, uid: uid, newFeatureId: newFeatureId,
    createRecord: createRecord, revise: revise, withdraw: withdraw, setApproval: setApproval, conflictOf: conflictOf,
    activeRecords: activeRecords, latestFor: latestFor, featureStatus: featureStatus, missingItems: missingItems,
    holeProgress: holeProgress, validateBackup: validateBackup, planMerge: planMerge, backup: backup, geojson: geojson,
    approvedExport: approvedExport, computeDisplacement: computeDisplacement };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SVModel = api;
})(this);
