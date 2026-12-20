/* Sonora — app UI controller. */
import {
  POPULAR_GENRES, audiusSearch, audiusTrending, radioTop, radioSearch,
  archiveConcerts, archiveSearchRecordings, archiveTracks,
  streamUrl, isCacheable, deezerTopTracks, deezerSearch,
  pipedSearch, invidiousSearch, itunesSearch,
  canonicalLookup, parseSearchIntent, audioQualityLabel,
} from './api.js?v=23';
import * as lyrics from './lyrics.js?v=23';
import { Player } from './player.js?v=23';
import * as cache from './cache.js?v=23';
import {
  getClientId as ytGetClientId, setClientId as ytSetClientId, redirectUri as ytRedirectUri,
  getAccount as ytGetAccount, isSignedIn as ytIsSignedIn, isEmbeddedSignedIn as ytIsEmbeddedSignedIn,
  connect as ytConnect, disconnect as ytDisconnect, popularYouTube,
  oneTapAvailable as ytOneTapAvailable, startOneTap as ytStartOneTap, decodeCredential as ytDecodeCredential,
  renderGoogleButton as ytRenderGoogleButton, disableAutoSelect as ytDisableAutoSelect, resetGIS as ytResetGIS,
  searchYouTube, searchYouTubeMusic as ytmSearchSongs, savedPlaylists as ytSavedPlaylists, playlistTracks as ytPlaylistTracks,
  setEmbeddedCookies as ytSetEmbeddedCookies,
  validateSession as ytValidateSession,
  fetchLikedVideos as ytFetchLikedVideos,
} from './youtube.js?v=23';
import {
  getClientId as spGetClientId, setClientId as spSetClientId, redirectUri as spRedirectUri,
  getAccount as spGetAccount, isSignedIn as spIsSignedIn,
  connect as spConnect, disconnect as spDisconnect,
  searchTracks as spSearchTracks, savedPlaylists as spSavedPlaylists, playlistTracks as spPlaylistTracks,
  signInWithToken as spSignInWithToken,
} from './spotify.js?v=23';
import * as plugins from './plugins.js?v=23';
import { canOpenExternal, canOpenEmbedded } from './oauth.js?v=23';
import * as account from './account.js?v=23';
import {
  svgIcon, h, artEl, eqEl, setArt, fmt, setRangeFill, stateBox, skeletonCards, skeletonRows,
} from './dom.js?v=23';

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
  audius: 'Audius · Free music',
  archive: 'Internet Archive',
  youtube: 'YouTube',
  piped: 'Piped',
  invidious: 'Invidious',
  ytmusic: 'YouTube Music',
  radio: 'Live radio',
  local: 'On this phone',
  'archive-item': 'Internet Archive',
  itunes: 'Apple Music · 30-sec preview',
  deezer: 'Deezer · 30-sec preview',
  spotify: 'Spotify · catalog',
};

let player = null; // made in init (needs the YouTube player box)

const state = {
  view: 'home',
  genre: '',
  trending: [],
  top100: [],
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
let lyricsOpen = false;
let lyricsData = { plain: '', synced: [] };
let lyricsLoading = false;
let lastBufPct = 0;
let toastTimer = 0;
let prefetchedKey = '';
let recoTimer = 0;
let recoBuilding = false;
let pluginsReloadTimer = 0;
const LFM_KEY_STORE='sonora:lastfm:key:v1';
function getLfmKey(){ try { return localStorage.getItem(LFM_KEY_STORE)||''; } catch { return ''; } }
function setLfmKey(v){ try { if(v) localStorage.setItem(LFM_KEY_STORE,String(v).trim()); else localStorage.removeItem(LFM_KEY_STORE); } catch{} }
async function mbLookup(title, artist) {
  if (!plugins.isEnabled('musicbrainz')) return null;
  const q = `recording:${String(title||'').trim()} AND artist:${String(artist||'').trim()}`;
  try {
    const res = await fetch('https://musicbrainz.org/ws/2/recording/?query=' + encodeURIComponent(q) + '&fmt=json&limit=5', {
      headers: { 'Accept': 'application/json', 'User-Agent': 'AndroidsMusic/1.0.21 ( https://junepo9.github.io/android-music/ )' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const rec = Array.isArray(data && data.recordings) ? data.recordings[0] : null;
    if (!rec) return null;
    const rel = Array.isArray(rec.releases) ? rec.releases[0] : null;
    return { releaseId: rel ? String(rel.id || '') : '', title: String(rec.title || ''), artist: Array.isArray(rec['artist-credit']) ? rec['artist-credit'].map((a)=>a && a.name).filter(Boolean).join(', ') : '' };
  } catch { return null; }
}
function coverArtUrl(releaseId) {
  if (!plugins.isEnabled('coverart') || !releaseId) return null;
  return `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}/front-500`;
}
async function enrichArtwork(track) {
  if (!track || track.artwork || !plugins.isEnabled('musicbrainz')) return track;
  try {
    const mb = await mbLookup(track.title, track.artist);
    if (mb && mb.releaseId && plugins.isEnabled('coverart')) {
      track.artwork = coverArtUrl(mb.releaseId);
    }
  } catch { /* ignore */ }
  return track;
}
let pmReturnView = 'library';
let pmDetailId = null;
const spState = { loaded: false, loading: false, active: null, playlists: [], tracks: [] };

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
  if (track.live) return track.artist + ' · LIVE';
  if (track.preview) return track.artist + ' · 30 sec preview';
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
  return Array.isArray(raw) ? raw.filter((t) => t && t.key && t.source) : [];
}

function pushRecent(track) {
  if (!['audius', 'archive', 'youtube', 'itunes', 'deezer'].includes(track.source)) return;
  const slim = slimTrack(track);
  state.recent = [slim, ...state.recent.filter((t) => t.key !== slim.key)].slice(0, 20);
  writeJSON(RECENT_KEY, state.recent);
  account.markLocalChanged();
  account.scheduleSync();
  scheduleReco();
  renderRecent();
}

/* ================= shared UI pieces ================= */

function trackRow(track, onPlay, opts = {}) {
  const liked = isLiked(track);
  const url = streamUrl(track);
  const row = h('div', {
    class: 'row-item',
    dataset: { trackKey: track.key, trackUrl: url },
  });

  const main = h('button', { class: 'row-main', type: 'button', onclick: onPlay });
  main.append(artEl(track, 'row-art'));
  main.append(h('span', { class: 'row-text' },
    h('span', { class: 'row-title', text: track.title }),
    h('span', { class: 'row-sub', text: trackSub(track) })
  ));
  const ind = h('span', { class: 'row-ind' }, eqEl());
  const pi = h('span', { class: 'row-play-ico' });
  pi.append(svgIcon('play'));
  ind.append(pi);
  main.append(ind);
  row.append(main);

  if (track.source !== 'local' && track.source !== 'archive-item') {
    const likeBtn = h('button', {
      class: 'icon-btn like-btn' + (liked ? ' is-liked' : ''),
      type: 'button',
      dataset: { likeKey: track.key },
      'aria-label': liked ? 'Remove from liked' : 'Like',
      onclick: (e) => { e.stopPropagation(); toggleLike(track); },
    }, svgIcon(liked ? 'heart' : 'heart-outline'));
    row.append(likeBtn);
  }
  if (opts.removeUrl) {
    row.append(h('button', {
      class: 'icon-btn',
      type: 'button',
      'aria-label': 'Remove from offline',
      onclick: (e) => {
        e.stopPropagation();
        cache.remove(opts.removeUrl);
        toast('Removed from offline.');
      },
    }, svgIcon('x')));
  }
  return row;
}

function cardEl(track, onPlay) {
  const card = h('button', {
    class: 'card', type: 'button',
    dataset: { trackKey: track.key, trackUrl: streamUrl(track) },
    onclick: onPlay,
  });
  card.append(artEl(track, 'card-art'));
  card.append(h('span', { class: 'card-title', text: track.title }));
  card.append(h('span', { class: 'card-sub', text: track.artist + (track.preview ? ' · 30 sec' : '') }));
  return card;
}

function markPlaying() {
  const key = player && player.current ? player.current.key : null;
  document.querySelectorAll('.is-current').forEach((el) => {
    if (el.dataset.trackKey && el.dataset.trackKey !== key) el.classList.remove('is-current');
  });
  if (!key) return;
  let sel;
  try {
    const esc = window.CSS && CSS.escape ? CSS.escape(key) : String(key).replace(/["\\]/g, '\\$&');
    sel = '[data-track-key="' + esc + '"]';
    document.querySelectorAll(sel).forEach((el) => el.classList.add('is-current'));
  } catch { /* keep old state */ }
}

function markSaved() {
  document.querySelectorAll('[data-track-url]').forEach((el) => {
    el.classList.toggle('is-saved', !!el.dataset.trackUrl && cache.isCached(el.dataset.trackUrl));
  });
}

function setPlayBtn(btn, playing, loading) {
  if (!btn) return;
  btn.classList.toggle('is-loading', !!loading);
  btn.classList.toggle('is-playing', !!playing);
  btn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const use = btn.querySelector('use');
  if (use) use.setAttribute('href', playing ? '#i-pause' : '#i-play');
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-show'), 2600);
}

/* ================= home ================= */

function renderGenres() {
  const wrap = $('genre-chips');
  wrap.replaceChildren();
  POPULAR_GENRES.forEach(({ name, genre }) => {
    const value = genre || '';
    wrap.append(h('button', {
      class: 'chip' + (state.genre === value ? ' is-active' : ''),
      type: 'button',
      role: 'tab',
      'aria-selected': state.genre === value ? 'true' : 'false',
      text: name,
      onclick: () => {
        if (state.genre === value) return;
        state.genre = value;
        renderGenres();
        loadTrending();
      },
    }));
  });
}

function renderTrending() {
  const row = $('trending-row');
  row.replaceChildren();
  if (!plugins.isEnabled('audius')) {
    row.append(stateBox('plugin', 'Audius is off', 'Turn on the Audius plugin to load popular songs.', 'Open Plugin Manager', openPlugins));
    return;
  }
  if (!state.trending.length) {
    row.append(stateBox('note', 'No popular songs here yet', 'Try another genre.', 'Reload', () => loadTrending(true)));
    return;
  }
  state.trending.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.trending, i))));
  markPlaying();
  markSaved();
}

async function loadTrending(force = false) {
  if (!plugins.isEnabled('audius')) {
    state.trending = [];
    renderTrending();
    return;
  }
  const genre = state.genre;
  const store = readJSON(TRENDING_KEY, { genres: {} });
  if (!store.genres || typeof store.genres !== 'object') store.genres = {};
  const entry = store.genres[genre];
  const hasCache = !!(entry && Array.isArray(entry.list) && entry.list.length);
  const fresh = hasCache && Date.now() - (Number(entry.t) || 0) < TRENDING_TTL;

  if (hasCache && !force) {
    if (state.genre === genre) { state.trending = entry.list; renderTrending(); }
    if (fresh) return;
    // Stale: keep showing the saved songs while new ones load.
  } else if (state.genre === genre && !hasCache) {
    skeletonCards($('trending-row'));
  }

  try {
    const list = await audiusTrending({ genre, limit: 24 });
    if (!list.length) throw new Error('No songs found.');
    store.genres[genre] = { t: Date.now(), list };
    writeJSON(TRENDING_KEY, store);
    if (state.genre !== genre) return;
    state.trending = list;
    renderTrending();
    if (!state.reco.length) buildReco();
  } catch (err) {
    if (state.genre !== genre) return;
    if (hasCache) {
      state.trending = entry.list;
      renderTrending();
      toast('You are offline. Showing saved songs.');
    } else {
      $('trending-row').replaceChildren(stateBox('note', 'Could not load popular songs',
        (err && err.message) || 'Check your connection and try again.', 'Retry', () => loadTrending(true)));
    }
  }
}

/* ================= Top 100 songs (Deezer chart) ================= */

function renderTop100() {
  const row = $('top100-row');
  if (!row) return;
  row.replaceChildren();
  if (!plugins.isEnabled('deezer')) {
    row.append(stateBox('plugin', 'Deezer is off', 'Install the Deezer plugin to load the Top 100 chart.', 'Open Plugin Manager', openPlugins));
    return;
  }
  if (!state.top100.length) {
    row.append(stateBox('note', 'No songs yet', 'Try again later.', 'Reload', () => loadTop100(true)));
    return;
  }
  state.top100.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.top100, i))));
  markPlaying();
  markSaved();
}

async function loadTop100(force = false) {
  if (!plugins.isEnabled('deezer')) {
    state.top100 = [];
    renderTop100();
    return;
  }
  const store = readJSON('sonora:top100:v1', null);
  const hasCache = !!(store && Array.isArray(store.list) && store.list.length);
  const fresh = hasCache && Date.now() - (Number(store.t) || 0) < TRENDING_TTL;
  if (hasCache && !force) {
    state.top100 = store.list;
    renderTop100();
    if (fresh) return;
  } else {
    skeletonCards($('top100-row'));
  }
  try {
    const list = await deezerTopTracks({ limit: 100 });
    if (!list.length) throw new Error('No songs found.');
    writeJSON('sonora:top100:v1', { t: Date.now(), list });
    state.top100 = list;
    renderTop100();
  } catch (err) {
    if (hasCache) {
      state.top100 = store.list;
      renderTop100();
      toast('You are offline. Showing saved songs.');
    } else {
      $('top100-row').replaceChildren(stateBox('note', 'Could not load top songs',
        (err && err.message) || 'Check your connection and try again.', 'Retry', () => loadTop100(true)));
    }
  }
}

