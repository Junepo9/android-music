/* Sonora — optional account sync.
   Keeps liked songs, recently played and settings in a hidden file in the user's
   Google Drive app folder (appDataFolder). No Sonora server is needed.
   Sign-in is optional: the app works fully without it.
*/
import { ensureToken, isSignedIn, getToken, isEmbeddedSignedIn, fetchLikedVideos as ytFetchLikedVideos } from './youtube.js?v=20';

const LIKED_KEY = 'sonora:liked:v1';
const RECENT_KEY = 'sonora:recent:v1';
const VOLUME_KEY = 'sonora:volume:v1';
const AUTO_KEY = 'sonora:autosave:v1';
const RECO_KEY = 'sonora:reco:v1';
const META_KEY = 'sonora:sync:meta:v1';
const PLUGIN_KEY = 'sonora:plugins:v1';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FILE_NAME = 'sonora-sync.json';
const DEBOUNCE_MS = 2000;

let debounceTimer = 0;
let syncing = false;
let lastError = '';
let onApplied = null;
const listeners = new Set();

function readJSON(key, fallback) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    return raw && typeof raw === 'object' ? raw : fallback;
  } catch { return fallback; }
}

function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full */ }
}

function readMeta() {
  const m = readJSON(META_KEY, {});
  return {
    updatedAt: Number(m.updatedAt) || 0,
    lastSync: Number(m.lastSync) || 0,
    error: typeof m.error === 'string' ? m.error : '',
  };
}

function writeMeta(patch) {
  const next = { ...readMeta(), ...patch };
  writeJSON(META_KEY, next);
  lastError = next.error || '';
  notify();
  return next;
}

function notify() {
  const status = syncStatus();
  for (const fn of listeners) {
    try { fn(status); } catch { /* a listener failed */ }
  }
}

export function syncStatus() {
  return { syncing, lastSync: readMeta().lastSync, error: lastError || readMeta().error };
}

/** Record that the user changed something on this device. */
export function markLocalChanged() {
  writeMeta({ updatedAt: Date.now() });
}

function cleanList(list, max) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== 'object' || !t.key || !t.source || seen.has(t.key)) continue;
    seen.add(t.key);
    out.push(t);
    if (max && out.length >= max) break;
  }
  return out;
}

function localSettings() {
  let volume = 1;
  try {
    const v = Number(localStorage.getItem(VOLUME_KEY));
    if (isFinite(v) && v >= 0 && v <= 1) volume = v;
  } catch { /* ignore */ }
  let autosave = true;
  try { autosave = localStorage.getItem(AUTO_KEY) !== '0'; } catch { /* ignore */ }
  return { volume, autosave };
}

function cleanPlugins(p) {
  const o = p && typeof p === 'object' ? p : {};
  const map = (m) => {
    const out = {};
    if (m && typeof m === 'object') {
      for (const k of Object.keys(m).sort()) if (typeof m[k] === 'boolean') out[k] = m[k];
    }
    return out;
  };
  const order = Array.isArray(o.order) ? o.order.filter((x) => typeof x === 'string') : [];
  return { installed: map(o.installed), enabled: map(o.enabled), order };
}

function readPlugins() {
  return cleanPlugins(readJSON(PLUGIN_KEY, {}));
}

function mergePlugins(first, second) {
  const a = cleanPlugins(first);
  const b = cleanPlugins(second);
  const installed = { ...b.installed, ...a.installed };
  const enabled = { ...b.enabled, ...a.enabled };
  const order = [];
  for (const id of [...a.order, ...b.order]) if (!order.includes(id)) order.push(id);
  return { installed, enabled, order };
}

/** Everything on this device that should follow the account. */
export function collectLocal() {
  const liked = cleanList(readJSON(LIKED_KEY, []), 500);
  const recent = cleanList(readJSON(RECENT_KEY, []), 20);
  const recommendations = cleanList(readJSON(RECO_KEY, []), 30);
  const meta = readMeta();
  return {
    v: 1,
    updatedAt: meta.updatedAt || (liked.length || recent.length || recommendations.length ? 1 : 0),
    liked,
    recent,
    recommendations,
    settings: localSettings(),
    plugins: readPlugins(),
  };
}

function mergeList(primary, secondary, max) {
  return cleanList([...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])], max);
}

