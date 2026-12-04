/*
 * TLC Loads service worker — page-shell cache only.
 *
 * Rules:
 *   - /api/* is NEVER cached (prices, loads, invoices, escrow state stay live).
 *   - Page navigations: network first, offline.html when the network is down.
 *   - Static assets: stale-while-revalidate from the same origin only.
 *   - Cross-origin requests are left alone.
 *
 * Bump CACHE_VERSION whenever the shell or asset list changes.
 */
const CACHE_VERSION = 'tlc-shell-v6';

const SHELL = [
  '/',
  '/index.html',
  '/offline.html',
  '/assets/app.js',
  '/assets/board-ui.js',
  '/assets/styles.css',
  '/assets/us-cities.js',
  '/assets/qrcode.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon.ico'
];

self.addEventListener('install', function (event) {
  event.waitUntil((async function () {
    const cache = await caches.open(CACHE_VERSION);
    // Add what exists; a missing optional asset must not block install.
    await Promise.all(SHELL.map(async function (url) {
      try { await cache.add(url); } catch (err) { /* non-fatal */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    const keys = await caches.keys();
    await Promise.all(keys.filter(function (k) { return k !== CACHE_VERSION; })
      .map(function (k) { return caches.delete(k); }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  // /api/* — always live, never stored in any cache.
  if (url.pathname.indexOf('/api/') === 0) {
    event.respondWith(fetch(req));
    return;
  }

  // Page navigations — network first, offline.html on failure.
  if (req.mode === 'navigate') {
    event.respondWith((async function () {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE_VERSION);
        const copy = fresh.clone();
        cache.put(req, copy);
        return fresh;
      } catch (err) {
        const off = await caches.match('/offline.html');
        return off || Response.error();
      }
    })());
    return;
  }

  // Static assets — cached copy first, then refresh in the background.
  event.respondWith((async function () {
    const cache = await caches.open(CACHE_VERSION);
    const hit = await cache.match(req);
    const net = fetch(req).then(function (res) {
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        cache.put(req, copy);
      }
      return res;
    }).catch(function () { return null; });
    if (hit) return hit;
    const fresh = await net;
    if (fresh) return fresh;
    return caches.match('/offline.html') || Response.error();
  })());
});
