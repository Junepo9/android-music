/* Sonora — service worker.
   - Cache the app shell so it opens fast and works offline.
   - Cache full audio files on demand and serve them without the network.
*/
const VERSION = 'v8';
const SHELL_CACHE = 'sonora-shell-' + VERSION;
const AUDIO_CACHE = 'sonora-audio-v1';
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-maskable-512.png',
  './js/app.js',
  './js/api.js',
  './js/player.js',
  './js/cache.js',
  './js/dom.js',
  './js/account.js',
  './js/youtube.js',
  './js/ytplayer.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('sonora-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

// Turn a stream URL into the cache key used for its stored copy.
function audioCacheKey(url) {
  return new Request(new URL('/__sonora_audio__/?u=' + encodeURIComponent(url), self.location.origin).href, { method: 'GET' });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Audio streams: serve a saved copy when one exists, otherwise go to the network.
  if (url.pathname === '/__sonora_audio__/') {
    const original = url.searchParams.get('u');
    if (!original) return;
    event.respondWith(
      caches.open(AUDIO_CACHE).then((cache) =>
        cache.match(audioCacheKey(original)).then((cached) => {
          if (cached) return cached;
          return fetch(original).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              cache.put(audioCacheKey(original), copy).catch(() => {});
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Other requests (app shell, images, API): cache-first for shell, network-first for the rest.
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok && SHELL_ASSETS.includes(url.pathname.replace(/^\//, './'))) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
    })
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'prefetch') {
    const url = msg.url;
    if (!url) return;
    fetch(url, { mode: 'cors' }).then(async (res) => {
      if (!res.ok) return;
      const cache = await caches.open(AUDIO_CACHE);
      const size = Number(res.headers.get('content-length')) || 0;
      await cache.put(audioCacheKey(url), new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      }));
      const clients = await self.clients.matchAll();
      for (const c of clients) c.postMessage({ type: 'sonora:audio-cached', url, size });
    }).catch(() => {});
  }
  if (msg.type === 'delete-audio') {
    caches.open(AUDIO_CACHE).then((cache) => cache.delete(audioCacheKey(msg.url))).catch(() => {});
  }
  if (msg.type === 'config') {
    // store config if needed; audio caching is decided client-side via prefetch calls
  }
});