/** Merge two copies. The newer copy wins for settings and list order. Duplicates are removed. */
export function mergeData(local, remote) {
  const r = remote && typeof remote === 'object' ? remote : null;
  const l = local && typeof local === 'object' ? local : { liked: [], recent: [], settings: {}, updatedAt: 0 };
  const remoteNewer = !!r && (Number(r.updatedAt) || 0) > (Number(l.updatedAt) || 0);
  const first = remoteNewer ? r : l;
  const second = remoteNewer ? l : r;
  const settingsSrc = remoteNewer ? (r.settings || {}) : (l.settings || {});
  let volume = Number(settingsSrc.volume);
  if (!isFinite(volume) || volume < 0 || volume > 1) {
    const fallback = Number((remoteNewer ? l.settings : (r && r.settings) || {}).volume);
    volume = isFinite(fallback) && fallback >= 0 && fallback <= 1 ? fallback : 1;
  }
  const autosave = typeof settingsSrc.autosave === 'boolean'
    ? settingsSrc.autosave
    : !(second && second.settings && second.settings.autosave === false);
  return {
    v: 1,
    updatedAt: Date.now(),
    liked: mergeList(first.liked, second && second.liked, 500),
    recent: mergeList(first.recent, second && second.recent, 20),
    recommendations: mergeList(first.recommendations, second && second.recommendations, 30),
    settings: { volume, autosave },
    plugins: mergePlugins(first.plugins, second && second.plugins),
  };
}

function sameData(a, b) {
  const slim = (x) => ({
    liked: cleanList(x && x.liked, 500),
    recent: cleanList(x && x.recent, 20),
    recommendations: cleanList(x && x.recommendations, 30),
    settings: {
      volume: Math.round((Number(x && x.settings && x.settings.volume) || 0) * 100),
      autosave: !(x && x.settings && x.settings.autosave === false),
    },
    plugins: cleanPlugins(x && x.plugins),
  });
  return JSON.stringify(slim(a)) === JSON.stringify(slim(b));
}

function applyLocal(data) {
  writeJSON(LIKED_KEY, cleanList(data.liked, 500));
  writeJSON(RECENT_KEY, cleanList(data.recent, 20));
  writeJSON(RECO_KEY, cleanList(data.recommendations, 30));
  writeJSON(PLUGIN_KEY, cleanPlugins(data.plugins));
  const s = data.settings || {};
  try {
    const volume = Number(s.volume);
    if (isFinite(volume) && volume >= 0 && volume <= 1) localStorage.setItem(VOLUME_KEY, String(volume));
    localStorage.setItem(AUTO_KEY, s.autosave === false ? '0' : '1');
  } catch { /* ignore */ }
}

async function authFetch(url, options = {}) {
  const token = await ensureToken();
  if (!token) {
    throw new Error('Your Google sign-in ended. Sign in again to sync.');
  }
  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: 'Bearer ' + token.access_token },
    });
  } catch {
    throw new Error('Google Drive is not reachable. Check your connection.');
  }
  if (res.status === 401) {
    throw new Error('Your Google sign-in ended. Sign in again to sync.');
  }
  return res;
}

async function driveError(res) {
  let msg = 'Google Drive request failed (' + res.status + ').';
  try {
    const data = await res.json();
    if (data && data.error && data.error.message) msg = String(data.error.message);
  } catch { /* ignore */ }
  if (res.status === 403 && /has not been used|disabled|not enabled/i.test(msg)) {
    msg = 'Enable Google Drive API for your Google project.';
  } else if (res.status === 403 && /quota|limit|storage/i.test(msg)) {
    msg = 'Google Drive is over its limit.';
  }
  return new Error(msg);
}

async function pullRemote() {
  const q = `name='${FILE_NAME}' and trashed=false`;
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    pageSize: '10',
    fields: 'files(id,name,modifiedTime)',
    q,
  });
  const res = await authFetch(DRIVE_FILES + '?' + params.toString());
  if (!res.ok) throw await driveError(res);
  const list = await res.json();
  const file = ((list && list.files) || [])[0];
  if (!file || !file.id) return { id: null, data: null };
  const res2 = await authFetch(DRIVE_FILES + '/' + encodeURIComponent(file.id) + '?alt=media');
  if (!res2.ok) throw await driveError(res2);
  let data = null;
  try { data = await res2.json(); } catch { data = null; }
  return { id: file.id, data: data && typeof data === 'object' ? data : null };
}

