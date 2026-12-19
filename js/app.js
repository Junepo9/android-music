/* Sonora — app UI controller. */
import {
  POPULAR_GENRES, audiusSearch, audiusTrending, radioTop, radioSearch,
  archiveConcerts, archiveSearchRecordings, archiveTracks,
  streamUrl, isCacheable, deezerTopTracks,
} from './api.js?v=10';
import * as lyrics from './lyrics.js?v=10';
import { Player } from './player.js?v=10';
import * as cache from './cache.js?v=10';
import {
  getClientId as ytGetClientId, setClientId as ytSetClientId, redirectUri as ytRedirectUri,
  getAccount as ytGetAccount, isSignedIn as ytIsSignedIn,
  connect as ytConnect, disconnect as ytDisconnect, popularYouTube,
  oneTapAvailable as ytOneTapAvailable, startOneTap as ytStartOneTap, decodeCredential as ytDecodeCredential,
  renderGoogleButton as ytRenderGoogleButton, disableAutoSelect as ytDisableAutoSelect, resetGIS as ytResetGIS,
  searchYouTube, savedPlaylists as ytSavedPlaylists, playlistTracks as ytPlaylistTracks,
} from './youtube.js?v=10';
import * as account from './account.js?v=10';
import {
  svgIcon, h, artEl, eqEl, setArt, fmt, setRangeFill, stateBox, skeletonCards, skeletonRows,
} from './dom.js?v=10';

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
  radio: 'Live radio',
  local: 'On this phone',
  'archive-item': 'Internet Archive',
  itunes: 'Apple Music · 30-sec preview',
  deezer: 'Deezer · 30-sec preview',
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
  if (!state.trending.length) {
    row.append(stateBox('note', 'No popular songs here yet', 'Try another genre.', 'Reload', () => loadTrending(true)));
    return;
  }
  state.trending.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.trending, i))));
  markPlaying();
  markSaved();
}

async function loadTrending(force = false) {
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
  if (!state.top100.length) {
    row.append(stateBox('note', 'No songs yet', 'Try again later.', 'Reload', () => loadTop100(true)));
    return;
  }
  state.top100.forEach((t, i) => row.append(cardEl(t, () => player.playList(state.top100, i))));
  markPlaying();
  markSaved();
}

