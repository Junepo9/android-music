/* Android's music — offline music.
   Offline downloading only works inside the Android APK. The APK saves the
   audio files to the phone's storage through the AndroidMusic bridge.
   On the website this module is disabled: no songs are saved. */
import { streamUrl } from './api.js?v=18';

const AUTO_KEY = 'sonora:autosave:v1';
const OFFLINE_PREFIX = '__offline__/';

const bridge = (typeof window !== 'undefined' && window.AndroidMusic) ? window.AndroidMusic : null;
export const isApk = !!(bridge && (typeof bridge.isApk !== 'function' || bridge.isApk() === true));

let entries = []; // { key, track, size, savedAt }
const meta = new Map(); // key -> slim track (while saving)
const pending = new Map(); // key -> { loaded, total, pct }
const listeners = new Set();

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

/* ---------- support ---------- */

/** True when this device can save songs (APK only). */
export function offlineSupported() {
  return isApk;
}

export function offlineDir() {
  if (!isApk || typeof bridge.getStorage !== 'function') return '';
  try { return JSON.parse(bridge.getStorage() || '{}').dir || ''; } catch { return ''; }
}

export function storageInfo() {
  if (!isApk || typeof bridge.getStorage !== 'function') return { free: 0, total: 0, dir: '' };
  try { return JSON.parse(bridge.getStorage() || '{}'); } catch { return { free: 0, total: 0, dir: '' }; }
}

/* ---------- settings ---------- */

export function autoSaveEnabled() {
  try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; }
}

export function setAutoSave(on) {
  try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  postConfig();
}

export function canAutoSave() {
  if (!isApk) return false;
  if (!autoSaveEnabled()) return false;
  const c = (typeof navigator !== 'undefined' && navigator.connection) || {};
  if (c.saveData) return false;
  if (/^(slow-2g|2g)$/.test(c.effectiveType || '')) return false;
  return true;
}

export function postConfig() { /* no service worker audio in the APK */ }

/* ---------- lookups ---------- */

function keyFor(trackOrUrl) {
  if (!trackOrUrl) return '';
  if (typeof trackOrUrl === 'object') return trackOrUrl.key || '';
  if (entries.some((e) => e.key === trackOrUrl)) return trackOrUrl;
  const url = String(trackOrUrl);
  for (const e of entries) {
    try { if (streamUrl(e.track) === url) return e.key; } catch { /* ignore */ }
  }
  return '';
}

export function isCached(trackOrUrl) {
  if (!isApk) return false;
  const key = keyFor(trackOrUrl);
  return !!key && entries.some((e) => e.key === key);
}

export function isPending(trackOrUrl) {
  if (!isApk) return false;
  const key = keyFor(trackOrUrl);
  return !!key && pending.has(key);
}

export function pendingInfo(trackOrUrl) {
  if (!isApk) return null;
  const key = keyFor(trackOrUrl);
  return key ? pending.get(key) || null : null;
}

/** URL the audio element should use for a saved song (APK only). */
export function offlineUrl(trackOrUrl) {
  if (!isApk) return '';
  const key = keyFor(trackOrUrl);
  if (!key || !entries.some((e) => e.key === key)) return '';
  const origin = (typeof location !== 'undefined' && location.origin) ? location.origin : 'https://junepo9.github.io';
  return `${origin}/android-music/${OFFLINE_PREFIX}${encodeURIComponent(key)}`;
}

/** Saved tracks, newest first. Each item is { url, key, track, size, cachedAt, lastPlayed }. */
export function offlineList() {
  return entries
    .slice()
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .map((e) => ({ url: e.key, key: e.key, track: e.track, size: e.size, cachedAt: e.savedAt, lastPlayed: e.savedAt }));
}

export function offlineBytes() {
  return entries.reduce((sum, e) => sum + (Number(e.size) || 0), 0);
}

/** Downloads that are still running: [{ key, track, loaded, total, pct }]. */
export function pendingList() {
  const out = [];
  for (const [key, p] of pending.entries()) {
    const track = meta.get(key);
    if (track) out.push({ key, track, loaded: p.loaded || 0, total: p.total || 0, pct: Number.isFinite(p.pct) ? p.pct : -1 });
  }
  return out;
}

export function fmtBytes(n) {
  const bytes = Number(n) || 0;
  if (bytes <= 0) return '0 MB';
  const mb = bytes / 1048576;
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  if (mb >= 10) return Math.round(mb) + ' MB';
  return mb.toFixed(1) + ' MB';
}

/* ---------- actions (APK only) ---------- */

export function registerTrack(track) {
  if (!isApk || !track || track.live) return '';
  const key = track.key;
  if (!key) return '';
  if (entries.some((e) => e.key === key) || pending.has(key)) {
    return streamUrl(track);
  }
  return streamUrl(track);
}

export function prefetch(track, { force = false } = {}) {
  if (!isApk) return false;
  if (!track || track.live || !track.key) return false;
  const url = streamUrl(track);
  if (!url) return false;
  if (isCached(track) || pending.has(track.key)) return false;
  if (!force && !canAutoSave()) return false;
  const s = slim(track);
  meta.set(track.key, s);
  pending.set(track.key, { loaded: 0, total: 0, pct: -1 });
  try {
    bridge.saveTrack(track.key, url, JSON.stringify(s));
  } catch {
    pending.delete(track.key);
    return false;
  }
  notify();
  return true;
}

export function touch(track) { /* order is by save time in the APK */ }

export function remove(trackOrUrl) {
  if (!isApk) return;
  const key = keyFor(trackOrUrl);
  if (!key) return;
  pending.delete(key);
  meta.delete(key);
  try { bridge.deleteSaved(key); } catch { /* ignore */ }
  entries = entries.filter((e) => e.key !== key);
  notify();
}

export function clearAll() {
  if (!isApk) return;
  pending.clear();
  meta.clear();
  entries = [];
  try { bridge.clearSaved(); } catch { /* ignore */ }
  notify();
}

/* ---------- bridge events ---------- */

function refresh() {
  if (!isApk || typeof bridge.listSaved !== 'function') return;
  try {
    const raw = JSON.parse(bridge.listSaved() || '[]');
    const out = [];
    for (const o of raw) {
      if (!o || !o.key) continue;
      out.push({ key: o.key, track: o.track || {}, size: Number(o.size) || 0, savedAt: Number(o.savedAt) || 0 });
    }
    entries = out;
  } catch { /* keep old list */ }
}

function onNative(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'progress') {
    pending.set(msg.key, { loaded: Number(msg.loaded) || 0, total: Number(msg.total) || 0, pct: Number(msg.pct) || -1 });
    notify();
    return;
  }
  if (msg.type === 'saved') {
    pending.delete(msg.key);
    meta.delete(msg.key);
    refresh();
    notify();
    return;
  }
  if (msg.type === 'error') {
    pending.delete(msg.key);
    meta.delete(msg.key);
    notify();
    return;
  }
  if (msg.type === 'deleted' || msg.type === 'cleared') {
    refresh();
    notify();
  }
}

/** Start listening for offline events. Only active in the APK. */
export function initCache(onChange) {
  if (typeof onChange === 'function') listeners.add(onChange);
  if (!isApk) {
    entries = [];
    pending.clear();
    notify();
    return;
  }
  if (typeof window !== 'undefined') window.__androidOffline = onNative;
  refresh();
  notify();
}
