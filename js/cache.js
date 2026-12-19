/* Sonora — offline audio cache (client side).
   The service worker keeps full audio copies in the Cache API and serves them again
   without a network request. This module keeps the list, sizes and the auto-save setting.
*/
import { streamUrl } from './api.js?v=7';

const CACHE_NAME = 'sonora-audio-v1';
const INDEX_KEY = 'sonora:offline:v1';
const AUTO_KEY = 'sonora:autosave:v1';
const LIMIT_BYTES = 600 * 1024 * 1024; // keep at most 600 MB of saved audio

let index = loadIndex();
const meta = new Map(); // url -> track, for downloads that are still running
const listeners = new Set();

function loadIndex() {
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function saveIndex() {
  try { localStorage.setItem(INDEX_KEY, JSON.stringify(index)); } catch { /* full */ }
}

function notify() {
  for (const fn of listeners) {
    try { fn(); } catch { /* a listener failed */ }
  }
}

function slim(t) {
  return {
    key: t.key, source: t.source, id: t.id, title: t.title, artist: t.artist,
    artwork: t.artwork || null, duration: t.duration || 0, live: false,
    url: (t.source === 'archive' || t.source === 'itunes' || t.source === 'deezer') ? t.url : undefined,
    album: t.album || undefined,
    preview: t.preview || undefined,
  };
}

function post(msg) {
  try {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    if (sw.controller) sw.controller.postMessage(msg);
    else sw.ready.then((reg) => reg.active && reg.active.postMessage(msg)).catch(() => {});
  } catch { /* no service worker */ }
}

/* ---------- settings ---------- */

export function autoSaveEnabled() {
  try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; }
}

export function setAutoSave(on) {
  try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  postConfig();
}

/** Auto-saving is off on data saver and slow networks. */
export function canAutoSave() {
  if (!autoSaveEnabled()) return false;
  const c = (typeof navigator !== 'undefined' && navigator.connection) || {};
  if (c.saveData) return false;
  if (/^(slow-2g|2g)$/.test(c.effectiveType || '')) return false;
  return true;
}

export function postConfig() {
  post({ type: 'config', cacheAudio: canAutoSave() });
}

/* ---------- queries ---------- */

export function isCached(trackOrUrl) {
  const url = typeof trackOrUrl === 'string' ? trackOrUrl : streamUrl(trackOrUrl);
  return !!(url && index[url] && index[url].cachedAt);
}

export function isPending(trackOrUrl) {
  const url = typeof trackOrUrl === 'string' ? trackOrUrl : streamUrl(trackOrUrl);
  return !!(url && index[url] && !index[url].cachedAt);
}

/** Saved tracks, newest first. Each item is { url, track, size, cachedAt, lastPlayed }. */
export function offlineList() {
  const out = [];
  for (const [url, entry] of Object.entries(index)) {
    if (entry && entry.track && entry.cachedAt) out.push({ url, ...entry });
  }
  out.sort((a, b) => (b.cachedAt || 0) - (a.cachedAt || 0));
  return out;
}

export function offlineBytes() {
  return offlineList().reduce((sum, e) => sum + (Number(e.size) || 0), 0);
}

export function fmtBytes(n) {
  const bytes = Number(n) || 0;
  if (bytes <= 0) return '0 MB';
  const mb = bytes / 1048576;
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  if (mb >= 10) return Math.round(mb) + ' MB';
  return mb.toFixed(1) + ' MB';
}

/* ---------- actions ---------- */

/** Remember the track that belongs to a stream URL. */
export function registerTrack(track) {
  if (!track || track.live) return '';
  const url = streamUrl(track);
  if (!url) return '';
  meta.set(url, slim(track));
  return url;
}

