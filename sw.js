/* Ancien service worker de Carnets (à la racine) : se désinstalle et vide ses anciens caches.
   L'appli vit désormais sur /carnets-voyage/ avec son propre service worker. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => /^carnets-v\d+$/.test(k)).map(k => caches.delete(k))))
    .then(() => self.registration.unregister())
    .then(() => self.clients.matchAll({ type: 'window' }))
    .then(cs => cs.forEach(c => c.navigate(c.url))));
});
