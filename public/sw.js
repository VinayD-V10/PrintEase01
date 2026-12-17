/* PrintEase background worker:
   1. keeps the app's files on the phone so it opens at once (updates arrive in the background)
   2. shows push notifications even when the app is closed. */
const SHELL_CACHE = 'printease-shell-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('printease-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API, payments, fonts: always the network

  // Opening the app: show the saved page at once, fetch the newest one in the background
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const saved = await cache.match('/');
        const fresh = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') cache.put('/', res.clone());
            return res;
          })
          .catch(() => null);
        if (saved) {
          event.waitUntil(fresh);
          return saved;
        }
        return (await fresh) || Response.error();
      })(),
    );
    return;
  }

  // App files have a unique name per version, so a saved copy is always right
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const saved = await cache.match(req);
        if (saved) return saved;
        const res = await fetch(req);
        const type = res.headers.get('content-type') || '';
        if (res.ok && res.type === 'basic' && !type.includes('text/html')) cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'PrintEase';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    vibrate: [200, 100, 200],
    data: { url: data.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.startsWith(self.location.origin)) {
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
