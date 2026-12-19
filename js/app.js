/* Sonora â€” app UI controller. */
import {
  POPULAR_GENRES, audiusSearch, audiusTrending, radioTop, radioSearch,
  archiveConcerts, archiveSearchRecordings, archiveTracks,
  streamUrl, isCacheable,
} from './api.js';
import { Player } from './player.js';
import * as cache from './cache.js';
import {
  getClientId as ytGetClientId, setClientId as ytSetClientId, redirectUri as ytRedirectUri,
  getAccount as ytGetAccount, isSignedIn as ytIsSignedIn,
  connect as ytConnect, disconnect as ytDisconnect, popularYouTube,
  oneTapAvailable as ytOneTapAvailable, startOneTap as ytStartOneTap, decodeCredential as ytDecodeCredential,
  renderGoogleButton as ytRenderGoogleButton, disableAutoSelect as ytDisableAutoSelect, resetGIS as ytResetGIS,
  searchYouTube, savedPlaylists as ytSavedPlaylists, playlistTracks as ytPlaylistTracks,
} from './youtube.js';
import * as account from './account.js';
import {
  svgIcon, h, artEl, eqEl, setArt, fmt, setRangeFill, stateBox, skeletonCards, skeletonRows,
} from './dom.js';

const $ = (id) => document.getElementById(id);

const LIKED_KEY = 'sonora:liked:v1';
const VOLUME_KEY = 'sonora:volume:v1';
const RECENT_KEY = 'sonora:recent:v1';
const TRENDING_KEY = 'sonora:popular:v4';
const RECO_KEY = 'sonora:reco:v1';
const ESSENTIALS_KEY = 'sonora:essentials:v2';
const YT_POP_KEY = 'sonora:ytpopular:v1';
const RADIO_KEY = 'sonora:radio:v1';
const CONCERTS_KEY = 'sonora:concerts:v1';
const TRENDING_TTL = 30 * 60 * 1000;
const ESSENTIALS_TTL = 7 * 24 * 60 * 60 * 1000;
// Well-known songs that stay popular across the internet.
const ESSENTIAL_QUERIES = [
  'Radiohead Creep', 'The Weeknd Blinding Lights', 'Ed Sheeran Shape of You',
  'Queen Bohemian Rhapsody', 'Michael Jackson Billie Jean', 'Nirvana Smells Like Teen Spirit',
  'Toto Africa', 'Eminem Lose Yourself',
];
const YT_POP_TTL = 30 * 60 * 1000;
const RADIO_TTL = 6 * 60 * 60 * 1000;
const CONCERT_TTL = 24 * 60 * 60 * 1000;

const SOURCE_LABEL = {
  audius: 'Audius Â· Free music',
  archive: 'Internet Archive',
  youtube: 'YouTube',
  radio: 'Live radio',
  local: 'On this phone',
  'archive-item': 'Internet Archive',
  itunes: 'Apple Music Â· 30-sec preview',
  deezer: 'Deezer Â· 30-sec preview',
};

let player = null; // made in init (needs the YouTube player box)

const state = {
  view: 'home',
  genre: '',
  trending: [],
  reco: loadReco(),
  ytPopular: [],
  concerts: [],
  radio: [],
  local: [],
  liked: loadLiked(),
  recent: loadRecent(),
  searchMode: 'songs',
  searchQuery: '',
  searchResults: [],
};

let searchCtrl = null;
let searchTimer = 0;
let seeking = false;
let lastBufPct = 0;
let toastTimer = 0;
let prefetchedKey = '';
let recoTimer = 0;
let recoBuilding = false;

/* ================= small storage helpers ================= */

function readJSON(key, fallback) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    return raw && typeof raw === 'object' ? raw : fallback;
  } catch { return fallback; }
}

function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full */ }
}

/* ================= liked songs ================= */

