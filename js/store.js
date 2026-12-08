/* AI Caddie Survey - IndexedDB storage. Real and simulated data live in two separate databases, both with
   names no playing app uses. Nothing here ever clears another app's storage. window.SVStore */
(function (root) {
  'use strict';
  var NAMES = { real: 'aic_survey_v1', sim: 'aic_survey_sim_v1' };
  var STORES = { records: 'id', measurements: 'id', sessions: 'id', drafts: 'key', meta: 'key' };

  function open(mode) {
    var name = NAMES[mode];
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
  /* Only the simulation database can be deleted from the app. */
  function resetSim() {
    return new Promise(function (res, rej) {
      var rq = indexedDB.deleteDatabase(NAMES.sim);
      rq.onsuccess = function () { res(true); }; rq.onerror = function () { rej(rq.error); };
      rq.onblocked = function () { res(false); };
    });
  }
  root.SVStore = { open: open, resetSim: resetSim, NAMES: NAMES };
})(this);