/** Ask the service worker to save a track now. Returns false if there is nothing to save. */
export function prefetch(track, { force = false } = {}) {
  if (!track || track.live) return false;
  const url = streamUrl(track);
  if (!url) return false;
  if (isCached(url)) return false;
  if (!force && !canAutoSave()) return false;
  const s = slim(track);
  meta.set(url, s);
  if (!index[url]) {
    index[url] = { track: s, size: 0, cachedAt: 0, lastPlayed: 0 };
    saveIndex();
  }
  post({ type: 'prefetch', url });
  notify();
  return true;
}

/** Mark a track as played (for the cache clean-up order). */
export function touch(track) {
  const url = streamUrl(track);
  if (!url || !index[url]) return;
  index[url].lastPlayed = Date.now();
  saveIndex();
}

function removeEntry(url, emit) {
  if (!url) return;
  delete index[url];
  meta.delete(url);
  saveIndex();
  post({ type: 'delete-audio', url });
  if (emit) notify();
}

export function remove(url) {
  removeEntry(url, true);
}

export function clearAll() {
  const urls = Object.keys(index);
  index = {};
  meta.clear();
  saveIndex();
  for (const url of urls) post({ type: 'delete-audio', url });
  notify();
}

/* ---------- service worker messages ---------- */

function handleCached(url, size) {
  if (!url) return;
  const entry = index[url];
  const track = (entry && entry.track) || meta.get(url);
  if (!track) {
    removeEntry(url, false);
    return;
  }
  meta.delete(url);
  index[url] = {
    track,
    size: Number(size) || Number(entry && entry.size) || 0,
    cachedAt: Date.now(),
    lastPlayed: (entry && entry.lastPlayed) || 0,
  };
  saveIndex();
  evictIfNeeded(url);
  notify();
}

function evictIfNeeded(keepUrl) {
  let total = offlineBytes();
  if (total <= LIMIT_BYTES) return;
  const items = offlineList().sort((a, b) => (a.lastPlayed || a.cachedAt || 0) - (b.lastPlayed || b.cachedAt || 0));
  for (const item of items) {
    if (total <= LIMIT_BYTES * 0.9) break;
    if (item.url === keepUrl) continue;
    removeEntry(item.url, false);
    total -= Number(item.size) || 0;
  }
}

async function reconcile() {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    const present = new Map(); // original url -> size
    for (const req of keys) {
      let original = null;
      try {
        const u = new URL(req.url);
        if (u.pathname === '/__sonora_audio__/') original = u.searchParams.get('u');
      } catch { /* not ours */ }
      if (!original) continue;
      let size = 0;
      try {
        const res = await cache.match(req);
        if (res) size = Number(res.headers.get('X-Sonora-Size')) || Number(res.headers.get('content-length')) || 0;
      } catch { /* ignore */ }
      present.set(original, size);
    }
    for (const [url, size] of present) {
      const entry = index[url];
      if (!entry) continue;
      if (!entry.cachedAt) entry.cachedAt = Date.now();
      if (!entry.size && size) entry.size = size;
    }
    for (const url of Object.keys(index)) {
      if (!present.has(url) && !meta.has(url)) delete index[url];
    }
    for (const req of keys) {
      let original = null;
      try {
        const u = new URL(req.url);
        if (u.pathname === '/__sonora_audio__/') original = u.searchParams.get('u');
      } catch { /* ignore */ }
      if (original && !index[original] && !meta.has(original)) {
        try { await cache.delete(req); } catch { /* ignore */ }
      }
    }
    saveIndex();
  } catch { /* Cache API not available */ }
  notify();
}

/** Start listening for cache events from the service worker. */
export async function initCache(onChange) {
  if (typeof onChange === 'function') listeners.add(onChange);
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const msg = event.data || {};
        if (msg.type === 'sonora:audio-cached') handleCached(msg.url, msg.size);
      });
      navigator.serviceWorker.addEventListener('controllerchange', () => postConfig());
    } catch { /* ignore */ }
  }
  await reconcile();
  postConfig();
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      if (reg && reg.active) reg.active.postMessage({ type: 'config', cacheAudio: canAutoSave() });
    } catch { /* ignore */ }
  }
}