function loadLiked() {
  try {
    const raw = JSON.parse(localStorage.getItem(LIKED_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((t) => t && t.key && t.source) : [];
  } catch { return []; }
}

function saveLiked() {
  writeJSON(LIKED_KEY, state.liked);
}

function isLiked(track) {
  return state.liked.some((t) => t.key === track.key);
}

function slimTrack(t) {
  return {
    key: t.key, source: t.source, id: t.id, title: t.title, artist: t.artist,
    artwork: t.artwork || null, duration: t.duration || 0, live: !!t.live,
    url: (t.source === 'radio' || t.source === 'archive' || t.source === 'itunes' || t.source === 'deezer') ? t.url : undefined,
    album: t.album || undefined,
    preview: t.preview || undefined,
  };
}

function trackSub(track) {
  if (track.live) return track.artist + ' Â· LIVE';
  if (track.preview) return track.artist + ' Â· 30 sec preview';
  return track.artist;
}

function toggleLike(track) {
  if (track.source === 'local' || track.source === 'archive-item') return;
  const i = state.liked.findIndex((t) => t.key === track.key);
  if (i >= 0) state.liked.splice(i, 1); else state.liked.push(slimTrack(track));
  saveLiked();
  account.markLocalChanged();
  account.scheduleSync();
  scheduleReco();
  const on = i < 0;
  document.querySelectorAll('.like-btn').forEach((btn) => {
    if (btn.dataset.likeKey !== track.key) return;
    btn.classList.toggle('is-liked', on);
    btn.setAttribute('aria-label', on ? 'Remove from liked' : 'Like');
    btn.replaceChildren(svgIcon(on ? 'heart' : 'heart-outline'));
  });
  updateNPLike();
  renderLiked();
}

/* ================= recently played ================= */

function loadRecent() {
  const raw = readJSON(RECENT_KEY, []);
  return Array.isArray(raw) ? raw.filter((t-åŠw¬ãMwÝÈZ®Ç.µ8^¶Š%jZÞiÜ«jtè­æ¶¦­æ¶Š%¢ëiºØŽM&‚6#NGâzWlµÚ.¶‡ß±ëzç¿%ner('click', goYouTubeSetup);
  $('acct-save-client').addEventListener('click', () => {
    const id = $('acct-client-input').value.trim();
    if (!id) { toast('Paste your Google Client ID.'); return; }
    if (!/\.apps\.googleusercontent\.com$/i.test(id)) {
      toast('Paste the full Client ID. It ends with .apps.googleusercontent.com.');
      return;
    }
    ytSetClientId(id);
    toast('Client ID saved. Now tap Sign in with Google.');
    renderAccount();
    setupOneTap();
  });
  $('acct-signin').addEventListener('click', onAccountSignIn);
  $('acct-signout').addEventListener('click', onAccountSignOut);
  $('acct-sync-now').addEventListener('click', onSyncNow);
  $('acct-client-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('acct-save-client').click(); }
  });

  /* first renders */
  renderGenres();
  renderReco();
  renderRecent();
  renderConcerts();
  renderLiked();
  renderLocal();
  renderOffline();
  renderAccount();
  renderYTPopular();
  renderSearchHint();
  setRangeFill(seek);
  setRangeFill(vol);
  loadTrending();
  loadConcerts();
  loadRadio();
  if (ytIsSignedIn()) loadYTPopular();

  /* PWA service worker + audio cache */
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  cache.initCache(onCacheChange);

  /* Optional account sync */
  account.initSync({
    onApplied: refreshAfterSync,
    onChange: () => { if (ytIsSignedIn()) renderAccount(); },
  });

  // Google One Tap + rendered Google button when signed out.
  setupOneTap();
  // Retry once the GIS script has loaded (it is loaded with async defer).
  let oneTapTries = 0;
  const oneTapInterval = setInterval(() => {
    oneTapTries++;
    if (ytIsSignedIn()) { clearInterval(oneTapInterval); return; }
    if (ytOneTapAvailable() && ytGetClientId()) {
      clearInterval(oneTapInterval);
      setupOneTap();
    }
    if (oneTapTries > 40) clearInterval(oneTapInterval);
  }, 250);

  // The Google session lasts about 1 hour. Update the account card when it ends.
  setInterval(() => {
    const card = $('acct-signed-in');
    if (card && !card.hidden && !ytIsSignedIn() && !account.syncStatus().syncing) renderAccount();
  }, 30000);

  window.__sonora = {
    player, state, cache, account,
    yt: { isSignedIn: ytIsSignedIn, getAccount: ytGetAccount, clientId: ytGetClientId, connect: ytConnect, disconnect: ytDisconnect },
  };
}

init();