async function loadTop100(force = false) {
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
  if (!state.reco.length) {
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

function renderYTPopular() {
  const block = $('yt-popular-block');
  const row = $('yt-popular-row');
  if (!block || !row) return;
  if (!ytIsSignedIn() || !state.ytPopular.length) {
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
  if (!ytIsSignedIn()) {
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
  if (!state.concerts.length) {
    row.append(stateBox('live', 'No live shows found', 'Try again later.', 'Reload', () => loadConcerts(true)));
    return;
  }
  state.concerts.forEach((item) => row.append(cardEl(item, () => playRecording(item))));
  markSaved();
}

async function loadConcerts(force = false) {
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
  if (!state.radio.length) {
    list.append(stateBox('radio', 'No stations found', 'Try again later.', 'Reload', () => loadRadio(true)));
    return;
  }
  state.radio.forEach((t, i) => list.append(trackRow(t, () => player.playList(state.radio, i))));
  markPlaying();
  markSaved();
}

async function loadRadio(force = false) {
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
  const hints = {
    songs: ['search', 'Find something to play', 'Search free songs on Audius.'],
    archive: ['live', 'Find live shows', 'Search live concerts on the Internet Archive.'],
    youtube: ['search', 'Search YouTube Music', ytIsSignedIn() ? 'Type a song or artist.' : 'Sign in with Google in Library first.'],
    radio: ['radio', 'Find a station', 'Search radio stations from around the world.'],
  };
  const [icon, title, sub] = hints[state.searchMode] || hints.songs;
  $('search-results').replaceChildren(stateBox(icon, title, sub, state.searchMode === 'youtube' && !ytIsSignedIn() ? 'Open Library' : null, () => goYouTubeSetup()));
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
  if (mode === 'youtube' && !ytIsSignedIn()) {
    state.searchResults = [];
    renderSearchHint();
    return;
  }
  searchCtrl = new AbortController();
  const ctrl = searchCtrl;
  skeletonRows($('search-results'), 6);
  try {
    let list;
    if (mode === 'songs') list = await audiusSearch(q, 25, ctrl.signal);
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
  const signedIn = ytIsSignedIn();
  const acct = ytGetAccount() || {};
  const clientId = ytGetClientId();
  const status = $('acct-status');
  if (!status) return;
  status.textContent = signedIn ? 'Signed in' : 'Optional';
  status.classList.toggle('is-on', signedIn);
  $('acct-signed-out').hidden = signedIn;
  $('acct-signed-in').hidden = !signedIn;
  $('acct-origin').textContent = location.origin;
  $('acct-redirect').textContent = ytRedirectUri();
  const input = $('acct-client-input');
  if (document.activeElement !== input) input.value = clientId;
  const setup = $('acct-setup');
  if (setup && !signedIn) setup.open = !clientId;
  if (signedIn) {
    const name = acct.name || acct.email || 'Google account';
    $('acct-avatar').textContent = String(name || 'G').trim().charAt(0).toUpperCase() || 'G';
    $('acct-name').textContent = name;
    $('acct-email').textContent = acct.email || '';
    const st = account.syncStatus();
    $('acct-sync-status').textContent = syncStatusText();
      $('acct-sync-now').disabled = !!st.syncing;
    $('acct-sync-now-label').textContent = st.syncing ? 'Syncing…' : 'Sync now';
  }
  const label = $('home-signin-label');
  if (label) label.textContent = signedIn ? 'Account' : 'Sign in';
  // Make sure the Google button is rendered when signed out.
  const btnBox = $('google-signin-btn');
  if (btnBox && !btnBox.childElementCount && !signedIn && ytOneTapAvailable() && ytGetClientId()) {
    ytRenderGoogleButton(btnBox, onOneTapCredential);
  }
  $('home-signin').setAttribute('aria-label', signedIn ? 'Open your account' : 'Sign in (optional)');
  const rn = $('reco-note');
  if (rn) rn.textContent = signedIn ? 'Synced to your account' : 'Made for you';
  renderYT();
}

function renderYT() {
  const connected = ytIsSignedIn();
  const status = $('yt-status');
  if (!status) return;
  status.textContent = connected ? 'Connected' : 'Not connected';
  status.classList.toggle('is-on', connected);
  $('yt-hint').hidden = connected;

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

async function onAccountSignIn(loginHint = '') {
  if (!ytGetClientId()) {
    toast('Paste your Google Client ID first.');
    const input = $('acct-client-input');
    if (input) input.focus();
    return;
  }
  const btn = $('acct-signin');
  btn.disabled = true;
  $('acct-signin-label').textContent = 'Waiting for Google…';
  try {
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
    toast((err && err.message) || 'Could not sign in.');
  } finally {
    btn.disabled = false;
    $('acct-signin-label').textContent = 'Sign in with Google';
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
  const statusEl = $('onetap-status');
  const btnBox = $('google-signin-btn');
  if (btnBox) btnBox.replaceChildren();
  if (ytIsSignedIn()) {
    if (statusEl) statusEl.textContent = '';
    if (btnBox) btnBox.hidden = true;
    return;
  }
  const clientId = ytGetClientId();
  if (!clientId) {
    const fallbackBtn = $('acct-signin');
    if (fallbackBtn) fallbackBtn.hidden = false;
    if (btnBox) btnBox.hidden = true;
    if (statusEl) statusEl.textContent = 'Add your Google Client ID above to turn on sign-in.';
    return;
  }
  if (!ytOneTapAvailable()) {
    const fallbackBtn = $('acct-signin');
    if (fallbackBtn) fallbackBtn.hidden = false;
    if (btnBox) btnBox.hidden = true;
    if (statusEl) statusEl.textContent = 'Loading Google sign-in…';
    // Retry once the GIS script has loaded.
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
  const fallbackBtn = $('acct-signin');
  if (btnBox) ytRenderGoogleButton(btnBox, onOneTapCredential);
  if (btnBox && btnBox.childElementCount) {
    if (fallbackBtn) fallbackBtn.hidden = true;
    if (btnBox) btnBox.hidden = false;
  } else {
    if (fallbackBtn) fallbackBtn.hidden = false;
    if (btnBox) btnBox.hidden = true;
  }
  if (statusEl) statusEl.textContent = 'Starting sign-in…';
  // Start the One Tap prompt. Report its status so the user can see why it may
  // not appear (cooldown, no Google session, etc.).
  const started = ytStartOneTap(onOneTapCredential, (notification) => {
    if (!statusEl) return;
    try {
      if (notification && typeof notification.isDisplayed === 'function') {
        if (notification.isDisplayed()) {
          statusEl.textContent = 'Sign in is showing at the top of the page. Tap your Google account.';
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
          statusEl.textContent = (reason in map) ? map[reason] : 'Sign-in could not show. Use the Google button below.';
          return;
        }
      }
      if (notification && typeof notification.getDismissedReason === 'function') {
        const r = notification.getDismissedReason();
        if (r) {
          const map = {
            user_cancel: 'Sign-in was closed. It will try again later.',
            tap_outside: 'Sign-in was closed. It will try again later.',
            auto_cancel: 'Sign-in closed itself. Use the Google button below.',
            credential_returned: 'Sign-in worked.',
          };
          statusEl.textContent = (r in map) ? map[r] : 'Sign-in was closed. Use the Google button below.';
        }
      }
    } catch { /* ignore */ }
  });
  if (!started && statusEl) {
    statusEl.textContent = 'Could not start Google sign-in. Check your Client ID.';
  }
}

async function onSyncNow() {
  const btn = $('acct-sync-now');
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await account.syncNow();
  renderAccount();
  if (res && res.ok) toast('Account synced.');
  else if (res && res.error) toast(res.error);
  else if (res && res.skipped) toast('Your Google session ended. Sign in again.');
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
  renderAccount();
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

function updateMini() {
  const t = player.current;
  const mini = $('mini');
  if (!t) { mini.hidden = true; return; }
  mini.hidden = false;
  setArt($('mini-art'), $('mini-art-fb'), t.artwork);
  $('mini-title').textContent = t.title;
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
  const isYT = t.source === 'youtube';
  $('np-art-square').hidden = isYT;
  $('yt-wrap').hidden = !isYT;
  if (!isYT) setArt($('np-art'), document.querySelector('.np-art-fb'), t.artwork);
  $('np-title').textContent = t.title;
  $('np-artist').textContent = t.artist;
  $('np-source').textContent = SOURCE_LABEL[t.source] || "Android's music";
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

function onTime(info) {
  timeLast = info || {};
  if (timeRaf) return;
  timeRaf = requestAnimationFrame(() => {
    timeRaf = 0;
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

function setView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === name));
  window.scrollTo({ top: 0 });
  if (name === 'library') {
    renderAccount();
    renderOffline();
  }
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
  player.addEventListener('error', () => toast('Could not play this. Try another one.'));
  player.addEventListener('playblocked', () => toast('Tap play to start the music.'));
  player.addEventListener('queueend', async (e) => {
    const t = (e.detail && e.detail.track) || player.current;
    if (!t) return;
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

  /* Account (optional Google sign-in) and YouTube Music */
  $('home-signin').addEventListener('click', goYouTubeSetup);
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
  renderTop100();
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
  loadTop100();
  loadRadio();
  if (ytIsSignedIn()) loadYTPopular();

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
    const card = $('acct-signed-in');
    if (card && !card.hidden && !ytIsSignedIn() && !account.syncStatus().syncing) renderAccount();
  }, 30000);

  window.__sonora = {
    player, state, cache, account,
    yt: { isSignedIn: ytIsSignedIn, getAccount: ytGetAccount, clientId: ytGetClientId, connect: ytConnect, disconnect: ytDisconnect },
  };
}

init();
