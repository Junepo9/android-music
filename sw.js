/* Sonora — service worker.
   - App shell: cached for offline use.
   - Audio: plays once from the network, keeps a full copy in the Cache API, and serves
     it again from that copy (with Range support, so seeking still works).
   - Prefetch: saves the next song before it starts.
*/

const VERSION = 'sonora-shell-v12';
const AUDIO_CACHE = 'sonora-audio-v1';
const KEY_PREFIX = '/__sonora_audio__/';
const SHELL_ASSETS = [
  './index.html',
  './styles.css',
  './js/app.js?v=6',
  './js/api.js?v=6',
  './js/player.js?v=6',
  './js/dom.js?v=6',
  './js/cache.js?v=6',
  './js/account.js?v=6',
  './js/youtube.js?v=6',
  './js/ytplayer.js?v=6',
  './js/lyrics.js?v=6',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

let cacheAudio = true;
const inflight = new Map(); // stream url -> Promise

function keyFor(url) {
  return self.location.origin + KEY_PREFIX + '?u=' + encodeURIComponent(url);
}

function isCacheableAudio(url) {
  if (/^https:\/\/api\.audius\.co\/v1\/tracks\/[^/]+\/stream(\?|$)/.test(url)) return true;
  if (/^https:\/\/archive\.org\/download\/[^/]+\/.+\.(mp3|ogg|oga|m4a|mp4|flac|wav|opus)(\?|$)/i.test(url)) return true;
  if (/^https:\/\/audio-ssl\.itunes\.apple\.com\/itunes-assets\/.+\.(m4a|mp3|aac|m4p)(\?|$)/i.test(url)) return true;
  if (/^https:\/\/cdnt-preview\.dzcdn\.net\/.+\.mp3(\?|$)/i.test(url)) return true;
  if (/^https:\/\/cdn-preview-[a-z0-9]+\.deezer\.com\/.+\.mp3(\?|$)/i.test(url)) return true;
  return false;
}

function cleanHeaders(src, extra) {
  const headers = new Headers(src);
  for (const name of ['content-range', 'content-encoding', 'vary', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']) {
    headers.delete(name);
  }
  headers.set('Accept-Ranges', 'bytes');
  if (!headers.has('Access-Control-Allow-Origin')) headers.set('Access-Control-Allow-Origin', '*');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  }
  return headers;
}

function isAudioResponse(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return res.ok && (ct.startsWith('audio/') || ct.includes('octet-stream') || ct.includes('mpeg') || ct.includes('mp4') || ct.includes('ogg'));
}

/* 0 = request starts at byte 0 (no Range, or "bytes=0-"). -1 = anything else. */
function rangeStart(range) {
  if (!range) return 0;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
  if (!m) return -1;
  if (m[1] === '' || m[2] !== '') return -1;
  return Number(m[1]);
}

async function rangeFromCache(hit, range) {
  const headers = cleanHeaders(hit.headers);
  const m = range ? /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim()) : null;
  if (!m) {
    return new Response(hit.body, { status: 200, statusText: 'OK', headers });
  }
  const buf = await hit.arrayBuffer();
  const total = buf.byteLength;
  let start;
  let end;
  if (m[1] === '') {
    const n = m[2] === '' ? 0 : Number(m[2]);
    start = Math.max(0, total - n);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  if (!isFinite(start) || !isFinite(end) || start < 0 || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers: { 'Content-Range': 'bytes */' + total, 'Accept-Ranges': 'bytes' },
    });
  }
  const chunk = buf.slice(start, end + 1);
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
  headers.set('Content-Length', String(chunk.byteLength));
  return new Response(chunk, { status: 206, statusText: 'Partial Content', headers });
}

async function notify(url, size) {
  try {
    const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
    for (const c of clients) c.postMessage({ type: 'sonora:audio-cached', url, size });
  } catch { /* no clients */ }
}

function trackWork(event, promise) {
  try { event.waitUntil(promise); } catch { /* event already done */ }
}

/* Download a song in the background and keep it. No player is attached. */
function prefetchAudio(event, url) {
  if (!isCacheableAudio(url)) return Promise.resolve();
  const job = (async () => {
    const cache = await caches.open(AUDIO_CACHE);
    const key = keyFor(url);
    if (await cache.match(key)) return;
    if (inflight.has(url)) return inflight.get(url);
    const task = (async () => {
      const res = await fetch(url, { headers: { Accept: 'audio/*,*/*' } });
      if (!isAudioResponse(res)) return;
      const size = Number(res.headers.get('content-length')) || 0;
      const headers = cleanHeaders(res.headers, {
        'X-Sonora-Size': String(size),
        'X-Sonora-Cached': String(Date.now()),
      });
      await cache.put(key, new Response(res.body, { status: 200, statusText: 'OK', headers }));
      await notify(url, size);
    })().catch(() => {}).finally(() => { inflight.delete(url); });
    inflight.set(url, task);
    return task;
  })();
  trackWork(event, job);
  return job;
}

/* Stream a song to the player and keep a copy at the same time. */
async function serveAudio(event, req, url) {
  const cache = await caches.open(AUDIO_CACHE);
  const key = keyFor(url);
  const range = req.headers.get('range');
  const hit = await cache.match(key);
  if (hit) return rangeFromCache(hit, range);

  const start = rangeStart(range);
  if (!cacheAudio || start !== 0 || inflight.has(url)) {
    // Not caching right now, or this is a seek/chunk request: let the network answer it.
    return fetch(req);
  }

  const res = await fetch(url, { headers: { Accept: 'audio/*,*/*' } });
  if (!isAudioResponse(res)) return res;

  const size = Number(res.headers.get('content-length')) || 0;
  const headers = cleanHeaders(res.headers, {
    'X-Sonora-Size': String(size),
    'X-Sonora-Cached': String(Date.now()),
  });
  const toCache = new Response(res.body, { status: 200, statusText: 'OK', headers });
  const forClient = toCache.clone();
  const task = cache.put(key, toCache)
    .then(() => notify(url, size))
    .catch(() => {})
    .finally(() => { inflight.delete(url); });
  inflight.set(url, task);
  trackWork(event, task);
  return forClient;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== VERSION && k !== AUDIO_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'config') {
    cacheAudio = msg.cacheAudio !== false;
    return;
  }
  if (msg.type === 'prefetch' && typeof msg.url === 'string') {
    prefetchAudio(event, msg.url);
    return;
  }
  if (msg.type === 'delete-audio' && typeof msg.url === 'string') {
    const task = caches.open(AUDIO_CACHE).then((cache) => cache.delete(keyFor(msg.url))).catch(() => {});
    trackWork(event, task);
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = req.url;

  if (isCacheableAudio(url)) {
    event.respondWith(
      serveAudio(event, req, url).catch(() => fetch(req))
    );
    return;
  }

  let parsed;
  try { parsed = new URL(url); } catch { return; }
  if (parsed.origin !== self.location.origin) return; // other music, radio, API: network only

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./index.html').then((hit) => hit || caches.match('./')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});