/* ================= For you (personal recommendations, synced) ================= */

function loadReco() {
  const raw = readJSON(RECO_KEY, []);
  return Array.isArray(raw) ? raw.filter((t) => t && t.key && t.source) : [];
}

function renderReco() {
  const block = $('reco-block');
  const row = $('reco-row');
  if (!block || !row) return;
  const note = $('reco-note');
  if (note) note.textContent = ytIsSignedIn() ? 'Synced to your account' : 'Made for you';
  if (!plugins.isEnabled('recommender') || !state.reco.length) {
    block.hidden = true;
    row.replaceChildren();
    return;
  }
  block.hidden = false;
  row.replaceChildren();
  state.reco.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.reco, i))));
  markPlaying();
  markSaved();
}

function scheduleReco() {
  clearTimeout(recoTimer);
  recoTimer = setTimeout(() => { buildReco(); }, 2500);
}

async function loadEssentials() {
  const store = readJSON(ESSENTIALS_KEY, null);
  if (store && Array.isArray(store.list) && store.list.length && Date.now() - (Number(store.t) || 0) < ESSENTIALS_TTL) {
    return store.list;
  }
  const results = await Promise.all(ESSENTIAL_QUERIES.map((q) => audiusSearch(q, 1).catch(() => [])));
  const list = results.map((r) => r && r[0]).filter(Boolean);
  if (list.length) writeJSON(ESSENTIALS_KEY, { t: Date.now(), list });
  return list.length ? list : ((store && store.list) || []);
}

/** Build a fresh "For you" list from your songs, current charts and internet favourites. */
async function buildReco() {
  if (!plugins.isEnabled('recommender') || !plugins.isEnabled('audius')) return;
  if (recoBuilding) { scheduleReco(); return; }
  recoBuilding = true;
  try {
    const seen = new Set();
    const liked = new Set(state.liked.map((t) => t.key));
    const out = [];
    const baseSig = (t) => {
      const title = String(t.title || '').toLowerCase()
        .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(/\s*-\s*(remaster(ed)?|live|acoustic|version|edit|mix|mono|stereo|radio edit).*$/, '')
        .replace(/[^a-z0-9]+/g, ' ').trim();
      const artist = String(t.artist || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      return title + '|' + artist;
    };
    state.liked.forEach((t) => seen.add(baseSig(t)));
    const add = (t) => {
      if (!t || out.length >= 16 || seen.has(t.key) || liked.has(t.key)) return false;
      const sig = baseSig(t);
      if (seen.has(sig)) return false;
      seen.add(t.key);
      seen.add(sig);
      out.push(slimTrack(t));
      return true;
    };
    // Your taste: songs from artists you liked or played.
    const seeds = [];
    const seedSeen = new Set();
    [...state.liked, ...state.recent].forEach((t) => {
      if (seeds.length >= 3 || !t || !t.artist || t.live) return;
      if (t.source === 'radio' || t.source === 'local') return;
      const key = String(t.artist).toLowerCase();
      if (seedSeen.has(key)) return;
      seedSeen.add(key);
      seeds.push(t);
    });
    const taste = await Promise.all(seeds.map((t) => audiusSearch(`${t.artist} ${t.title}`, 4).catch(() => [])));
    let tasteAdded = 0;
    taste.forEach((list) => list.forEach((t) => { if (tasteAdded < 3 && add(t)) tasteAdded++; }));
    // Internet favourites: popular songs people look for.
    const essentials = await loadEssentials();
    essentials.forEach(add);
    // Fill with the current chart.
    (state.trending || []).forEach(add);
    if (!out.length) return;
    const prev = JSON.stringify(state.reco.map((t) => t.key));
    const next = out.slice(0, 16);
    if (prev === JSON.stringify(next.map((t) => t.key))) return;
    state.reco = next;
    writeJSON(RECO_KEY, next);
    renderReco();
    account.markLocalChanged();
    account.scheduleSync();
  } catch { /* keep the old list */ } finally {
    recoBuilding = false;
  }
}

/* ================= YouTube Music popular ================= */

function ytPluginOn() {
  return ytIsSignedIn() && plugins.isEnabled('ytmusic');
}

function renderYTPopular() {
  const block = $('yt-popular-block');
  const row = $('yt-popular-row');
  if (!block || !row) return;
  if (!ytPluginOn() || !state.ytPopular.length) {
    block.hidden = true;
    row.replaceChildren();
    return;
  }
  block.hidden = false;
  row.replaceChildren();
  state.ytPopular.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.ytPopular, i))));
  markPlaying();
  markSaved();
}

async function loadYTPopular(force = false) {
  if (!ytPluginOn()) {
    state.ytPopular = [];
    renderYTPopular();
    return;
  }
  const store = readJSON(YT_POP_KEY, null);
  const hasCache = !!(store && Array.isArray(store.list) && store.list.length);
  const fresh = hasCache && Date.now() - (Number(store.t) || 0) < YT_POP_TTL;
  if (hasCache && !force) {
    state.ytPopular = store.list;
    renderYTPopular();
    if (fresh) return;
  }
  try {
    const list = await popularYouTube({ limit: 20 });
    if (!list.length) return;
    writeJSON(YT_POP_KEY, { t: Date.now(), list });
    if (!ytIsSignedIn()) return;
    state.ytPopular = list;
    renderYTPopular();
  } catch {
    if (hasCache && ytIsSignedIn()) {
      state.ytPopular = store.list;
      renderYTPopular();
    }
  }
}

function renderRecent() {
  const block = $('recent-block');
  const row = $('recent-row');
  if (!state.recent.length) {
    block.hidden = true;
    row.replaceChildren();
    return;
  }
  block.hidden = false;
  row.replaceChildren();
  state.recent.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.recent, i))));
  markPlaying();
  markSaved();
}

function renderConcerts() {
  const row = $('concerts-row');
  row.replaceChildren();
  if (!plugins.isEnabled('archive')) {
    row.append(stateBox('plugin', 'Internet Archive is off', 'Turn on the Internet Archive plugin to see live shows.', 'Open Plugin Manager', openPlugins));
    return;
  }
  if (!state.concerts.length) {
    row.append(stateBox('live', 'No live shows found', 'Try again later.', 'Reload', () => loadConcerts(true)));
    return;
  }
  state.concerts.forEach((item) => row.append(cardEl(item, () => playRecording(item))));
  markSaved();
}

async function loadConcerts(force = false) {
  if (!plugins.isEnabled('archive')) {
    state.concerts = [];
    renderConcerts();
    return;
  }
  const store = readJSON(CONCERTS_KEY, null);
  const hasCache = !!(store && Array.isArray(store.list) && store.list.length);
  const fresh = hasCache && Date.now() - (Number(store.t) || 0) < CONCERT_TTL;

  if (hasCache && !force) {
    state.concerts = store.list;
    renderConcerts();
    if (fresh) return;
  } else {
    skeletonCards($('concerts-row'));
  }

  try {
    const list = await archiveConcerts({ limit: 10 });
    if (!list.length) throw new Error('No live shows found.');
    writeJSON(CONCERTS_KEY, { t: Date.now(), list });
    state.concerts = list;
    renderConcerts();
  } catch {
    if (hasCache) {
      state.concerts = store.list;
      renderConcerts();
    } else {
      $('concerts-row').replaceChildren(stateBox('live', 'Could not load live shows',
        'The Internet Archive is not reachable right now.', 'Retry', () => loadConcerts(true)));
    }
  }
}

async function playRecording(item) {
  if (!plugins.isEnabled('archive')) { toast('Turn on the Internet Archive plugin first.'); return; }
  toast('Loading the show…');
  try {
    const tracks = await archiveTracks(item.id);
    if (!tracks.length) { toast('No playable songs in this show.'); return; }
    player.playList(tracks, 0);
  } catch {
    toast('Could not open this show. Try again.');
  }
}

function renderRadio() {
  const list = $('radio-list');
  list.replaceChildren();
  if (!plugins.isEnabled('radio')) {
    list.append(stateBox('plugin', 'Radio Browser is off', 'Turn on the Radio Browser plugin to see stations.', 'Open Plugin Manager', openPlugins));
    return;
  }
  if (!state.radio.length) {
    list.append(stateBox('radio', 'No stations found', 'Try again later.', 'Reload', () => loadRadio(true)));
    return;
  }
  state.radio.forEach((t, i) => list.append(trackRow(t, () => player.playList(state.radio, i))));
  markPlaying();
  markSaved();
}

async function loadRadio(force = false) {
  if (!plugins.isEnabled('radio')) {
    state.radio = [];
    renderRadio();
    return;
  }
  const store = readJSON(RADIO_KEY, null);
  const hasCache = !!(store && Array.isArray(store.list) && store.list.length);
  const fresh = hasCache && Date.now() - (Number(store.t) || 0) < RADIO_TTL;

  if (hasCache && !force) {
    state.radio = store.list;
    renderRadio();
    if (fresh) return;
  } else {
    skeletonRows($('radio-list'), 5);
  }

  try {
    const list = await radioTop(10);
    if (!list.length) throw new Error('No stations.');
    writeJSON(RADIO_KEY, { t: Date.now(), list });
    state.radio = list;
    renderRadio();
  } catch {
    if (hasCache) {
      state.radio = store.list;
      renderRadio();
    } else {
      $('radio-list').replaceChildren(stateBox('radio', 'Radio is not reachable',
        'Check your connection and try again.', 'Retry', () => loadRadio(true)));
    }
  }
}

/* ================= search ================= */

function renderSearchHint() {
  const ytOff = !plugins.isEnabled('ytmusic');
  const hints = {
    songs: ['search', 'Find something to play', 'Search songs from your enabled song plugins.'],
    archive: ['live', 'Find live shows', 'Search live concerts on the Internet Archive.'],
    youtube: ['search', 'Search YouTube Music', ytOff ? 'Turn on the YouTube Music plugin in Plugin Manager.' : (ytIsSignedIn() ? 'Type a song or artist.' : 'Sign in with Google in Library first.')],
    radio: ['radio', 'Find a station', 'Search radio stations from around the world.'],
  };
  const [icon, title, sub] = hints[state.searchMode] || hints.songs;
  let action = null;
  let onAction = null;
  if (state.searchMode === 'youtube' && ytOff) { action = 'Open Plugin Manager'; onAction = openPlugins; }
  else if (state.searchMode === 'youtube' && !ytIsSignedIn()) { action = 'Open Library'; onAction = goYouTubeSetup; }
  else if (state.searchMode === 'archive' && !plugins.isEnabled('archive')) { action = 'Open Plugin Manager'; onAction = openPlugins; }
  else if (state.searchMode === 'radio' && !plugins.isEnabled('radio')) { action = 'Open Plugin Manager'; onAction = openPlugins; }
  $('search-results').replaceChildren(stateBox(icon, title, sub, action, onAction));
}

