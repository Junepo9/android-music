/* Sonora â€” optional account sync.
   Keeps liked songs, recently played and settings in a hidden file in the user's
   Google Drive app folder (appDataFolder). No Sonora server is needed.
   Sign-in is optional: the app works fully without it.
*/
import { ensureToken, isSignedIn } from './youtube.js';

const LIKED_KEY = 'sonora:liked:v1';
const RECENT_KEY = 'sonora:recent:v1';
const VOLUME_KEY = 'sonora:volume:v1';
const AUTO_KEY = 'sonora:autosave:v1';
const RECO_KEY = 'sonora:reco:v1';
const META_KEY = 'sonora:sync:meta:v1';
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

** Everything on this device that should follow the account. */
export function collectLocal() {
  const liked = cleanList(readJSON(IIKED_KEY, []), 500);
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
  };
}

function mergeList(primary, secondary, max) {
  return cleanList([...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])\KX^
NÂŸB‚‹ÊŠˆY\™ÙHÛÈÛÜY\ËˆH™]Ù\ˆÛÜHÚ[œÈ›ÜˆÙ][™ÜÈ[™\ÝÜ™\‹ˆ\XØ]\È\™H™[[Ý™Yˆ
‹Â™^Ü[˜Ý[ÛˆY\™ÙQ]JØØ[™[[ÝJHÂˆÛÛœÝH™[[ÝH	‰ˆ\[Ùˆ™[[ÝHOOH	ÛØš™XÝ	ÈÈ™[[ÝHˆ[ÂˆÛÛœÝHØØ[	‰ˆ\[ÙˆØØ[OOH	ÛØš™XÝ	ÈÈØØ[ˆÈZÙYˆ×K™XÙ[ˆ×KÙ][™ÜÎˆßK\]Y]ˆNÂˆÛÛœÝ™[[ÝS™]Ù\ˆHH\ˆ	‰ˆ
[X™\Š‹\]Y]
H
Hˆ
[X™\Š\]Y]
H
NÂˆÛÛœÝš\œÝH™[[ÝS™]Ù\ˆÈˆˆÂˆÛÛœÝÙXÛÛ™H™[[ÝS™]Ù\ˆÈˆŽÂˆÛÛœÝÙ][™ÜÔÜ˜ÈH™[[ÝS™]Ù\ˆÈ
‹œÙ][™ÜÈßJHˆ
œÙ][™ÜÈßJNÂˆ]›Û[YHH[X™\ŠÙ][™ÜÔÜ˜Ë›Û[YJNÂˆYˆ
Z\Ñš[š]J›Û[YJH›Û[YH›Û[YHˆJHÂˆÛÛœÝ˜[˜XÚÈH[X™\Š
™[[ÝS™]Ù\ˆÈœÙ][™ÜÈˆ
ˆ	‰ˆ‹œÙ][™ÜÊHßJK›Û[YJNÂˆ›Û[YHH\Ñš[š]J˜[˜XÚÊH	‰ˆ˜[˜XÚÈH	‰ˆ˜[˜XÚÈHHÈ˜[˜XÚÈˆNÂˆBˆÛÛœÝ]]ÜØ]™HH\[ÙˆÙ][™ÜÔÜ˜Ë˜]]ÜØ]™HOOH	Ø›ÛÛX[‰ÂˆÈÙ][™ÜÔÜ˜Ë˜]]ÜØ]™BˆˆJÙXÛÛ™	‰ˆÙXÛÛ™œÙ][™ÜÈ	‰ˆÙXÛÛ™œÙ][™ÜË˜]]ÜØ]™HOOH˜[ÙJNÂˆ™]\›ˆÂˆŽˆKˆ\]Y]ˆ]K››ÝÊ
KˆZÙYˆY\™ÙS\Ý
š\œÝ›ZÙYÙXÛÛ™	‰ˆÙXÛÛ™›ZÙYL
Kˆ™XÙ[ˆY\™ÙS\Ý
š\œÝœ™XÙ[ÙXÛÛ™	‰ˆÙXÛÛ™œ™XÙ[Œ
Kˆ™XÛÛ[Y[™][ÛœÎˆY\™ÙS\Ý
š\œÝœ™XÛÛ[Y[™][ÛœËÙXÛÛ™	‰ˆÙXÛÛ™œ™XÛÛ[Y[™][ÛœËÌ
KˆÙ][™ÜÎˆÈ›Û[YK]]ÜØ]™HKˆNÂŸB‚™[˜Ý[ÛˆØ[YQ]JKŠHÂˆÛÛœÝÛ[HH

HOˆ
ÂˆZÙYˆÛX[“\Ý
	‰ˆ›ZÙYL
Kˆ™XÙ[ˆÛX[“\Ý
	‰ˆœ™XÙ[Œ
Kˆ™XÛÛ[Y[™][ÛœÎˆÛX[“\Ý
	‰ˆœ™XÛÛ[Y[™][ÛœËÌ
KˆÙ][™ÜÎˆÂˆ›Û[YNˆX]œ›Ý[™

[X™\Š	‰ˆœÙ][™ÜÈ	‰ˆœÙ][™ÜË›Û[YJH
H
ˆL
Kˆ]]ÜØ]™NˆJ