// Newest version when online, last seen version when not.
const CACHE = 'tasks-v1';
const SHELL = ['./', 'app.css', 'app.js', 'manifest.webmanifest', 'tasks.json', 'icon-180.png', 'icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('tasks-') && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(url.href, { cache: 'no-cache', signal: AbortSignal.timeout(12000) });
      if (res.ok) await cache.put(url.pathname, res.clone());
      return res;
    } catch (error) {
      const old = await cache.match(url.pathname);
      if (old) return old;
      throw error;
    }
  })());
});