/** Search all enabled song plugins, rank the canonical original first and filter covers. */
const VARIANT_RULES = [
  [/\bcover\b/i, 'cover'], [/\bkaraoke\b/i, 'karaoke'], [/\btribute\b/i, 'tribute'],
  [/\bremix\b/i, 'remix'], [/\bsped\s*up\b/i, 'sped up'], [/\bslowed\b/i, 'slowed'],
  [/\breverb\b/i, 'reverb'], [/\bnightcore\b/i, 'nightcore'], [/\binstrumental\b/i, 'instrumental'],
  [/creepy-ghost-whisper/i, 'creepy-ghost-whisper'], [/\blyrics?\s+video\b/i, 'lyric video'],
  [/\bmashup\b/i, 'mashup'], [/\b(bcc|bbc)\s+live\b/i, 'bbc live'], [/\blive\s+(session|performance|recording)\b/i, 'live session'],
  [/\bacoustic\b/i, 'acoustic'], [/\bdemo\b/i, 'demo'],
];
function normLoose(s) {
  return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function variantHit(t, rawQuery) {
  const raw = String(rawQuery || '').toLowerCase();
  const text = String((t && t.title) || '') + ' ' + String((t && t.artist) || '');
  for (const [re, key] of VARIANT_RULES) {
    if (re.test(text) && !raw.includes(key)) return true;
  }
  // Random numeric suffix spam, e.g. "Creep 28374" or "Song_9921".
  if (/[\s_\-]\d{3,}$/.test(String((t && t.title) || ''))) return true;
  return false;
}
function rankOriginals(list, rawQuery, canonical) {
  const intent = parseSearchIntent(rawQuery);
  const ct = normLoose(canonical && canonical.title ? canonical.title : intent.title);
  const ca = normLoose(canonical && canonical.artist ? canonical.artist : intent.artist);
  const rawNorm = normLoose(intent.raw);
  const score = (t) => {
    let sc = 0;
    const title = String((t && t.title) || '');
    const artist = String((t && t.artist) || '');
    const nt = normLoose(title);
    const na = normLoose(artist.replace(/\s*-\s*topic\b/i, '').replace(/\bvevo\b/i, ''));
    if (variantHit(t, rawQuery)) sc -= 90;
    if (ct) {
      if (nt === ct) sc += 90;
      else if (nt.includes(ct) || ct.includes(nt)) sc += 38;
      else sc -= 24;
    }
    if (ca) {
      if (na === ca) sc += 70;
      else if (na.includes(ca) || ca.includes(na)) sc += 32;
      else sc -= 22;
    } else if (ct && rawNorm.includes(ct)) {
      sc += 8;
    }
    if (/\s-\s*topic\s*$/i.test(artist) || /vevo/i.test(artist)) sc += 24;
    if (/official|provided to youtube|topic/i.test(title + ' ' + artist)) sc += 12;
    if (/lyric/i.test(title) && !/lyric/i.test(rawQuery)) sc -= 25;
    if (canonical && Number(canonical.duration) > 0 && Number(t.duration) > 0) {
      const diff = Math.abs(Number(t.duration) - Number(canonical.duration));
      if (diff <= 8) sc += 18;
      else if (diff <= 18) sc += 8;
    }
    if (t && t.preview) sc -= 4;
    return sc;
  };
  return (list || []).slice().sort((a, b) => score(b) - score(a));
}
function isOriginalEnough(t, rawQuery, canonical) {
  if (!t) return false;
  if (variantHit(t, rawQuery)) return false;
  if (!canonical) return true;
  const ct = normLoose(canonical.title);
  const ca = normLoose(canonical.artist);
  const nt = normLoose(t.title);
  const na = normLoose(String(t.artist || '').replace(/\s*-\s*topic\b/i, '').replace(/\bvevo\b/i, ''));
  const titleOk = !ct || nt === ct || nt.includes(ct) || ct.includes(nt);
  const artistOk = !ca || na === ca || na.includes(ca) || ca.includes(na) || /topic|vevo|official/i.test(String(t.artist || ''));
  return titleOk && artistOk;
}
async function searchSongs(q, signal) {
  let canonical = null;
  let intent = parseSearchIntent(q);
  try {
    const lookup = await canonicalLookup(q, { signal });
    canonical = lookup.canonical;
    if (lookup.intent) intent = lookup.intent;
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
  }
  const primary = canonical
    ? `${canonical.title} ${canonical.artist}`.trim()
    : [intent.title, intent.artist].filter(Boolean).join(' ').trim() || normalizeSearchQuery(q);
  const out = [];
  const seen = new Set();
  let lastErr = null;
  let providers = 0;
  const add = (list) => {
    for (const t of list || []) {
      if (!t || !t.key || seen.has(t.key)) continue;
      if (out.length >= 60) return;
      seen.add(t.key);
      out.push(t);
    }
  };
  for (const id of plugins.enabledIds()) {
    if (out.length >= 60) break;
    try {
      if (id === 'ytmusic' && ytIsSignedIn()) { providers++; add(await ytmSearchSongs(primary, 30)); }
      else if (id === 'audius') { providers++; add(await audiusSearch(primary, 20, signal)); }
      else if (id === 'deezer') { providers++; add(await deezerSearch(primary, 10, signal)); }
      else if (id === 'spotify' && spIsSignedIn()) { providers++; add(await spSearchTracks(primary, 10)); }
      else if (id === 'piped') { providers++; add(await pipedSearch(primary, 15, signal)); }
      else if (id === 'invidious') { providers++; add(await invidiousSearch(primary, 15, signal)); }
      else if (id === 'itunes') { providers++; add(await itunesSearch(primary, 10, signal)); }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      lastErr = err;
    }
  }
  if (!providers) throw new Error('Turn on a song plugin in Plugin Manager.');
  // If no full original came back, search again with explicit original/Topic terms.
  const hasOriginal = () => out.some((t) => isOriginalEnough(t, q, canonical) && !t.preview);
  if (canonical && !hasOriginal()) {
    const origQ = `${canonical.artist} ${canonical.title}`.trim();
    const tasks = [];
    if (ytIsSignedIn() && plugins.isEnabled('ytmusic')) {
      tasks.push(ytmSearchSongs(origQ + ' Topic', 12).catch(() => []));
      tasks.push(ytmSearchSongs(origQ + ' official audio', 12).catch(() => []));
    }
    if (plugins.isEnabled('piped')) tasks.push(pipedSearch(origQ + ' official audio', 12, signal).catch(() => []));
    if (plugins.isEnabled('invidious')) tasks.push(invidiousSearch(origQ + ' official audio', 12, signal).catch(() => []));
    for (const list of await Promise.all(tasks)) add(list);
  }
  if (out.length === 0) {
    try { add(await audiusSearch(primary + ' official audio', 10, signal)); } catch { /* ignore */ }
  }
  if (!out.length && lastErr) throw lastErr;
  const ranked = rankOriginals(out, q, canonical);
  // Exclude covers/spam unless the query asks for them or nothing else exists.
  const originals = ranked.filter((t) => !variantHit(t, q));
  const final = originals.length ? originals : ranked;
  // If no playable original exists, include the canonical catalog entry (preview) at the top.
  if (canonical && !final.some((t) => isOriginalEnough(t, q, canonical))) {
    const src = /deezer/i.test(canonical.source) ? 'deezer' : 'itunes';
    final.unshift({
      key: src + ':canonical:' + normLoose(canonical.artist + '-' + canonical.title).replace(/\s+/g, '-'),
      source: src, id: 'canonical', title: canonical.title, artist: canonical.artist,
      album: canonical.album || '', artwork: canonical.artwork || null,
      duration: canonical.duration || 30, preview: true, live: false,
      url: canonical.previewUrl || '',
    });
  }
  return final.slice(0, 30);
}
function normalizeSearchQuery(q) {
  const it = parseSearchIntent(q);
  return [it.title, it.artist].filter(Boolean).join(' ').trim() || String(q || '').trim();
}

function renderSearchResults() {
  const out = $('search-results');
  out.replaceChildren();
  if (!state.searchResults.length) {
    const sub = state.searchMode === 'archive'
      ? 'Try a band name or a year.'
      : state.searchMode === 'radio'
        ? 'Try another station name.'
        : state.searchMode === 'youtube'
          ? 'Try another song or artist.'
          : 'Try a different word, or switch the search type above.';
    out.append(stateBox('search', 'No results', sub));
    return;
  }
  state.searchResults.forEach((t, i) => {
    const onPlay = state.searchMode === 'archive'
      ? () => playRecording(t)
      : t.source === 'spotify'
        ? () => playSpotifyTrack(t)
        : () => player.playList(state.searchResults, i);
    out.append(trackRow(t, onPlay));
  });
  markPlaying();
  markSaved();
}

async function runSearch() {
  const q = state.searchQuery;
  if (searchCtrl) searchCtrl.abort();
  if (!q) {
    state.searchResults = [];
    renderSearchHint();
    return;
  }
  const mode = state.searchMode;
  const blocked = (mode === 'youtube' && (!ytIsSignedIn() || !plugins.isEnabled('ytmusic')))
    || (mode === 'archive' && !plugins.isEnabled('archive'))
    || (mode === 'radio' && !plugins.isEnabled('radio'));
  if (blocked) {
    state.searchResults = [];
    renderSearchHint();
    return;
  }
  searchCtrl = new AbortController();
  const ctrl = searchCtrl;
  skeletonRows($('search-results'), 6);
  try {
    let list;
    if (mode === 'songs') list = await searchSongs(q, ctrl.signal);
    else if (mode === 'archive') list = await archiveSearchRecordings(q, 20, ctrl.signal);
    else if (mode === 'youtube') list = await searchYouTube(q, 25);
    else list = await radioSearch(q, 30, ctrl.signal);
    if (ctrl !== searchCtrl || mode !== state.searchMode) return;
    state.searchResults = list;
    renderSearchResults();
  } catch (err) {
    if ((err && err.name === 'AbortError') || ctrl !== searchCtrl) return;
    const msg = (err && err.message) || 'Check your connection and try again.';
    const isYT = mode === 'youtube';
    if (isYT && /expired|Re-link/i.test(msg)) renderAccount();
    $('search-results').replaceChildren(stateBox(isYT ? 'account' : 'search', 'Search failed', msg,
      isYT ? 'Open Library' : 'Retry', isYT ? goYouTubeSetup : runSearch));
  }
}

function onSearchInput() {
  const input = $('search-input');
  state.searchQuery = input.value.trim();
  $('search-clear').hidden = !input.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 350);
}

/* ================= library ================= */

const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg|opus|oga|wma)$/i;

function cleanName(name) {
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim() || 'Untitled';
}

function addFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('audio/') || AUDIO_EXT.test(f.name));
  if (!files.length) { toast('No audio files found.'); return; }
  let added = 0;
  for (const f of files) {
    const key = `local:${f.name}:${f.size}:${f.lastModified}`;
    if (state.local.some((t) => t.key === key)) continue;
    state.local.push({
      key, source: 'local', id: f.name, title: cleanName(f.name), artist: 'On this phone',
      artwork: null, duration: 0, live: false, url: URL.createObjectURL(f),
    });
    added++;
  }
  renderLocal();
  toast(added ? `${added} song${added === 1 ? '' : 's'} added` : 'Those songs are already in the list.');
}

function renderLocal() {
  const list = $('local-list');
  list.replaceChildren();
  $('local-count').textContent = state.local.length ? String(state.local.length) : '';
  $('local-clear').hidden = !state.local.length;
  if (!state.local.length) {
    list.append(stateBox('folder', 'No local songs yet', 'Tap "Add songs" or "Add folder". Your files stay on this phone.'));
    return;
  }
  state.local.forEach((t, i) => list.append(trackRow(t, () => player.playList(state.local, i))));
  markPlaying();
}

function clearLocal() {
  const cur = player.current;
  if (cur && cur.source === 'local') { player.pause(); player.queue = []; player.index = -1; }
  state.local.forEach((t) => URL.revokeObjectURL(t.url));
  state.local = [];
  renderLocal();
}

function renderLiked() {
  const list = $('liked-list');
  list.replaceChildren();
  const countEl = $('liked-count');
  if (countEl) {
    const ytLiked = localStorage.getItem('sonora:diag:ytmliked');
    countEl.textContent = String(ytLiked != null && ytLiked !== '' ? ytLiked : state.liked.length);
  }
  if (!state.liked.length) {
    list.append(stateBox('heart', 'No liked songs yet', 'Tap the heart on a song to save it here.'));
    return;
  }
  state.liked.forEach((t, i) => list.append(trackRow(t, () => player.playList(state.liked, i))));
  markPlaying();
  markSaved();
}

function renderOffline() {
  const supported = cache.offlineSupported();
  const block = $('offline-block');
  if (block) block.hidden = !supported;
  const settingsClear = $('clear-offline-btn');
  if (settingsClear) settingsClear.hidden = !supported;
  if (!supported) return;

  const list = $('offline-list');
  const items = cache.offlineList();
  const pendingItems = cache.pendingList();
  const bytes = cache.offlineBytes();
  const count = items.length;
  const info = cache.storageInfo();
  const free = info && info.free ? ` · ${cache.fmtBytes(info.free)} free` : '';
  $('offline-size').textContent = count
    ? `${count} song${count === 1 ? '' : 's'} · ${cache.fmtBytes(bytes)}${free}`
    : (info && info.dir ? `${cache.fmtBytes(info.free)} free` : '');
  $('offline-clear').hidden = !count && !pendingItems.length;
  list.replaceChildren();

  for (const p of pendingItems) {
    const pct = p.pct >= 0 ? `${p.pct}%`
      : (p.total > 0 ? `${Math.round((p.loaded / p.total) * 100)}%` : 'Saving…');
    const row = h('div', { class: 'row-item is-saving' },
      h('div', { class: 'row-main' },
        artEl(p.track, 'row-art'),
        h('div', { class: 'row-text' },
          h('span', { class: 'row-title', text: p.track.title || 'Song' }),
          h('span', { class: 'row-sub', text: `${p.track.artist || ''} · ${pct}` })
        )
      )
    );
    list.append(row);
  }

  if (!count && !pendingItems.length) {
    list.append(stateBox('download', 'No offline songs yet',
      'Songs save to your phone storage as you play them. You can also tap the download button in the player.'));
    markPlaying();
    markSaved();
    return;
  }
  const tracks = items.map((e) => e.track);
  items.forEach((e, i) => list.append(trackRow(e.track, () => player.playList(tracks, i), { removeUrl: e.url })));
  markPlaying();
  markSaved();
}

function onCacheChange() {
  updateSaveBtn();
  renderOffline();
  markSaved();
}

/* ================= YouTube Music ================= */

const ytState = { loaded: false, loading: false, active: null, playlists: [], tracks: [] };

