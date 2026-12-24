/* AI Caddie Survey - IndexedDB storage. Real and simulated data live in two separate databases, both with
   names no playing app uses. Nothing here ever clears another app's storage. window.SVStore */
(function (root) {
  'use strict';
  // The record database keeps its name and version for good: an update (or going back to an older app) always finds the
  // saved fieldwork. Photos, field checklists and their progress live in a second database, so the first never changes shape.
  var BASE = (root.SV_CHANNEL && root.SV_CHANNEL.db) || 'aic_survey';
  var NAMES = { real: BASE + '_v1', sim: BASE + '_sim_v1' };
  var XNAMES = { real: BASE + '_extras_v1', sim: BASE + '_sim_extras_v1' };
  var XSTORES = { photos: 'id', plans: 'id', visits: 'key' };
  var STORES = { records: 'id', measurements: 'id', sessions: 'id', drafts: 'key', meta: 'key' };

  function open(mode) { return openDb(NAMES[mode], STORES, mode); }
  function openExtras(mode) { return openDb(XNAMES[mode], XSTORES, mode); }
  function openDb(name, STORES, mode) {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open(name, 1);
      rq.onupgradeneeded = function () {
        var db = rq.result;
        Object.keys(STORES).forEach(function (s) {
          if (!db.objectStoreNames.contains(s)) {
            var os = db.createObjectStore(s, { keyPath: STORES[s] });
            if (s === 'records' || s === 'sessions' || s === 'measurements') os.createIndex('course', 'course', { unique: false });
          }
        });
      };
      rq.onsuccess = function () {
        var db = rq.result;
        db.onversionchange = function () { db.close(); };
        res(new Store(db, name, mode === 'sim'));
      };
      rq.onerror = function () { rej(rq.error); };
      rq.onblocked = function () { rej(new Error('Survey storage is open in another tab; close it and retry.')); };
    });
  }
  function Store(db, name, sim) { this.db = db; this.name = name; this.sim = sim; }
  Store.prototype._tx = function (store, mode, fn) {
    var db = this.db;
    return new Promise(function (res, rej) {
      var tx = db.transaction(store, mode), os = tx.objectStore(store), out;
      out = fn(os);
      tx.oncomplete = function () { res(out && typeof out === 'object' && typeof IDBRequest !== 'undefined' && out instanceof IDBRequest ? out.result : out); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error || new Error('transaction aborted')); };
    });
  };
  Store.prototype.put = function (store, obj) { return this._tx(store, 'readwrite', function (os) { os.put(obj); return obj; }); };
  Store.prototype.putAll = function (store, list) { return this._tx(store, 'readwrite', function (os) { list.forEach(function (o) { os.put(o); }); return list.length; }); };
  Store.prototype.get = function (store, key) { return this._tx(store, 'readonly', function (os) { return os.get(key); }); };
  Store.prototype.all = function (store) { return this._tx(store, 'readonly', function (os) { return os.getAll(); }); };
  Store.prototype.del = function (store, key) { return this._tx(store, 'readwrite', function (os) { os['delete'](key); }); };
  Store.prototype.meta = function (key) { return this.get('meta', key).then(function (r) { return r ? r.value : undefined; }); };
  Store.prototype.setMeta = function (key, value) { return this.put('meta', { key: key, value: value }); };
  Store.prototype.close = function () { this.db.close(); };
  /* Read another copy of this tool's records on this device (never written, never created). null if there is none. */
  function readOther(base) {
    function grab(name, stores) {
      return new Promise(function (res, rej) {
        var rq = indexedDB.open(name), absent = false;
        rq.onupgradeneeded = function () { absent = true; rq.transaction.abort(); };
        rq.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); if (absent) res(null); else rej(rq.error); };
        rq.onsuccess = function () {
          var db = rq.result, out = {}, names = stores.filter(function (s) { return db.objectStoreNames.contains(s); });
          if (!names.length) { db.close(); return res(null); }
          var tx = db.transaction(names, 'readonly');
          names.forEach(function (s) { var q = tx.objectStore(s).getAll(); q.onsuccess = function () { out[s] = q.result; }; });
          tx.oncomplete = function () { db.close(); res(out); }; tx.onerror = function () { db.close(); rej(tx.error); };
        };
      });
    }
    return Promise.all([grab(base + '_v1', ['records', 'measurements', 'sessions', 'drafts']), grab(base + '_extras_v1', ['photos', 'visits'])])
      .then(function (r) { return r[0] && Object.assign({ name: base + '_v1' }, r[0], r[1] || {}); });
  }
  /* Only the simulation database can be deleted from the app. */
  function resetSim() { return Promise.all([NAMES.sim, XNAMES.sim].map(drop)).then(function (r) { return r[0]; }); }
  function drop(name) {
    return new Promise(function (res, rej) {
      var rq = indexedDB.deleteDatabase(name);
      rq.onsuccess = function () { res(true); }; rq.onerror = function () { rej(rq.error); };
      rq.onblocked = function () { res(false); };
    });
  }
  root.SVStore = { open: open, openExtras: openExtras, readOther: readOther, resetSim: resetSim, NAMES: NAMES };
})(this);