async function pushRemote(payload, fileId) {
  let id = fileId;
  if (!id) {
    const res = await authFetch(DRIVE_FILES, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'] }),
    });
    if (!res.ok) throw await driveError(res);
    const created = await res.json();
    id = created && created.id;
    if (!id) throw new Error('Google Drive did not return a file id.');
  }
  const up = await authFetch(DRIVE_UPLOAD + '/' + encodeURIComponent(id) + '?uploadType=media', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!up.ok) throw await driveError(up);
  return id;
}

/**
 * Pull the account copy, merge it with this device, save it locally, and push it back.
 * Returns { ok, changed, error }.
 */
export async function syncNow() {
  if (!isSignedIn()) return { ok: false, skipped: true, changed: false };
  // A natively linked Google/YouTube Music account has no web OAuth token.
  // Its local app profile still syncs; provider cloud sync uses the native bridge.
  if (isEmbeddedSignedIn() && !getToken()) {
    if (syncing) return { ok: false, busy: true, changed: false };
    syncing = true;
    notify();
    try {
      let count = 0;
      try {
        const liked = await ytFetchLikedVideos(50);
        if (liked && liked.length) {
          const cur = readJSON(LIKED_KEY, []);
          const seen = new Set((Array.isArray(cur) ? cur : []).map((t) => t && t.key));
          const merged = Array.isArray(cur) ? cur.slice() : [];
          for (const t of liked) {
            if (!t || !t.key || seen.has(t.key)) continue;
            seen.add(t.key);
            merged.unshift(t);
          }
          writeJSON(LIKED_KEY, merged.slice(0, 500));
          count = liked.length;
          try { localStorage.setItem('sonora:diag:ytmliked', String(count)); } catch { /* ignore */ }
        }
      } catch (err) {
        const msg = (err && err.message) || 'YouTube session expired. Re-link in Library.';
        writeMeta({ error: msg });
        return { ok: false, changed: false, error: msg };
      }
      writeMeta({ lastSync: Date.now(), error: '' });
      return { ok: true, changed: count > 0, count, localOnly: true };
    } finally {
      syncing = false;
      notify();
    }
  }
  if (!getToken()) return { ok: false, skipped: true, changed: false };
  if (syncing) return { ok: false, busy: true, changed: false };
  syncing = true;
  notify();
  let changed = false;
  try {
    const local = collectLocal();
    const remote = await pullRemote();
    const merged = mergeData(local, remote.data);
    changed = !sameData(local, merged);
    applyLocal(merged);
    const payload = { ...merged, updatedAt: Date.now() };
    await pushRemote(payload, remote.id);
    writeMeta({ lastSync: Date.now(), error: '', updatedAt: payload.updatedAt });
    if (changed && typeof onApplied === 'function') {
      try { onApplied(); } catch { /* UI refresh failed */ }
    }
    return { ok: true, changed };
  } catch (err) {
    const msg = (err && err.message) || 'Sync failed.';
    writeMeta({ error: msg });
    return { ok: false, changed, error: msg };
  } finally {
    syncing = false;
    notify();
  }
}

/** Sync a few seconds after a local change. Does nothing when signed out. */
export function scheduleSync() {
  if (!isSignedIn()) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { syncNow(); }, DEBOUNCE_MS);
}

/**
 * Start account sync listeners.
 * onApplied runs after remote data changed this device.
 * onChange receives { syncing, lastSync, error }.
 */
export function initSync({ onApplied: applyFn, onChange } = {}) {
  if (typeof applyFn === 'function') onApplied = applyFn;
  if (typeof onChange === 'function') listeners.add(onChange);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { if (isSignedIn()) syncNow(); });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && isSignedIn() && lastError === '') {
        const last = readMeta().lastSync;
        if (!last || Date.now() - last > 5 * 60 * 1000) syncNow();
      }
    });
  }
  // Pull changes when the app opens with a valid session.
  if (isSignedIn()) {
    setTimeout(() => { if (isSignedIn()) syncNow(); }, 400);
  }
}

/** Cancel a scheduled sync (used when signing out). */
export function cancelScheduledSync() {
  clearTimeout(debounceTimer);
  debounceTimer = 0;
}

/** Clear the last error, for example after a new sign-in. */
export function resetSyncError() {
  writeMeta({ error: '' });
}