function goYouTubeSetup() {
  setView('library');
  const block = $('account-block');
  if (block && block.scrollIntoView) {
    try { block.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch { /* ignore */ }
  }
}

function syncStatusText() {
  const st = account.syncStatus();
  if (st.syncing) return 'Syncing…';
  if (st.error) return 'Sync problem: ' + st.error;
  if (st.lastSync) {
    let when = '';
    try { when = new Date(st.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { when = ''; }
    return (when ? 'Last synced ' + when + '. ' : 'Synced. ') + 'Your liked songs, recently played, recommendations and settings are on all your devices.';
  }
  return 'Syncs liked songs, recently played, recommendations and settings on all your devices.';
}

function renderAccount() {
  const gIn = ytIsSignedIn();
  const gAcct = ytGetAccount() || {};
  const gClient = ytGetClientId();
  const sIn = spIsSignedIn();
  const sAcct = spGetAccount() || {};
  const sClient = spGetClientId();
  const status = $('acct-status');
  if (!status) return;
  status.textContent = (gIn || sIn) ? 'Linked' : 'Optional';
  status.classList.toggle('is-on', gIn || sIn);

  /* Google card */
  $('g-status').textContent = gIn ? 'LINKED' : 'NOT LINKED';
  $('g-status').classList.toggle('is-on', gIn);
  $('g-signed-out').hidden = gIn;
  $('g-signed-in').hidden = !gIn;
  if (gIn) {
    const name = gAcct.name || gAcct.email || 'Google account';
    $('g-avatar').textContent = String(name || 'G').trim().charAt(0).toUpperCase() || 'G';
    $('g-name').textContent = name;
    $('g-email').textContent = gAcct.email || '';
    const st = account.syncStatus();
    $('g-sync-status').textContent = syncStatusText();
    $('g-sync-now').disabled = !!st.syncing;
    $('g-sync-now-label').textContent = st.syncing ? 'Syncing…' : 'Sync now';
  }

  /* Spotify card */
  $('s-status').textContent = sIn ? 'LINKED' : 'NOT LINKED';
  $('s-status').classList.toggle('is-on', sIn);
  $('s-signed-out').hidden = sIn;
  $('s-signed-in').hidden = !sIn;
  if (sIn) {
    const name = sAcct.name || sAcct.email || 'Spotify account';
    $('s-avatar').textContent = String(name || 'S').trim().charAt(0).toUpperCase() || 'S';
    $('s-name').textContent = name;
    $('s-email').textContent = sAcct.email || '';
  }

  const label = $('home-signin-label');
  if (label) label.textContent = (gIn || sIn) ? 'Accounts' : 'Sign in';
  // Google's embedded button works only in a browser. The APK opens the system browser.
  const btnBox = $('google-signin-btn');
  if (btnBox) {
    if (canOpenExternal()) {
      btnBox.hidden = true;
      btnBox.replaceChildren();
    } else if (!btnBox.childElementCount && !gIn && ytOneTapAvailable() && gClient) {
      ytRenderGoogleButton(btnBox, onOneTapCredential);
    }
  }
  $('home-signin').setAttribute('aria-label', (gIn || sIn) ? 'Open Accounts & Sign-In' : 'Sign in (optional)');
  const rn = $('reco-note');
  if (rn) rn.textContent = gIn ? 'Synced to your account' : 'Made for you';
  renderYT();
  renderSpotify();
}

function renderYT() {
  const signedIn = ytIsSignedIn();
  const connected = signedIn && plugins.isEnabled('ytmusic');
  const status = $('yt-status');
  if (!status) return;
  status.textContent = connected ? 'Connected' : 'Not connected';
  status.classList.toggle('is-on', connected);
  const ytHint = $('yt-hint');
  ytHint.hidden = connected;
  ytHint.textContent = (signedIn && !connected)
    ? 'The YouTube Music plugin is off. Turn it on in Plugin Manager.'
    : 'Sign in with Google above to play your YouTube Music playlists and liked songs.';

  const chips = $('yt-playlists');
  chips.replaceChildren();
  chips.hidden = !connected || !ytState.playlists.length;
  if (connected) {
    ytState.playlists.forEach((p) => {
      chips.append(h('button', {
        class: 'chip' + (ytState.active === p.id ? ' is-active' : ''),
        type: 'button',
        text: p.title,
        onclick: () => selectYTPlaylist(p.id),
      }));
    });
  }

  const list = $('yt-tracks');
  if (!connected) {
    list.hidden = true;
    list.replaceChildren();
    $('yt-account').textContent = '';
    return;
  }
  list.hidden = false;
  $('yt-account').textContent = ytState.loading ? '' : 'Pick a playlist to play your music.';
  if (ytState.loading) {
    skeletonRows(list, 4);
    return;
  }
  list.replaceChildren();
  if (ytState.tracks.length) {
    ytState.tracks.forEach((t, i) => list.append(trackRow(t, () => player.playList(ytState.tracks, i))));
    markPlaying();
    markSaved();
  } else if (ytState.active) {
    list.append(stateBox('note', 'No songs in this playlist', 'Try another playlist.'));
  }
  if (connected && !ytState.loaded && !ytState.loading) {
    // First show after sign-in: load playlists once.
    setTimeout(loadYTPlaylists, 0);
  }
}

async function loadYTPlaylists() {
  if (!ytPluginOn()) return;
  if (ytState.loading) return;
  ytState.loading = true;
  renderYT();
  try {
    const mine = await ytSavedPlaylists();
    ytState.playlists = [{ id: 'LL', title: 'Liked music' }, ...mine];
  } catch (err) {
    ytState.playlists = [{ id: 'LL', title: 'Liked music' }];
    toast((err && err.message) || 'Could not load your YouTube playlists.');
  }
  ytState.loaded = true;
  ytState.loading = false;
  renderYT();
  if (ytIsSignedIn() && !ytState.active && ytState.playlists.length) selectYTPlaylist(ytState.playlists[0].id);
}

async function selectYTPlaylist(id) {
  ytState.active = id;
  ytState.tracks = [];
  ytState.loading = true;
  renderYT();
  if (!ytPluginOn()) { ytState.loading = false; renderYT(); return; }
  try {
    const tracks = await ytPlaylistTracks(id, 50);
    if (ytState.active !== id) return;
    ytState.tracks = tracks;
  } catch (err) {
    toast((err && err.message) || 'Could not load this playlist.');
  }
  ytState.loading = false;
  renderYT();
}

function resetYTState() {
  ytState.loaded = false;
  ytState.loading = false;
  ytState.active = null;
  ytState.playlists = [];
  ytState.tracks = [];
}

function openEmbeddedLogin(provider, url) {
  return new Promise((resolve, reject) => {
    if (!canOpenEmbedded()) { reject(new Error('Embedded browser is not available.')); return; }
    window.__embeddedLoginPending = { resolve, reject };
    let opened = false;
    try { opened = window.AndroidMusic.openAuthBrowser(url, provider || ''); } catch { opened = false; }
    if (opened === false) {
      window.__embeddedLoginPending = null;
      reject(new Error('Could not open the browser. Try again.'));
      return;
    }
    const timer = setTimeout(() => {
      if (window.__embeddedLoginPending) {
        window.__embeddedLoginPending = null;
        reject(new Error('Sign-in took too long. Try again.'));
      }
    }, 180000);
    const origResolve = resolve;
    // wrap resolve to clear timer
    window.__embeddedLoginPending.resolve = (v) => { clearTimeout(timer); origResolve(v); };
    window.__embeddedLoginPending.reject = (e) => { clearTimeout(timer); reject(e); };
  });
}

// Register the embedded-login result dispatcher once.
if (typeof window !== 'undefined' && !window.handleEmbeddedLogin) {
  window.handleEmbeddedLogin = (payload) => {
    const pending = window.__embeddedLoginPending;
    if (pending) {
      window.__embeddedLoginPending = null;
      if (payload && payload.cancelled) {
        try { pending.reject(new Error('Sign-in cancelled.')); } catch { /* ignore */ }
      } else {
        try { pending.resolve(payload || {}); } catch { /* ignore */ }
      }
    }
  };
}

async function onAccountSignIn(loginHint = '') {
  const btn = $('g-continue');
  btn.disabled = true;
  $('g-continue-label').textContent = 'Waiting for Google…';
  try { window.diagLog && window.diagLog('Google sign-in started'); } catch { /* ignore */ }
  try {
    if (canOpenEmbedded()) {
      const payload = await openEmbeddedLogin('google', 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F');
      if (payload && payload.error) throw new Error(String(payload.error));
      const cookies = (payload && payload.cookies) || '';
      // Validate the session before marking linked.
      const ok = await ytValidateSession(cookies);
      if (!ok) throw new Error('Google session could not be verified. Try again.');
      ytSetEmbeddedCookies(cookies);
      try { localStorage.setItem('sonora:diag:google', 'linked'); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('Google sign-in: cookies set, validated'); } catch { /* ignore */ }
      resetYTState();
      renderAccount();
      try {
        const synced = await account.syncNow();
        renderAccount();
        renderLiked();
        if (synced && synced.error) toast('Signed in. Liked music sync problem: ' + synced.error);
      } catch { /* sync is optional */ }
      toast('Signed in. Your music is linked.');
      return;
    }
    if (!ytGetClientId()) {
      toast('Google sign-in needs the web version. Open this site in a browser to sign in.');
      return;
    }
    await ytConnect(loginHint);
    resetYTState();
    account.resetSyncError();
    renderAccount();
    const res = await account.syncNow();
    renderAccount();
    loadYTPopular(true);
    if (res && res.ok) toast('Signed in. Your music is synced.');
    else if (res && res.error) toast('Signed in. Sync problem: ' + res.error);
    else toast('Signed in.');
  } catch (err) {
    try { window.diagLog && window.diagLog('Google sign-in failed: ' + ((err && err.message) || '')); } catch { /* ignore */ }
    toast((err && err.message) || 'Could not sign in.');
  } finally {
    btn.disabled = false;
    $('g-continue-label').textContent = 'Continue with Google';
    renderAccount();
  }
}

function onAccountSignOut() {
  account.cancelScheduledSync();
  ytDisableAutoSelect();
  ytDisconnect();
  resetYTState();
  state.ytPopular = [];
  renderYTPopular();
  toast('Signed out. Android\'s music still works without an account.');
  renderAccount();
  setupOneTap();
}

/** Handle a Google One Tap credential: identify the account, then finish sign-in. */
async function onOneTapCredential(credential) {
  const profile = ytDecodeCredential(credential);
  if (!profile || !profile.email) return;
  if (ytIsSignedIn()) return;
  // One Tap only returns identity. Finish sign-in through the normal flow so the
  // account also gets the access and refresh tokens needed for sync and YouTube.
  try {
    await onAccountSignIn(profile.email);
  } catch { /* already reported */ }
}

/** Wire up Google One Tap + the rendered Google button when signed out. */
function setupOneTap() {
  const note = $('g-note');
  const btnBox = $('google-signin-btn');
  const fallback = $('g-continue');
  if (btnBox) btnBox.replaceChildren();
  if (ytIsSignedIn()) {
    if (note) note.textContent = '';
    if (btnBox) btnBox.hidden = true;
    if (fallback) fallback.hidden = true;
    return;
  }
  // The APK opens the embedded sign-in browser.
  if (canOpenEmbedded()) {
    if (btnBox) btnBox.hidden = true;
    if (fallback) fallback.hidden = false;
    if (note) note.textContent = 'Sign-in opens in a secure in-app browser and returns automatically.';
    return;
  }
  // The APK opens the system browser (Google blocks embedded WebViews).
  if (canOpenExternal()) {
    if (btnBox) btnBox.hidden = true;
    if (fallback) fallback.hidden = false;
    if (note) note.textContent = 'Google sign-in opens in your browser and returns to the app.';
    return;
  }
  const clientId = ytGetClientId();
  if (!clientId) {
    if (fallback) fallback.hidden = false;
    if (btnBox) btnBox.hidden = true;
    if (note) note.textContent = 'Add your Google Client ID above to turn on sign-in.';
    return;
  }
  if (!ytOneTapAvailable()) {
    if (fallback) fallback.hidden = false;
    if (btnBox) btnBox.hidden = true;
    if (note) note.textContent = 'Loading Google sign-in…';
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      if (ytOneTapAvailable()) {
        clearInterval(iv);
        setupOneTap();
      }
      if (tries > 40) clearInterval(iv);
    }, 250);
    return;
  }
  // Show only the Google button (hide our fallback button when GIS is ready).
  if (btnBox) ytRenderGoogleButton(btnBox, onOneTapCredential);
  if (btnBox && btnBox.childElementCount) {
    if (fallback) fallback.hidden = true;
    if (btnBox) btnBox.hidden = false;
  } else {
    if (fallback) fallback.hidden = false;
    if (btnBox) btnBox.hidden = true;
  }
  if (note) note.textContent = 'Starting sign-in…';
  const started = ytStartOneTap(onOneTapCredential, (notification) => {
    if (!note) return;
    try {
      if (notification && typeof notification.isDisplayed === 'function') {
        if (notification.isDisplayed()) {
          note.textContent = 'Sign in is showing at the top of the page. Tap your Google account.';
          return;
        }
      }
      if (notification && typeof notification.getSkippedReason === 'function') {
        const reason = notification.getSkippedReason();
        if (reason) {
          const map = {
            user_cancel: 'Sign-in was closed. It will try again later.',
            tap_outside: 'Sign-in was closed. It will try again later.',
            auto_cancel: 'Sign-in closed itself. Use the Google button below.',
            credential_returned: 'Sign-in worked.',
            opt_out_or_no_session: 'No Google account is signed in to this browser. Sign in to Google first, or use the button below.',
            issuing_failed: 'Google could not sign you in. Check your Client ID and the web address you added.',
          };
          note.textContent = (reason in map) ? map[reason] : 'Sign-in could not show. Use the Google button below.';
          return;
        }
      }
    } catch { /* ignore */ }
  });
  if (!started && note) {
    note.textContent = 'Could not start Google sign-in. Check your Client ID.';
  }
}

async function onSyncNow() {
  const btn = $('g-sync-now');
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  let res = null;
  try {
    res = await account.syncNow();
    renderAccount();
    if (res && res.ok) {
      if (res.localOnly) {
        if (res.count) toast('Synced ' + res.count + ' liked songs from YouTube Music.');
        else toast('Local profile synced.');
      } else toast('Account synced.');
    } else if (res && res.error) toast(res.error);
    else if (res && res.skipped) toast('Sync needs a Google sign-in on the web. Your Google account stays linked for YouTube Music.');
  } catch (err) {
    toast((err && err.message) || 'Sync failed.');
  } finally {
    if (btn) btn.disabled = false;
    renderAccount();
  }
}

function refreshAfterSync() {
  state.liked = loadLiked();
  state.recent = loadRecent();
  state.reco = loadReco();
  renderLiked();
  renderRecent();
  renderReco();
  const auto = $('autosave-toggle');
  if (auto) auto.checked = cache.autoSaveEnabled();
  cache.postConfig();
  let v = 1;
  try {
    const n = Number(localStorage.getItem(VOLUME_KEY));
    if (isFinite(n) && n >= 0 && n <= 1) v = n;
  } catch { /* ignore */ }
  const vol = $('np-vol');
  if (vol) { vol.value = String(Math.round(v * 100)); setRangeFill(vol); }
  player.setVolume(v);
  updateNPLike();
  updateSaveBtn();
  renderOffline();
  plugins.reload();
  renderPlugins();
  renderAccount();
}

/* ================= Spotify (catalog plugin) ================= */

function resetSpotifyState() {
  spState.loaded = false;
  spState.loading = false;
  spState.active = null;
  spState.playlists = [];
  spState.tracks = [];
}

function renderSpotify() {
  const block = $('sp-block');
  if (!block) return;
  const signedIn = spIsSignedIn();
  block.hidden = !signedIn;
  if (!signedIn) return;
  const on = plugins.isEnabled('spotify');
  const hint = $('sp-hint');
  if (hint) hint.hidden = on;
  const chips = $('sp-playlists');
  const list = $('sp-tracks');
  const accountLine = $('sp-account');
  if (!chips || !list || !accountLine) return;
  chips.replaceChildren();
  chips.hidden = !on || !spState.playlists.length;
  if (on) {
    spState.playlists.forEach((p) => {
      chips.append(h('button', {
        class: 'chip' + (spState.active === p.id ? ' is-active' : ''),
        type: 'button',
        text: p.title,
        onclick: () => selectSpotifyPlaylist(p.id),
      }));
    });
  }
  if (!on) {
    list.hidden = true;
    list.replaceChildren();
    accountLine.textContent = '';
    return;
  }
  list.hidden = false;
  accountLine.textContent = spState.loading ? '' : 'Spotify is a catalog plugin. Audio comes from enabled Audio plugins.';
  if (spState.loading) {
    skeletonRows(list, 4);
    return;
  }
  list.replaceChildren();
  if (spState.tracks.length) {
    spState.tracks.forEach((t) => list.append(trackRow(t, () => playSpotifyTrack(t))));
    markPlaying();
    markSaved();
  } else if (spState.active) {
    list.append(stateBox('note', 'No songs in this playlist', 'Try another playlist.'));
  }
  if (signedIn && on && !spState.loaded && !spState.loading) setTimeout(loadSpotifyPlaylists, 0);
}

async function loadSpotifyPlaylists() {
  if (!spIsSignedIn() || !plugins.isEnabled('spotify') || spState.loading) return;
  spState.loading = true;
  renderSpotify();
  try {
    const mine = await spSavedPlaylists();
    spState.playlists = [{ id: 'liked', title: 'Liked songs' }, ...mine];
  } catch (err) {
    spState.playlists = [{ id: 'liked', title: 'Liked songs' }];
    toast((err && err.message) || 'Could not load your Spotify playlists.');
  }
  spState.loaded = true;
  spState.loading = false;
  renderSpotify();
  if (spIsSignedIn() && plugins.isEnabled('spotify') && !spState.active && spState.playlists.length) selectSpotifyPlaylist(spState.playlists[0].id);
}

async function selectSpotifyPlaylist(id) {
  spState.active = id;
  spState.tracks = [];
  spState.loading = true;
  renderSpotify();
  if (!spIsSignedIn() || !plugins.isEnabled('spotify')) {
    spState.loading = false;
    renderSpotify();
    return;
  }
  try {
    const tracks = await spPlaylistTracks(id, 50);
    if (spState.active !== id) return;
    spState.tracks = tracks;
  } catch (err) {
    toast((err && err.message) || 'Could not load this playlist.');
  }
  spState.loading = false;
  renderSpotify();
}

/** Choose the best playable result for a Spotify catalog track. */
function pickBestMatch(list, track) {
  if (!list || !list.length) return null;
  const d = Number(track && track.duration) || 0;
  if (d > 0) {
    const near = list.find((t) => Number(t.duration) > 0 && Math.abs(Number(t.duration) - d) <= Math.max(15, d * 0.15));
    if (near) return near;
  }
  return list[0];
}

/** Find audio for a Spotify catalog track through enabled Audio plugins. */
async function resolveAudio(track) {
  if (!track || track.source !== 'spotify') return track;
  const q = `${track.artist || ''} ${track.title || ''}`.trim();
  let ytTried = false;
  let lastErr = null;
  for (const id of plugins.enabledIds()) {
    if (id === 'audius') {
      try {
        const list = await audiusSearch(q, 5);
        const hit = pickBestMatch(list, track);
        if (hit) return hit;
      } catch (err) { lastErr = err; }
    } else if ((id === 'newpipe' || id === 'ytmusic') && !ytTried) {
      ytTried = true;
      if (!ytIsSignedIn()) continue;
      try {
        const list = await searchYouTube(q, 5);
        const hit = pickBestMatch(list, track);
        if (hit) return hit;
      } catch (err) { lastErr = err; }
    }
  }
  throw new Error((lastErr && lastErr.message) || 'No audio source found for this song.');
}

async function playSpotifyTrack(track) {
  toast('Finding audio for this song…');
  try {
    const hit = await resolveAudio(track);
    player.playList([hit], 0);
  } catch (err) {
    toast((err && err.message) || 'Could not find audio for this song.');
  }
}

async function onSpotifySignIn() {
  const btn = $('s-continue');
  btn.disabled = true;
  $('s-continue-label').textContent = 'Waiting for Spotify…';
  try { window.diagLog && window.diagLog('Spotify sign-in started'); } catch { /* ignore */ }
  try {
    const hasClient = !!spGetClientId();
    // Zero-config embedded login is the primary path when no Client ID is set.
    if (!hasClient) {
      if (canOpenEmbedded()) {
        const payload = await openEmbeddedLogin('spotify', 'https://accounts.spotify.com/en/login?continue=https%3A%2F%2Fopen.spotify.com%2F');
        if (payload && payload.cancelled) throw new Error('Sign-in was cancelled.');
        if (payload && payload.error) throw new Error(String(payload.error));
        const accessToken = (payload && (payload.accessToken || payload.token)) || '';
        try { window.diagLog && window.diagLog('Spotify embedded token: ' + (accessToken ? 'received' : 'missing')); } catch { /* ignore */ }
        if (!accessToken) throw new Error('Spotify did not return a token. Try again.');
        await spSignInWithToken(payload);
        resetSpotifyState();
        renderAccount();
        loadSpotifyPlaylists();
        try { localStorage.setItem('sonora:diag:spotify', 'linked'); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('Spotify linked'); } catch { /* ignore */ }
      toast('Signed in with Spotify.');
        return;
      }
      toast('Spotify sign-in needs the web version. Open this site in a browser to sign in.');
      return;
    }
    // PKCE path is optional when a Client ID is configured.
    if (canOpenExternal()) {
      await spConnect();
      resetSpotifyState();
      renderAccount();
      loadSpotifyPlaylists();
      try { localStorage.setItem('sonora:diag:spotify', 'linked'); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('Spotify linked'); } catch { /* ignore */ }
      toast('Signed in with Spotify.');
      return;
    }
    if (canOpenEmbedded()) {
      const payload = await openEmbeddedLogin('spotify', 'https://accounts.spotify.com/en/login?continue=https%3A%2F%2Fopen.spotify.com%2F');
      if (payload && payload.cancelled) throw new Error('Sign-in was cancelled.');
      if (payload && payload.error) throw new Error(String(payload.error));
      const accessToken = (payload && (payload.accessToken || payload.token)) || '';
      if (!accessToken) throw new Error('Spotify did not return a token. Try again.');
      await spSignInWithToken(payload);
      resetSpotifyState();
      renderAccount();
      loadSpotifyPlaylists();
      try { localStorage.setItem('sonora:diag:spotify', 'linked'); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('Spotify linked'); } catch { /* ignore */ }
      toast('Signed in with Spotify.');
      return;
    }
    await spConnect();
    resetSpotifyState();
    renderAccount();
    loadSpotifyPlaylists();
    toast('Signed in with Spotify.');
  } catch (err) {
    let step = '';
    let http = '';
    let nativeErr = '';
    try {
      if (window.AndroidMusic) {
        if (typeof window.AndroidMusic.getLastSpotifyStep === 'function') step = window.AndroidMusic.getLastSpotifyStep();
        if (typeof window.AndroidMusic.getLastSpotifyHttp === 'function') http = window.AndroidMusic.getLastSpotifyHttp();
        if (typeof window.AndroidMusic.getLastSpotifyError === 'function') nativeErr = window.AndroidMusic.getLastSpotifyError();
      }
    } catch { /* ignore */ }
    const detail = [step ? 'step=' + step : '', http ? 'HTTP=' + http : '', nativeErr ? 'native=' + nativeErr : ''].filter(Boolean).join(', ');
    const msg = (err && err.message) || 'Could not sign in with Spotify.';
    try {
      localStorage.setItem('sonora:diag:spotify', 'failed' + (step ? ' (' + step + (http ? ' HTTP ' + http : '') + ')' : ''));
      window.diagLog && window.diagLog('Spotify sign-in failed: ' + msg + (detail ? ' [' + detail + ']' : ''));
    } catch { /* ignore */ }
    toast(msg + (detail ? ' (' + detail + ')' : ''));
  } finally {
    btn.disabled = false;
    $('s-continue-label').textContent = 'Continue with Spotify';
    renderAccount();
  }
}

function onSpotifySignOut() {
  spDisconnect();
  resetSpotifyState();
  renderAccount();
  toast('Signed out of Spotify.');
}

/* ================= Plugin Manager ================= */

function openPlugins() {
  if (state.view !== 'plugins') pmReturnView = state.view;
  setView('plugins');
  renderPlugins();
}

function closePlugins() {
  closePluginDetail();
  setView(pmReturnView || 'library');
}

function pluginStatusBadge(p) {
  const st = p.status || 'active';
  const label = st === 'coming-soon' ? 'Coming soon' : st === 'needs-key' ? 'Needs API key' : 'Active';
  const cls = st === 'coming-soon' ? 'pm-badge amber' : st === 'needs-key' ? 'pm-badge blue' : 'pm-badge green';
  return h('span', { class: cls, text: label });
}

function pluginRow(p, installedView) {
  const ico = h('span', { class: 'plug-ico', style: { background: p.color }, text: p.glyph });
  const text = h('div', { class: 'pm-text' },
    h('span', { class: 'pm-name', text: p.name }),
    h('span', { class: 'pm-sub', text: `${p.category} • ${p.author}${installedView && !p.enabled ? ' • Off' : ''}` })
  );
  const row = h('div', { class: 'pm-row' + (p.enabled ? '' : ' is-off'), dataset: { pluginId: p.id } },
    h('button', { class: 'pm-main', type: 'button', onclick: () => openPluginDetail(p.id) }, ico, text, pluginStatusBadge(p))
  );
  const comingSoon = p.status === 'coming-soon';
  if (installedView) {
    row.append(h('button', {
      class: 'icon-btn pm-act',
      type: 'button',
      disabled: comingSoon,
      'aria-label': p.enabled ? (p.builtIn ? 'Disable ' + p.name : 'Remove ' + p.name) : 'Enable ' + p.name,
      onclick: (e) => {
        e.stopPropagation();
        if (comingSoon) return;
        if (p.enabled) {
          plugins.uninstall(p.id);
          toast(p.builtIn ? p.name + ' turned off.' : p.name + ' removed.');
        } else {
          plugins.install(p.id);
          toast(p.name + ' is on.');
        }
      },
    }, svgIcon(p.enabled ? 'trash' : 'plus')));
  } else {
    row.append(h('button', {
      class: 'pm-get',
      type: 'button',
      disabled: comingSoon,
      onclick: () => {
        if (comingSoon) return;
        plugins.install(p.id);
        toast(p.name + ' installed and on.');
      },
    }, svgIcon('plus'), 'Install'));
  }
  row.append(h('button', {
    class: 'icon-btn pm-chev',
    type: 'button',
    'aria-label': 'Details',
    onclick: () => openPluginDetail(p.id),
  }, svgIcon('chevron-right')));
  return row;
}

function renderPlugins() {
  const inst = $('pm-installed');
  const disc = $('pm-discover');
  if (!inst || !disc) return;
  const all = plugins.list();
  const installed = all.filter((p) => p.installed);
  const discover = all.filter((p) => !p.installed);
  inst.replaceChildren(...installed.map((p) => pluginRow(p, true)));
  disc.replaceChildren(...discover.map((p) => pluginRow(p, false)));
  const head = $('pm-discover-head');
  if (head) head.hidden = !discover.length;
  disc.hidden = !discover.length;
  if (pmDetailId) renderPluginDetail(pmDetailId);
}

function openPluginDetail(id) {
  pmDetailId = id;
  renderPluginDetail(id);
  const sheet = $('plugin-sheet');
  if (sheet) sheet.hidden = false;
}

function closePluginDetail() {
  pmDetailId = null;
  const sheet = $('plugin-sheet');
  if (sheet) sheet.hidden = true;
}

function renderPluginDetail(id) {
  const p = plugins.get(id);
  if (!p) return;
  const ico = $('pd-ico');
  if (ico) { ico.textContent = p.glyph; ico.style.background = p.color; }
  $('pd-name').textContent = p.name;
  $('pd-sub').textContent = `${p.category} • ${p.author}`;
  $('pd-desc').textContent = p.description;
  $('pd-category').textContent = p.category;
  $('pd-author').textContent = p.author;
  $('pd-version').textContent = p.version;
  const st = p.status || 'active';
  const statusLabel = st === 'coming-soon' ? 'Coming soon' : st === 'needs-key' ? 'Needs API key' : (p.enabled ? 'Enabled' : (p.installed ? 'Disabled' : 'Not installed'));
  $('pd-status').textContent = statusLabel;
  $('pd-caps').textContent = (p.capabilities || []).join(', ') || 'None';
  const reqRow = $('pd-requires-row');
  if (reqRow) reqRow.hidden = !p.requiresSignIn;
  if (p.requiresSignIn) {
    const signed = p.requires === 'google' ? ytIsSignedIn() : p.requires === 'spotify' ? spIsSignedIn() : true;
    $('pd-requires').textContent = p.requiresSignIn + (signed ? ' (signed in)' : ' (not signed in yet)');
  }
  const toggle = $('pd-toggle');
  if (toggle) { toggle.checked = p.enabled; toggle.disabled = !p.installed || st === 'coming-soon'; }

  const keyRow = $('pd-key-row');
  if (keyRow) {
    const needsKey = st === 'needs-key' || p.id === 'lastfm';
    keyRow.hidden = !needsKey;
    if (needsKey) {
      const inp = $('pd-key');
      if (inp) inp.value = getLfmKey();
    }
  }
  const all = plugins.list();
  const idx = all.findIndex((x) => x.id === p.id);
  $('pd-up').disabled = idx <= 0;
  $('pd-down').disabled = idx < 0 || idx >= all.length - 1;
  $('pd-remove').textContent = p.builtIn ? 'Disable' : 'Remove';
}

function onPluginsChange() {
  renderPlugins();
  renderSpotify();
  renderYT();
  renderReco();
  clearTimeout(pluginsReloadTimer);
  pluginsReloadTimer = setTimeout(refreshProviders, 150);
}

/** Reload the data sources after a plugin was turned on or off. */
function refreshProviders() {
  loadTrending(true);
  loadTop100(true);
  loadConcerts(true);
  loadRadio(true);
  if (ytIsSignedIn()) loadYTPopular(true); else renderYTPopular();
  if (spIsSignedIn()) {
    resetSpotifyState();
    if (plugins.isEnabled('spotify')) loadSpotifyPlaylists();
  }
  renderAccount();
  if (state.searchQuery) runSearch();
  else renderSearchHint();
  if (plugins.isEnabled('recommender') && plugins.isEnabled('audius')) scheduleReco();
}

/* ================= lyrics ================= */

function renderLyrics() {
  const body = $('np-lyrics-body');
  if (!body) return;
  body.replaceChildren();
  if (lyricsLoading) {
    body.append(h('p', { class: 'lyrics-line lyrics-muted', text: 'Loading lyrics…' }));
    return;
  }
  const synced = lyricsData.synced || [];
  const plain = lyricsData.plain || '';
  if (synced.length) {
    synced.forEach((l, i) => {
      body.append(h('p', { class: 'lyrics-line', dataset: { idx: String(i), time: String(l.time) }, text: l.text || '♪' }));
    });
  } else if (plain) {
    plain.split(/\n/).forEach((line) => {
      body.append(h('p', { class: 'lyrics-line', text: line || ' ' }));
    });
  } else {
    body.append(h('p', { class: 'lyrics-line lyrics-muted', text: 'No lyrics found for this song.' }));
  }
}

function setLyricsOpen(open) {
  lyricsOpen = !!open;
  const panel = $('np-lyrics-panel');
  const artWrap = document.querySelector('.np-art-wrap');
  if (panel) panel.hidden = !lyricsOpen;
  if (artWrap) artWrap.hidden = lyricsOpen;
  const btn = $('np-lyrics');
  if (btn) btn.classList.toggle('is-on', lyricsOpen);
}

async function loadLyricsFor(track) {
  if (!track) { lyricsData = { plain: '', synced: [] }; renderLyrics(); return; }
  // skip radio/live
  if (track.live || track.source === 'radio') {
    lyricsData = { plain: '', synced: [] };
    renderLyrics();
    const body = $('np-lyrics-body');
    if (body) { body.replaceChildren(); body.append(h('p', { class: 'lyrics-line lyrics-muted', text: 'Lyrics are not available for live radio.' })); }
    return;
  }
  if (!plugins.isEnabled('lrclib')) {
    lyricsData = { plain: '', synced: [] };
    renderLyrics();
    const body = $('np-lyrics-body');
    if (body) {
      body.replaceChildren();
      body.append(h('p', { class: 'lyrics-line lyrics-muted', text: 'Turn on the LRCLib Lyrics plugin in Plugin Manager to see lyrics.' }));
    }
    return;
  }
  lyricsLoading = true;
  renderLyrics();
  try {
    const res = await lyrics.fetchLyrics(track);
    if (!player.current || player.current.key !== track.key) {
      lyricsLoading = false;
      return;
    }
    lyricsData = res || { plain: '', synced: [] };
  } catch {
    if (!player.current || player.current.key !== track.key) {
      lyricsLoading = false;
      return;
    }
    lyricsData = { plain: '', synced: [] };
  }
  lyricsLoading = false;
  renderLyrics();
}

function highlightLyric(time) {
  if (!lyricsOpen) return;
  const body = $('np-lyrics-body');
  if (!body) return;
  const lines = body.querySelectorAll('.lyrics-line[data-time]');
  if (!lines.length) return;
  let active = -1;
  const synced = lyricsData.synced || [];
  for (let i = 0; i < synced.length; i++) {
    if (synced[i].time <= time + 0.3) active = i; else break;
  }
  lines.forEach((el, i) => {
    el.classList.toggle('is-active', i === active);
  });
  if (active >= 0) {
    const el = lines[active];
    if (el && typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* ignore */ }
    }
  }
}

/* ================= mini player & now playing ================= */

/** Pill text for the audio stream: codec + provider, never "Video". */
function audioSourceLabel(t) {
  if (!t) return "Android's music";
  if (t.source === 'youtube' || t.source === 'piped' || t.source === 'invidious') {
    const q = t.audioQuality || (t.audioMime ? audioQualityLabel(t.audioMime) : 'AUDIO');
    const prov = t.audioSource || (t.source === 'youtube' ? 'YouTube' : SOURCE_LABEL[t.source] || 'Audio');
    return q + ' · ' + prov;
  }
  return SOURCE_LABEL[t.source] || "Android's music";
}

/** Adaptive dark tint from the artwork accent (fallback: stable track hash). */
let tintToken = 0;
function rgbToTint(r, g, b) {
  const mr = Math.min(255, Math.round(r * 0.55));
  const mg = Math.min(255, Math.round(g * 0.55));
  const mb = Math.min(255, Math.round(b * 0.55));
  return [mr, mg, mb].join(', ');
}
function applyTrackTint(track) {
  const token = ++tintToken;
  const root = document.documentElement;
  const fallback = () => {
    let hash = 0;
    const s = String((track && (track.title + ' ' + track.artist)) || '');
    for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    const hue = Math.abs(hash) % 360;
    // Dark, low-saturation tint that still shifts with the song.
    const r = 38 + Math.round(34 * Math.cos((hue * Math.PI) / 180));
    const g = 38 + Math.round(34 * Math.cos(((hue + 120) * Math.PI) / 180));
    const b = 38 + Math.round(34 * Math.cos(((hue + 240) * Math.PI) / 180));
    root.style.setProperty('--tint-rgb', `${r}, ${g}, ${b}`);
  };
  fallback();
  const src = track && track.artwork;
  if (!src || typeof Image === 'undefined') return;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (token !== tintToken) return;
      try {
        const c = document.createElement('canvas');
        c.width = 8; c.height = 8;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 8, 8);
        const data = ctx.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 80) continue;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
        if (n) root.style.setProperty('--tint-rgb', rgbToTint(r / n, g / n, b / n));
      } catch { /* tainted or unsupported: keep hash tint */ }
    };
    img.src = src;
  } catch { /* keep fallback */ }
}

