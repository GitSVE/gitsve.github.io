/* Hors ligne : l'app et le fond de carte sont mis en cache à l'installation. */
const VERSION = 'carnets-v11';
const COQUILLE = ['./', 'index.html', 'manifest.webmanifest', 'local-db.js', 'leaflet.js', 'leaflet.css', 'topojson-client.min.js', 'terres.json', 'lignes.json', 'icon-192.png', 'icon-512.png', 'raccourci-depense.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(COQUILLE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname === 'nominatim.openstreetmap.org') return;
  const local = u.origin === location.origin, polices = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!local && !polices) return;
  if (local && (e.request.mode === 'navigate' || u.pathname.endsWith('/index.html'))) {
    // page : réseau d'abord (pour recevoir les mises à jour), cache si hors ligne
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { const c = r.clone(); caches.open(VERSION).then(x => x.put('index.html', c)); return r; }).catch(() => caches.match('index.html')));
    return;
  }
  e.respondWith(caches.match(e.request).then(m => m || fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') { const c = r.clone(); caches.open(VERSION).then(x => x.put(e.request, c)); } return r; })));
});
