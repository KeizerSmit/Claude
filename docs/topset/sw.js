// Topset service worker: start direct uit de cache, haal nieuwe versies op de achtergrond op.
const VERSION = 'topset-t1';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'css/topset.css',
  'js/app.js', 'js/util.js', 'js/store.js', 'js/strength.js', 'js/coach.js', 'js/bodymap.js', 'js/charts.js', 'js/interact.js', 'js/icons.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('topset-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.includes('/topset/')) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => null);
    if (cached) { e.waitUntil(network); return cached; }
    return (await network) || (await cache.match('index.html')) || Response.error();
  }));
});
