/* Sonora — offline audio cache. */
const CACHE = 'sonora-audio-v1';
const KEY_PREFIX = '/__sonora_audio__/';

function keyFor(url) {
  return self.location ? (self.location.origin + KEY_PREFIX + '?u=' + encodeURIComponent(url)) : (KEY_PREFIX + '?u=' + encodeURIComponent(url));
}

export async function isCached(url) {
  try {
    const cache = await caches.open(CACHE);
    return !!(await cache.match(keyFor(url)));
  } catch { return false; }
}

export async function cachedSize(url) {
  try {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(keyFor(url));
    if (!hit) return 0;
    const h = hit.headers.get('X-Sonora-Size');
    if (h) return Number(h) || 0;
    const buf = await hit.arrayBuffer();
    return buf.byteLength;
  } catch { return 0; }
}

export async function listCached() {
  try {
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    const out = [];
    for (const req of keys) {
      if (!req.url.includes(KEY_PREFIX)) continue;
      const u = new URL(req.url);
      const url = u.searchParams.get('u');
      if (!url) continue;
      const hit = await cache.match(req);
      if (!hit) continue;
      const size = Number(hit.headers.get('X-Sonora-Size')) || 0;
      out.push({ url, size, cachedAt: Number(hit.headers.get('X-Sonora-Cached')) || 0 });
    }
    return out;
  } catch { return []; }
}

export async function removeCached(url) {
  try {
    const cache = await caches.open(CACHE);
    await cache.delete(keyFor(url));
  } catch { /* ignore */ }
}

export async function clearCache() {
  try { await caches.delete(CACHE); } catch { /* ignore */ }
}

export function prefetch(url) {
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'prefetch', url });
    }
  } catch { /* ignore */ }
}

export function setCacheEnabled(enabled) {
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'config', cacheAudio: !!enabled });
    }
  } catch { /* ignore */ }
}