/** Long titles scroll once only when motion is allowed. */
function setMarquee(el, text) {
  if (!el) return;
  const clean = String(text || '');
  el.textContent = clean;
  const lowEnd = document.body.classList.contains('low-end-mode') || document.body.classList.contains('glass-lite');
  const motionOff = document.body.classList.contains('no-motion') || localStorage.getItem('sonora:motion:v1') === '0';
  if (lowEnd || motionOff) return;
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    if (el.scrollWidth <= el.clientWidth + 6) return;
    const track = document.createElement('span');
    track.className = 'marquee-track is-running';
    const a = document.createElement('span'); a.textContent = clean;
    const b = document.createElement('span'); b.textContent = clean; b.setAttribute('aria-hidden', 'true');
    track.append(a, b);
    el.replaceChildren(track);
  });
}

function updateMini() {
  const t = player.current;
  const mini = $('mini');
  if (!t) { mini.hidden = true; return; }
  mini.hidden = false;
  setArt($('mini-art'), $('mini-art-fb'), t.artwork);
  setMarquee($('mini-title'), t.title);
  $('mini-artist').textContent = t.live ? 'LIVE · ' + t.artist : t.artist;
}

function updateNPLike() {
  const btn = $('np-like');
  const t = player.current;
  if (!t || t.source === 'local') { btn.hidden = true; return; }
  btn.hidden = false;
  const on = isLiked(t);
  btn.classList.toggle('is-liked', on);
  btn.setAttribute('aria-label', on ? 'Remove from liked' : 'Like');
  btn.replaceChildren(svgIcon(on ? 'heart' : 'heart-outline'));
}

