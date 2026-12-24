/* TRAIL service worker — after the first load, everything runs offline.
 * Strategy:
 *   documents (html)  → network-first (code updates always land), cache fallback offline
 *   heavy assets      → cache-first (model + libs never re-download)               */
'use strict';

const VERSION = 'trail-v6';
const IMMUTABLE = /^\/(?:vendor|models|icons)\//;   // pinned libs + model — cache forever
const ASSETS = [
  './', 'index.html', 'tv.html', 'phone.html', 'shared.js',
  'manifest.json', 'tv-manifest.json', 'phone-manifest.json',
  'vendor/qrcode.js', 'vendor/jsQR.js', 'vendor/peerjs.min.js',
  'vendor/pose-detection.min.js', 'models/movenet-lightning/model.json',
  'icons/icon-192.png', 'icons/icon-512.png',
  // tf.min.js + the 4.6 MB model bins are NOT precached — the phone page
  // streams them once with a visible progress bar, and the fetch handler
  // caches them for offline use. No double downloads on first run.
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.allSettled(ASSETS.map((a) => cache.add(new Request(a, { cache: 'reload' }))));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const path = new URL(req.url).pathname;
  const isDoc = req.mode === 'navigate' || req.destination === 'document' || /\.html(?:$|\?)/.test(req.url);

  e.respondWith((async () => {
    const cache = await caches.open(VERSION);

    if (IMMUTABLE.test(path)) {                    // model + vendored libs: cache-first
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return hit || new Response('offline', { status: 503 });
      }
    }

    // pages + our code files: network-first (updates always land), cache fallback
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: isDoc });
      if (hit) return hit;
      return new Response('offline', { status: 503 });
    }
  })());
});
