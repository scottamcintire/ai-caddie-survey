/* AI Caddie Survey service worker. Scope: this folder only. Touches only caches whose names start with
   "aic-survey-"; never another app's caches, and never IndexedDB (survey records). */
const VERSION = '1.0.0';
const APP_CACHE = 'aic-survey-app-' + VERSION;
const DATA_CACHE = 'aic-survey-data-v1';
const SHELL = ["./", "css/app.css", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "index.html", "js/app.js", "js/geo.js", "js/gps.js", "js/gpsproc.js", "js/map.js", "js/model.js", "js/store.js", "manifest.webmanifest", "shell.json", "version.json"];
const BASE = new URL('./', self.location).pathname;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('aic-survey-app-') && k !== APP_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
function networkFirst(req, fallbackKey) {
  return new Promise(resolve => {
    let done = false;
    const fromCache = () => caches.match(fallbackKey || req).then(r => r || caches.match(req, { ignoreSearch: true }));
    const timer = setTimeout(() => { fromCache().then(r => { if (r && !done) { done = true; resolve(r); } }); }, 4000);
    fetch(req).then(r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } })
      .catch(() => fromCache().then(r => { if (!done) { done = true; clearTimeout(timer); resolve(r || new Response('Offline and not cached', { status: 503 })); } }));
  });
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(BASE)) return;
  const p = u.pathname.slice(BASE.length);
  if (e.request.mode === 'navigate' || p === '' || p === 'index.html') { e.respondWith(networkFirst(e.request, './')); return; }
  if (p.startsWith('data/') || p === 'shell.json') { e.respondWith(networkFirst(e.request)); return; }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