function updateSaveBtn() {
  const btn = $('np-save');
  if (!btn) return;
  const t = player.current;
  if (!t || !isCacheable(t) || !cache.offlineSupported()) { btn.hidden = true; btn.classList.remove('is-saved', 'is-loading'); return; }
  btn.hidden = false;
  const cached = cache.isCached(t);
  const pending = !cached && cache.isPending(t);
  btn.classList.toggle('is-saved', cached);
  btn.classList.toggle('is-loading', pending);
  btn.setAttribute('aria-label', cached ? 'Remove from offline' : 'Save for offline');
  btn.replaceChildren(svgIcon(cached ? 'check' : 'download'));
}

function updateModeButtons() {
  $('np-shuffle').classList.toggle('is-on', player.shuffle);
  const r = $('np-repeat');
  r.classList.toggle('is-on', player.repeat !== 'off');
  r.classList.toggle('is-one', player.repeat === 'one');
  r.setAttribute('aria-label', player.repeat === 'one' ? 'Repeat one' : player.repeat === 'all' ? 'Repeat all' : 'Repeat off');
}

function updateNP() {
  const t = player.current;
  if (!t) return;
  // Music is always audio-only: never show a YouTube video iframe or frame.
  $('np-art-square').hidden = false;
  const ytWrap = $('yt-wrap');
  if (ytWrap) ytWrap.hidden = true;
  const ytPlayer = $('yt-player');
  if (ytPlayer) ytPlayer.replaceChildren();
  setArt($('np-art'), document.querySelector('.np-art-fb'), t.artwork);
  setMarquee($('np-title'), t.title);
  $('np-artist').textContent = t.artist;
  $('np-source').textContent = audioSourceLabel(t);
  applyTrackTint(t);
  setLyricsOpen(false);
  loadLyricsFor(t);
  const bg = $('np-bg');
  bg.style.backgroundImage = t.artwork ? `url("${String(t.artwork).replace(/"/g, '%22')}")` : '';
  $('np-live').hidden = !t.live;
  $('np-seek-wrap').hidden = !!t.live;
  $('mini-progress-fill').style.width = '0%';
  $('mini-buffer').style.width = '0%';
  lastBufPct = 0;
  $('np-cur').textContent = '0:00';
  $('np-dur').textContent = t.duration ? fmt(t.duration) : '0:00';
  const seek = $('np-seek');
  seek.value = '0';
  setRangeFill(seek, 0);
  updateNPLike();
  updateSaveBtn();
  updateModeButtons();
}

