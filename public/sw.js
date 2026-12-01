// Service worker: guarda la app para que abra rapido y funcione aunque la red tarde.
// La pagina principal siempre se pide primero a la red, para recibir las versiones nuevas.
const CACHE = 'hormiguero-v5';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(claves => Promise.all(claves.filter(c => c !== CACHE).map(c => caches.delete(c))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(r => { const copia = r.clone(); caches.open(CACHE).then(c => c.put(req, copia)); return r; })
        .catch(() => caches.match(req).then(r => r || caches.match('./'))),
    );
    return;
  }
  // Archivos con hash en el nombre: primero la copia guardada.
  e.respondWith(
    caches.match(req).then(guardada => guardada || fetch(req).then(r => {
      if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
      return r;
    })),
  );
});