let timeRaf = 0;
let timeLast = null;
let timeLastApplied = 0;

function onTime(info) {
  timeLast = info || {};
  const lowEnd = document.body.classList.contains('low-end-mode');
  const now = Date.now();
  if (lowEnd && now - timeLastApplied < 1000) return;
  if (timeRaf) return;
  timeRaf = requestAnimationFrame(() => {
    timeRaf = 0;
    timeLastApplied = Date.now();
    applyTime(timeLast || {});
  });
}

function applyTime({ current, duration, live, buffered }) {
  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
  const bufPct = !live && duration > 0 && buffered > 0 ? Math.min(100, (buffered / duration) * 100) : 0;
  $('mini-progress-fill').style.width = live ? '100%' : pct + '%';
  $('mini-buffer').style.width = live ? '0%' : bufPct + '%';
  if (live) return;
  lastBufPct = bufPct;
  $('np-cur').textContent = fmt(current);
  $('np-dur').textContent = fmt(duration);
  if (lyricsOpen) highlightLyric(current);
  if (!seeking) {
    const seek = $('np-seek');
    seek.value = String(Math.round(pct * 10));
    setRangeFill(seek, bufPct);
  }
}

function openNP() {
  if (!player.current) return;
  $('nowplaying').classList.add('is-open');
  $('nowplaying').setAttribute('aria-hidden', 'false');
  document.body.classList.add('np-open');
}

function closeNP() {
  $('nowplaying').classList.remove('is-open');
  $('nowplaying').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('np-open');
}

function positionTabIndicator() {
  const nav = document.querySelector('.tabbar');
  const active = document.querySelector('.tab.is-active');
  const pill = $('tab-indicator');
  if (!nav || !active || !pill) return;
  const nr = nav.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  if (!ar.width) return;
  pill.style.width = Math.round(ar.width) + 'px';
  pill.style.transform = 'translateX(' + Math.round(ar.left - nr.left) + 'px)';
}

function setView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === name));
  positionTabIndicator();
  window.scrollTo({ top: 0 });
  if (name === 'library') {
    renderAccount();
    renderOffline();
  }
  if (name === 'plugins') renderPlugins();
}

/* ================= player events ================= */

function onTrack(track) {
  updateMini();
  updateNP();
  markPlaying();
  prefetchedKey = '';
  pushRecent(track);
  if (isCacheable(track)) {
    cache.registerTrack(track);
    cache.touch(track);
  }
  if (track.source === 'youtube') openNP();
}

/** If audio extraction fails, use a free provider or skip to the next song. */
let fallbackBusy = false;
async function onPlaybackError(track) {
  if (fallbackBusy) return;
  const t = track || player.current;
  if (!t) return;
  if (t.source === 'youtube' || t.source === 'piped' || t.source === 'invidious') {
    fallbackBusy = true;
    try {
      if (plugins.isEnabled('audius')) {
        try {
          const list = await audiusSearch(`${t.artist || ''} ${t.title || ''}`.trim(), 5);
          const hit = pickBestMatch(list, t);
          if (hit) {
            toast('Audio extraction failed. Playing the Audius version…');
            player.playList([hit], 0);
            return;
          }
        } catch { /* skip below */ }
      }
      toast('Could not get audio for this song. Skipping…');
      if (player.queue.length > 1) setTimeout(() => player.next(true), 700);
    } finally {
      fallbackBusy = false;
    }
    return;
  }
  toast('Could not play this. Try another one.');
}

function onPlayerState(e) {
  const { playing, loading } = e.detail || {};
  setPlayBtn($('mini-toggle'), playing, loading);
  setPlayBtn($('np-toggle'), playing, loading);
  const art = document.querySelector('.np-art-square');
  if (art) art.classList.toggle('is-playing', !!playing);
  const miniArt = document.querySelector('.mini-art');
  if (miniArt) miniArt.classList.toggle('is-playing', !!playing);
  document.body.classList.toggle('is-playing', !!playing);
  const mini = $('mini');
  if (mini) mini.classList.toggle('is-playing', !!playing);
  const t = player.current;
  if (playing && t && isCacheable(t) && cache.canAutoSave()) {
    // Save the next song before it starts, so it plays with no wait.
    const next = player.peekNext();
    if (next && isCacheable(next) && next.key !== prefetchedKey) {
      prefetchedKey = next.key;
      cache.registerTrack(next);
      cache.prefetch(next);
    }
  }
}

/* ================= init ================= */

function init() {
  player = new Player({ ytContainer: $('yt-player') });

  const hr = new Date().getHours();
  $('greet').textContent = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  });

  /* player events */
  player.addEventListener('track', (e) => onTrack(e.detail.track));
  player.addEventListener('state', onPlayerState);
  player.addEventListener('time', (e) => onTime(e.detail || {}));
  player.addEventListener('buffer', () => onTime(player.timeInfo()));
  player.addEventListener('mode', updateModeButtons);
  player.addEventListener('source', (e) => {
    const t = (e.detail && e.detail.track) || player.current;
    if (!t) return;
    const pill = $('np-source');
    if (pill) pill.textContent = audioSourceLabel(t);
    updateMini();
  });
  player.addEventListener('error', (e) => onPlaybackError(e && e.detail && e.detail.track));
  player.addEventListener('playblocked', () => toast('Tap play to start the music.'));
  player.addEventListener('queueend', async (e) => {
    const t = (e.detail && e.detail.track) || player.current;
    if (!t) return;
    if (!plugins.isEnabled('recommender') || !plugins.isEnabled('audius')) {
      toast('Recommendations are off. Turn on the Play Next Recommender plugin.');
      return;
    }
    toast('Finding recommended songs…');
    try {
      const list = await audiusSearch(`${t.artist || ''} ${t.title || ''}`.trim(), 15);
      const out = (list || []).filter((x) => x && x.key && x.key !== t.key);
      if (!out.length) { toast('No more songs to play.'); return; }
      player.playList(out, 0);
      toast('Playing recommended songs');
    } catch { toast('Could not load recommendations.'); }
  });

  /* mini player */
  $('mini-open').addEventListener('click', openNP);
  $('mini-prev').addEventListener('click', () => player.prev());
  $('mini-toggle').addEventListener('click', () => player.toggle());
  $('mini-next').addEventListener('click', () => player.next(false));

  /* now playing */
  $('np-close').addEventListener('click', closeNP);
  $('np-toggle').addEventListener('click', () => player.toggle());
  $('np-next').addEventListener('click', () => player.next(false));
  $('np-prev').addEventListener('click', () => player.prev());
  $('np-shuffle').addEventListener('click', () => player.toggleShuffle());
  $('np-repeat').addEventListener('click', () => player.cycleRepeat());
  $('np-like').addEventListener('click', () => { if (player.current) toggleLike(player.current); });
  $('np-lyrics').addEventListener('click', () => setLyricsOpen(!lyricsOpen));
  $('np-save').addEventListener('click', () => {
    const t = player.current;
    if (!t || !isCacheable(t)) return;
    if (cache.isCached(t)) {
      cache.remove(t);
      toast('Removed from offline.');
    } else {
      cache.prefetch(t, { force: true });
      toast('Saving to phone storage…');
    }
    updateSaveBtn();
  });

  const seek = $('np-seek');
  seek.addEventListener('input', () => { seeking = true; setRangeFill(seek, lastBufPct); });
  const commitSeek = () => {
    if (!seeking) return;
    seeking = false;
    const info = player.timeInfo();
    if (info.duration > 0) player.seek((Number(seek.value) / 1000) * info.duration);
  };
  seek.addEventListener('change', commitSeek);
  seek.addEventListener('pointerup', commitSeek);
  seek.addEventListener('touchend', commitSeek);

  const vol = $('np-vol');
  let savedVol = 1;
  try {
    const v = Number(localStorage.getItem(VOLUME_KEY));
    if (isFinite(v) && v >= 0 && v <= 1) savedVol = v;
  } catch { /* ignore */ }
  vol.value = String(Math.round(savedVol * 100));
  setRangeFill(vol);
  player.setVolume(savedVol);
  vol.addEventListener('input', () => {
    const v = Number(vol.value) / 100;
    player.setVolume(v);
    setRangeFill(vol);
    try { localStorage.setItem(VOLUME_KEY, String(v)); } catch { /* ignore */ }
    account.markLocalChanged();
    account.scheduleSync();
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNP(); });

  /* search */
  $('search-input').addEventListener('input', onSearchInput);
  $('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(); $('search-input').blur(); }
  });
  $('search-clear').addEventListener('click', () => {
    const input = $('search-input');
    input.value = '';
    state.searchQuery = '';
    $('search-clear').hidden = true;
    clearTimeout(searchTimer);
    if (searchCtrl) searchCtrl.abort();
    state.searchResults = [];
    renderSearchHint();
    input.focus();
  });
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', () => {
      if (state.searchMode === seg.dataset.mode) return;
      state.searchMode = seg.dataset.mode;
      document.querySelectorAll('.seg').forEach((s) => s.classList.toggle('is-active', s === seg));
      clearTimeout(searchTimer);
      if (searchCtrl) searchCtrl.abort();
      state.searchResults = [];
      runSearch();
    });
  });

  /* library */
  $('btn-files').addEventListener('click', () => $('file-input').click());
  $('btn-folder').addEventListener('click', () => $('folder-input').click());
  $('file-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('folder-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('local-clear').addEventListener('click', clearLocal);

  /* offline (APK only) */
  const auto = $('autosave-toggle');
  if (auto) {
    auto.checked = cache.autoSaveEnabled();
    auto.addEventListener('change', () => {
      cache.setAutoSave(auto.checked);
      account.markLocalChanged();
      account.scheduleSync();
      toast(auto.checked ? 'Songs will save while they play.' : 'Auto-save is off.');
    });
  }
  if (!cache.offlineSupported()) {
    const ob = $('offline-block');
    if (ob) ob.hidden = true;
    const cob = $('clear-offline-btn');
    if (cob) cob.hidden = true;
    const saveBtn = $('np-save');
    if (saveBtn) saveBtn.hidden = true;
  }
  const offClear = $('offline-clear');
  if (offClear) offClear.addEventListener('click', () => {
    if (!confirm('Remove all offline songs from your phone?')) return;
    cache.clearAll();
    toast('Offline songs cleared.');
  });

  /* Settings panel open/close */
  const openSettingsBtn = $('open-settings-btn');
  const settingsSheet = $('settings-sheet');
  function openSettings() { if (settingsSheet) settingsSheet.hidden = false; }
  function closeSettings() { if (settingsSheet) settingsSheet.hidden = true; }
  if (openSettingsBtn) openSettingsBtn.addEventListener('click', openSettings);
  const settingsClose = $('settings-sheet-close');
  if (settingsClose) settingsClose.addEventListener('click', closeSettings);
  const settingsScrim = $('settings-sheet-scrim');
  if (settingsScrim) settingsScrim.addEventListener('click', closeSettings);
  const settingsGoAccounts = $('settings-go-accounts');
  if (settingsGoAccounts) settingsGoAccounts.addEventListener('click', () => { closeSettings(); setView('library'); });
  const settingsOpenPlugins = $('settings-open-plugins');
  const libMenuBtn = $('lib-menu-btn');
  const libMenuSheet = $('lib-menu-sheet');
  function openLibMenu() { if (libMenuSheet) libMenuSheet.hidden = false; }
  function closeLibMenu() { if (libMenuSheet) libMenuSheet.hidden = true; }
  if (libMenuBtn) libMenuBtn.addEventListener('click', openLibMenu);
  const libMenuScrim = $('lib-menu-scrim');
  if (libMenuScrim) libMenuScrim.addEventListener('click', closeLibMenu);
  const libMenuClose = $('lib-menu-close');
  if (libMenuClose) libMenuClose.addEventListener('click', closeLibMenu);
  const libMenuSettings = $('lib-menu-settings');
  if (libMenuSettings) libMenuSettings.addEventListener('click', () => { closeLibMenu(); openSettings(); });
  if (settingsOpenPlugins) settingsOpenPlugins.addEventListener('click', () => { closeSettings(); openPlugins(); });

  /* Settings */
  const perfToggle = $('perf-toggle');
  const perfOn = localStorage.getItem('sonora:perf:v1') === '1';
  if (perfToggle) { perfToggle.checked = perfOn; document.body.classList.toggle('perf', perfOn); }
  if (perfToggle) perfToggle.addEventListener('change', () => {
    const on = perfToggle.checked;
    document.body.classList.toggle('perf', on);
    try { localStorage.setItem('sonora:perf:v1', on ? '1' : '0'); } catch { /* ignore */ }
    toast(on ? 'Performance mode on.' : 'Performance mode off.');
  });
  const motionToggle = $('motion-toggle');
  const motionOn = localStorage.getItem('sonora:motion:v1') !== '0';
  if (motionToggle) { motionToggle.checked = motionOn; document.body.classList.toggle('no-motion', !motionOn); }
  if (motionToggle) motionToggle.addEventListener('change', () => {
    const on = motionToggle.checked;
    document.body.classList.toggle('no-motion', !on);
    try { localStorage.setItem('sonora:motion:v1', on ? '1' : '0'); } catch { /* ignore */ }
    toast(on ? 'Animated cover on.' : 'Animated cover off.');
  });
  const clearOfflineBtn = $('clear-offline-btn');
  if (clearOfflineBtn) clearOfflineBtn.addEventListener('click', () => {
    cache.clearAll();
    toast('Offline songs cleared.');
  });
  const clearDataBtn = $('clear-data-btn');
  if (clearDataBtn) clearDataBtn.addEventListener('click', () => {
    if (!confirm('Clear all saved data? This cannot be undone.')) return;
    try { localStorage.clear(); } catch { /* ignore */ }
    toast('Saved data cleared. Reload the page.');
  });

  /* Low-end device mode + Glass quality */
  function lowEndReason() {
    const parts = [];
    try {
      parts.push('choice=' + (localStorage.getItem('sonora:lowend:v1') || 'auto'));
      if (typeof navigator !== 'undefined') {
        parts.push('hwConcurrency=' + (navigator.hardwareConcurrency || 'n/a'));
        parts.push('deviceMemory=' + (navigator.deviceMemory || 'n/a'));
        parts.push('saveData=' + !!(navigator.connection && navigator.connection.saveData));
        parts.push('reducedMotion=' + !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
      }
      let lowRam = 'n/a';
      try {
        if (window.AndroidMusic && typeof window.AndroidMusic.isLowRamDevice === 'function') {
          lowRam = String(window.AndroidMusic.isLowRamDevice());
        }
      } catch { /* ignore */ }
      parts.push('androidLowRam=' + lowRam);
      parts.push('fps=' + (localStorage.getItem('sonora:diag:fps') || 'measuring'));
      parts.push('runtimeFpsLow=' + (localStorage.getItem('sonora:lowend:fpslow') === '1'));
    } catch { /* ignore */ }
    return parts.join(', ');
  }
  function logLowEndReason() { try { localStorage.setItem('sonora:diag:lowendreason', lowEndReason()); } catch { /* ignore */ } }
  function isLowEndAuto() {
    try {
      if (typeof navigator !== 'undefined') {
        if (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) return true;
        if (navigator.deviceMemory && navigator.deviceMemory <= 4) return true;
        if (navigator.connection && navigator.connection.saveData) return true;
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
      }
    } catch { /* ignore */ }
    try { if (window.AndroidMusic && typeof window.AndroidMusic.isLowRamDevice === 'function' && window.AndroidMusic.isLowRamDevice()) return true; } catch { /* ignore */ }
    return false;
  }
  function lowEndShouldBeOn() {
    const choice = (localStorage.getItem('sonora:lowend:v1') || 'auto');
    if (choice === 'on') return true;
    if (choice === 'off') return false;
    return isLowEndAuto() || localStorage.getItem('sonora:lowend:fpslow') === '1';
  }
  function applyGlassQuality() {
    const choice = localStorage.getItem('sonora:glass:v1') || 'auto';
    const low = lowEndShouldBeOn();
    const lite = choice === 'lite' || low || (choice === 'auto' && isLowEndAuto());
    document.body.classList.toggle('glass-lite', lite);
    document.body.classList.toggle('glass-full', choice === 'full' && !low);
    document.documentElement.classList.toggle('glass-lite', lite);
    document.documentElement.classList.toggle('glass-full', choice === 'full' && !low);
    const gsel = $('glass-quality');
    if (gsel) gsel.value = choice;
  }
  function applyLowEndMode() {
    logLowEndReason();
    const on = lowEndShouldBeOn();
    document.body.classList.toggle('low-end-mode', on);
    document.documentElement.classList.toggle('low-end-mode', on);
    // keep legacy perf class in sync
    document.body.classList.toggle('perf', on || (localStorage.getItem('sonora:perf:v1') === '1'));
    const status = $('lowend-status');
    if (status) status.textContent = on ? 'Low-end mode is ON — Lite glass, fewer effects, slower progress updates.' : 'Low-end mode is OFF.';
    const sel = $('lowend-mode');
    if (sel) sel.value = localStorage.getItem('sonora:lowend:v1') || 'auto';
    applyGlassQuality();
  }
  applyLowEndMode();
  const lowendSel = $('lowend-mode');
  if (lowendSel) lowendSel.addEventListener('change', () => {
    try { localStorage.setItem('sonora:lowend:v1', lowendSel.value); } catch { /* ignore */ }
    applyLowEndMode();
    toast(lowEndShouldBeOn() ? 'Low-end mode on.' : 'Low-end mode off.');
  });
  const glassSel = $('glass-quality');
  if (glassSel) glassSel.addEventListener('change', () => {
    try { localStorage.setItem('sonora:glass:v1', glassSel.value); } catch { /* ignore */ }
    applyLowEndMode();
    toast('Glass quality: ' + glassSel.value + '.');
  });

  /* Diagnostics */
  const DIAG_KEY = 'sonora:diag:log:v1';
  function diagRead() { try { return JSON.parse(localStorage.getItem(DIAG_KEY) || '[]'); } catch { return []; } }
  function diagWrite(arr) { try { localStorage.setItem(DIAG_KEY, JSON.stringify(arr.slice(-50))); } catch { /* ignore */ } }
  window.diagLog = function (msg) {
    try {
      const arr = diagRead();
      arr.push(new Date().toISOString() + ' ' + String(msg || ''));
      diagWrite(arr);
      renderDiag();
    } catch { /* ignore */ }
  };
  function renderDiag() {
    const box = $('diag-box');
    if (!box) return;
    const gIn = ytIsSignedIn();
    const sIn = spIsSignedIn();
    const embedded = ytIsEmbeddedSignedIn();
    const lastNotif = (window.AndroidMusic && typeof window.AndroidMusic.getLastError === 'function') ? window.AndroidMusic.getLastError() : '';
    const lowActive = document.body.classList.contains('low-end-mode');
    const ytmLiked = localStorage.getItem('sonora:diag:ytmliked') || 'n/a';
    const lowEndReason = localStorage.getItem('sonora:diag:lowendreason') || 'n/a';
    const spStatus = localStorage.getItem('sonora:diag:spotify') || 'n/a';
    const lines = [];
    lines.push('Version: 1.0.30');
    lines.push('Google/YTM linked: ' + (gIn ? 'yes' : 'no') + ' (embedded=' + (embedded ? 'yes' : 'no') + ')');
    lines.push('Spotify linked: ' + (sIn ? 'yes' : 'no'));
    lines.push('Low-end active: ' + (lowActive ? 'yes' : 'no') + ' (glass=' + (localStorage.getItem('sonora:glass:v1') || 'auto') + ')');
    lines.push('Low-end reason: ' + lowEndReason);
    lines.push('Measured FPS: ' + (localStorage.getItem('sonora:diag:fps') || 'n/a'));
    lines.push('Last notification error: ' + (lastNotif || 'none'));
    lines.push('Last Spotify auth: ' + spStatus);
    try {
      if (window.AndroidMusic) {
        const step = typeof window.AndroidMusic.getLastSpotifyStep === 'function' ? window.AndroidMusic.getLastSpotifyStep() : '';
        const http = typeof window.AndroidMusic.getLastSpotifyHttp === 'function' ? window.AndroidMusic.getLastSpotifyHttp() : '';
        const err = typeof window.AndroidMusic.getLastSpotifyError === 'function' ? window.AndroidMusic.getLastSpotifyError() : '';
        if (step || http || err) lines.push('Spotify native step: ' + (step || 'n/a') + ' | HTTP: ' + (http || 'n/a') + ' | error: ' + (err || 'none'));
      }
    } catch { /* ignore */ }
    lines.push('Last YTM liked count: ' + ytmLiked);
    lines.push('--- log (' + diagRead().length + ' lines) ---');
    for (const l of diagRead()) lines.push(l);
    box.textContent = lines.join('\n');
  }
  const diagCopy = $('diag-copy');
  if (diagCopy) diagCopy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('diag-box').textContent || ''); toast('Diagnostics copied.'); }
    catch { toast('Could not copy. Select the text manually.'); }
  });
  const diagExport = $('diag-export');
  if (diagExport) diagExport.addEventListener('click', () => {
    try {
      const blob = new Blob([($('diag-box').textContent || '')], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'sonora-diagnostics.txt';
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch { toast('Export failed.'); }
  });
  const diagClear = $('diag-clear');
  if (diagClear) diagClear.addEventListener('click', () => { diagWrite([]); renderDiag(); toast('Log cleared.'); });
  const testNotifBtn = $('test-notif-btn');
  if (testNotifBtn) testNotifBtn.addEventListener('click', () => {
    try {
      if (window.AndroidMusic && typeof window.AndroidMusic.postTestNotification === 'function') {
        window.AndroidMusic.postTestNotification();
        toast('Test media notification posted.');
      } else {
        toast('Test notification is only available in the APK.');
      }
    } catch { toast('Could not post test notification.'); }
  });
  /* Runtime FPS watchdog: a 2-second rAF sample detects sustained < 45 fps. */
  function startFpsWatchdog() {
    if (typeof requestAnimationFrame !== 'function') return;
    let frames = 0;
    const start = performance.now();
    function sample(now) {
      frames++;
      const elapsed = now - start;
      if (elapsed < 2000) { requestAnimationFrame(sample); return; }
      const fps = Math.round((frames * 1000) / elapsed);
      try { localStorage.setItem('sonora:diag:fps', String(fps)); } catch { /* ignore */ }
      const choice = localStorage.getItem('sonora:lowend:v1') || 'auto';
      if (choice === 'auto' && fps < 45) {
        try { localStorage.setItem('sonora:lowend:fpslow', '1'); } catch { /* ignore */ }
        try { window.diagLog && window.diagLog('FPS watchdog: ' + fps + ' fps < 45; low-end/Lite glass enabled. ' + lowEndReason()); } catch { /* ignore */ }
        applyLowEndMode();
      } else {
        try { window.diagLog && window.diagLog('FPS sample: ' + fps + ' fps'); } catch { /* ignore */ }
      }
      renderDiag();
    }
    requestAnimationFrame(sample);
  }
  setTimeout(startFpsWatchdog, 600);
  renderDiag();

  /* Accounts & Sign-In (Google, Spotify) */
  $('home-signin').addEventListener('click', goYouTubeSetup);
  $('g-continue').addEventListener('click', () => onAccountSignIn());
  $('g-signout').addEventListener('click', onAccountSignOut);
  $('g-sync-now').addEventListener('click', onSyncNow);
  $('s-continue').addEventListener('click', onSpotifySignIn);
  $('s-signout').addEventListener('click', onSpotifySignOut);

  /* Plugin Manager */
  $('open-plugins-btn').addEventListener('click', openPlugins);
  const lfmSave=$('pd-key-save');
  if (lfmSave) lfmSave.addEventListener('click', () => {
    const v=($('pd-key')||{}).value||'';
    setLfmKey(v);
    toast(v?'Last.fm key saved.':'Last.fm key removed.');
  });
  $('pm-back').addEventListener('click', closePlugins);
  $('pm-install-btn').addEventListener('click', () => {
    const head = $('pm-discover-head');
    if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('plugin-sheet-close').addEventListener('click', closePluginDetail);
  $('plugin-sheet-scrim').addEventListener('click', closePluginDetail);
  $('pd-toggle').addEventListener('change', () => {
    if (!pmDetailId) return;
    plugins.setEnabled(pmDetailId, $('pd-toggle').checked);
  });
  $('pd-up').addEventListener('click', () => { if (pmDetailId) plugins.move(pmDetailId, -1); });
  $('pd-down').addEventListener('click', () => { if (pmDetailId) plugins.move(pmDetailId, 1); });
  $('pd-remove').addEventListener('click', () => {
    if (!pmDetailId) return;
    const p = plugins.get(pmDetailId);
    if (!p) return;
    plugins.uninstall(p.id);
    toast(p.builtIn ? p.name + ' disabled.' : p.name + ' removed.');
    closePluginDetail();
  });
  plugins.onChange(onPluginsChange);

  /* first renders */
  positionTabIndicator();
  window.addEventListener('resize', positionTabIndicator);
  renderGenres();
  renderReco();
  renderRecent();
  renderConcerts();
  renderTop100();
  renderLiked();
  renderLocal();
  renderOffline();
  renderPlugins();
  renderAccount();
  renderYTPopular();
  renderSearchHint();
  setRangeFill(seek);
  setRangeFill(vol);
  loadTrending();
  loadConcerts();
  loadTop100();
  loadRadio();
  if (ytIsSignedIn()) loadYTPopular();
  if (spIsSignedIn()) loadSpotifyPlaylists();

  /* PWA service worker (web only). The APK loads bundled files from the app. */
  if (!cache.isApk && 'serviceWorker' in navigator) {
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
    const card = $('g-signed-in');
    if (card && !card.hidden && !ytIsSignedIn() && !account.syncStatus().syncing) renderAccount();
  }, 30000);

  window.__sonora = {
  mbLookup, coverArtUrl, enrichArtwork, getLfmKey, setLfmKey,
    player, state, cache, account, plugins,
    yt: { isSignedIn: ytIsSignedIn, getAccount: ytGetAccount, clientId: ytGetClientId, connect: ytConnect, disconnect: ytDisconnect },
    sp: { isSignedIn: spIsSignedIn, getAccount: spGetAccount, clientId: spGetClientId, connect: spConnect, disconnect: spDisconnect },
  };
}

init();
