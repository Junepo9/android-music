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
  return Array.isArray(raw) ? raw.filter((t) => t && t.key && t.source) : [];
}

function pushRecent(track) {
  if (!['audius', 'archive', 'youtube', 'itunes', 'deezer'].includes(track.source)) return;
  const slim = slimTrack(track);
  state.recent = [slim, ...state.recent.filter((t) => t.key !== slim.key)).slice(0, 20);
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
  );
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
      class: 'icon-btn'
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
  card.append(h('span', { class: 'card-sub', text: track.artist + (track.preview ? ' Â· 30 sec' : '') }));
  return card;
}

function markPlaying() {
  const key = player && player.current ? player.current.key : null;
  document.querySelectorAll('[data-track-key]').roreach((el) => {
    el.classList.toggle('is-current', el.dataset.trackKey === key);
  });
}

markSaved() {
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
  t.ctxtContent = msg;
  t.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-show'), 2600);
}

/* ================= home ================== */

// ... rest of app.js is in the commit...

function init() {
  player = new Player({ ytContainer: $('yt-player') });

  const hr = new Date().getHours();
  $('greet').textContent = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setView(tab.dataset.view);
  });

  /* player events */
  player.addEventListener('track', (e) => onTrack(e.detail.track));
  player.addEventListener('state', onPlayerState);
  player.addEventListener('time', (e) => onTime(e.detail || ì¤¤ì(€Á±…å•È¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ‰Õ™™•Èœ°€ ¤€ôø½¹Q¥µ”¡Á±…å•È¹Ñ¥µ•%¹™¼ ¤¤¤ì(€Á±…å•È¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È µ½‘”œ°ÕÁ‘…Ñ•5½‘•	ÕÑÑ½¹Ì¤ì(€Á±…å•È¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È •ÉÉ½Èœ°€ ¤€ôøÑ½…ÍÐ ½Õ±¹½ÐÁ±…äÑ¡¥Ì¸QÉä…¹½Ñ¡•È½¹”¸œ¤¤ì(€Á±…å•È¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È Á±…å‰±½­•œ°€ ¤€ôøÑ½…ÍÐ Q…ÀÁ±…äÑ¼ÍÑ…ÉÐÑ¡”µÕÍ¥Œ¸œ¤¤ì((€€¼¨µ¥¹¤Á±…å•È€¨¼(€€ µ¥¹¤µ½Á•¸œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°½Á•¹9@¤ì(€€ µ¥¹¤µÑ½±”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹Ñ½±” ¤¤ì(€€ µ¥¹¤µ¹•áÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹¹•áÐ¡™…±Í”¤¤ì((€€¼¨¹½ÜÁ±…å¥¹œ€¨¼(€€ ¹Àµ±½Í”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°±½Í•9@¤ì(€€ ÍÀµÑ½±”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹Ñ½±” ¤¤ì(€€ ¹Àµ¹•áÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹¹•áÐ¡™…±Í”¤¤ì(€€ ÍÀµÁÉ•Øœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹ÁÉ•Ø ¤¤ì(€€ ÍÀµÍ¡Õ™™±”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹Ñ½±•M¡Õ™™±” ¤¤ì(€€ ÍÀµÉ•Á•…Ðœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøÁ±…å•È¹å±•I•Á•…Ð ¤¤ì(€€ ÍÀµ±¥­”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøì¥˜€¡Á±…å•È¹ÕÉÉ•¹Ð¤Ñ½±•1¥­”¡Á±…å•È¹ÕÉÉ•¹Ð¤ìô¤ì(€€ ÍÀµÍ…Ù”œ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøì(€€€½¹ÍÐÐ€ôÁ±…å•È¹ÕÉÉ•¹Ðì(€€€¥˜€ …Ðñð€…¥Í…¡•…‰±”¡Ð¤¤É•ÑÕÉ¸ì(€€€¥˜€¡…¡”¹¥Í…¡•¡Ð¤¤ì(€€€€€…¡”¹É•µ½Ù”¡ÍÑÉ•…µUÉ°¡Ð¤¤ì(€€€€€Ñ½…ÍÐ I•µ½Ù•™É½´½™™±¥¹”¸œ°¤ì(€€€ô•±Í”ì(€€€€€…¡”¹ÁÉ•™•Ñ ¡Ð°ì™½É”èÑÉÕ”ô¤ì(€€€€€Ñ½…ÍÐ M…Ù¥¹œ™½È½™™±¥¹—Š˜œ¤ì(€€€ô(€€€ÕÁ‘…Ñ•M…Ù•	Ñ¸ ¤ì(€ô¤ì((€½¹ÍÐÍ••¬€ô€ ÍÀµÍ••¬œ¤ì(€Í••¬¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¥¹ÁÕÐœ°€ ¤€ôøìÍ••­¥¹œ€ôÑÉÕ”ìÍ•ÑI…¹•¥±°¡Í••¬°±…ÍÑ	Õ™AÐ¤ìô¤ì(€½¹ÍÐ½µµ¥ÑM••¬€ô€ ¤€ôøì(€€€¥˜€ …Í••­¥¹œ¤É•ÑÕÉ¸ì(€€€Í••­¥¹œ€ô™…±Í”ì(€€€½¹ÍÐ¥¹™¼€ôÁ±…å•È¹Ñ¥µ•%¹™¼ ¤ì(€€€¥˜€¡¥¹™¼¹‘ÕÉ…Ñ¥½¸€ø€À¤Á±…å•È¹Í••¬ ¡9Õµ‰•È¡Í••¬¹Ù…±Õ”¤€¼€ÄÀÀÀ¤€¨¥¹™¼¹‘ÕÉ…Ñ¥½¸¤ì(€ôì(€Í••¬¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¡…¹”œ°½µµ¥ÑM••¬¤ì(€Í••¬¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È Á½¥¹Ñ•ÉÕÀœ°½µµ¥ÑM••¬¤ì(€Í••¬¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È Ñ½Õ¡•¹œ°½µµ¥ÑM••¬¤ì((€½¹ÍÐÙ½°€ô€ ÍÀµÙ½°œ¤ì(€±•ÐÍ…Ù•‘Y½°€ô€Äì(€ÑÉäì½¹ÍÐØ€ô9Õµ‰•È¡±½…±MÑ½É…”¹•Ñ%Ñ•´¡Y=1U5}-d¤ì(€€€¥˜€¡¥Í¥¹¥Ñ”¡Ø¤€˜˜Ø€øô€À€˜˜Ø€ðô€Ä¤Í…Ù•‘Y½°€ôØì(€ô…Ñ ì€¼¨½±ÍÑ½É…”€¨¼ô(€Ù½°¹Ù…±Õ”€ôMÑÉ¥¹œ¡5…Ñ ¹É½Õ¹¡Í…Ù•‘Y½°€¨€ÄÀÀ¤¤ì(€Í•ÑI…¹•¥±°¡Ù½°¤ì(€Á±…å•È¹Í•ÑY½±Õµ”¡Í…Ù•‘Y½°¤ì(€Ù½°¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¥¹ÁÕÐœ°€ ¤€ôøì(€€€½¹ÍÐØ€ô9Õµ‰•È¡Ù½°¹Ù…±Õ”¤€¼€ÄÀÀì(€€€Á±…å•È¹Í•ÑY½±Õµ”¡Ø¤ì(€€€Í•ÑI…¹•¥±°¡Ù½°¤ì(€€€ÑÉäì±½…±MÑ½É…”¹Í•Ñ%Ñ•´¡Y=1U5}-d°MÑÉ¥¹œ¡Ø¤¤ìô…Ñ ì€¼¨™Õ±°€¨¼ô(€€€…½Õ¹Ð¹µ…É­1½…±¡…¹• ¤ì(€€€…½Õ¹Ð¹Í¡•‘Õ±•Må¹Œ ¤ì(€ô¤ì((€‘½Õµ•¹Ð¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ­•å‘½Ý¸œ°€¡”¤€ôøì¥˜€¡”¹­•ä€ôôô€Í…Á”œ¤±½Í•9@ ¤ìô¤ì((€€¼¨Í•…É €¨¼(€€ Í•…É µ¥¹ÁÕÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¥¹ÁÕÐœ°½¹M•…É¡%¹ÁÕÐ¤ì(€€ Í•…É µ¥¹ÁÕÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ­•å‘½Ý¸œ°€¡”¤€ôøì(€€€¥˜€¡”¹­•ä€ôôô€¹Ñ•Èœ¤ì±•…ÉQ¥µ•½ÕÐ¡Í•…É¡Q¥µ•È¤ìÉÕ¹M•…É  ¤ì€ Í•…É µ¥¹ÁÕÐœ¤¹‰±ÕÈ ¤ìô(€ô¤ì(€€ Í•…É µ±•…Èœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøì(€€€½¹ÍÐ¥¹ÁÕÐ€ô€ Í•…É µ¥¹ÁÕÐœ¤ì(€€€¥¹ÁÕÐ¹Ù…±Õ”€ô€œœì(€€€ÍÑ…Ñ”¹Í•…É¡EÕ•Éä€ô€œœì(€€€€ Í•…É µ±•…È¸œ¹¡¥‘‘•¸€ô€…¥¹ÁÕÐ¹Ù…±Õ”ì(€€€±•…ÉQ¥µ•½ÕÐ¡Í•…É¡Q¥µ•È¤ì(€€€¥˜€¡Í•…É¡ÑÉ°¤Í•…É¡ÑÉ°¹…‰½ÉÐ ¤ì(€€€ÍÑ…Ñ”¹Í•…É¡I•ÍÕ±ÑÌ€ômtì(€€€É•¹‘•ÉM•…É¡!¥¹Ð ¤ì(€€€¥¹ÁÕÐ¹™½ÕÌ ¤ì(€ô¤ì(€‘½Õµ•¹Ð¹ÅÕ•ÉåM•±•Ñ½É±° œ¹Í•œœ¤¹™½É…  ¡Í•œ¤€ôøì(€€€Í•œ¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôøì(€€€€€¥˜€¡ÍÑ…Ñ”¹Í•…É¡5½‘”€ôôôÍ•œ¹‘…Ñ…Í•Ð¹µ½‘”¤É•ÑÕÉ¸ì(€€€€€ÍÑ…Ñ”¹Í•…É¡5½‘”€ôÍ•œ¹‘…Ñ…Í•Ð¹µ½‘”ì(€€€€€‘½Õµ•¹Ð¹ÅÕ•ÉåM•±•Ñ½É±° œ¹Í•œœ¤¹™½É…  ¡Ì¤€ôøÌ¹±…ÍÍ1¥ÍÐ¹Ñ½±” ¥Ìµ…Ñ¥Ù”œ°Ì€ôôôÍ•œ¤¤ì(€€€€€±•…ÉQ¥µ•½ÕÐ¡Í•…É¡Q¥µ•È¤ì(€€€€€¥˜€¡Í•…É¡ÑÉ°¤Í•…É¡ÑÉ°¹…‰½ÉÐ ¤ì(€€€€€ÍÑ…Ñ”¹Í•…É¡I•ÍÕ±ÑÌ€ômtì(€€€€€ÉÕ¹M•…É  ¤ì(€€€ô¤ì(€ô¤ì((€€¼¨±¥‰É…Éä€¨¼(€€ ‰Ñ¸µ™¥±•Ìœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôø€ ™¥±”µ¥¹ÁÕÐœ¤¹±¥¬ ¤¤ì(€€ ‰Ñ¸µ™½±‘•Èœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°€ ¤€ôø€ ™½±‘•Èµ¥¹ÁÕÐœ¤¹±¥¬ ¤¤ì(€€ ™¥±”µ¥¹ÁÕÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¡…¹”œ°€¡”¤€ôøì…‘‘¥±•Ì¡”¹Ñ…É•Ð¹™¥±•Ì¤ì”¹Ñ…É•Ð¹Ù…±Õ”€ô€œœìô¤ì(€€ ™½±‘•Èµ¥¹ÁÕÐœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¡…¹”œ°€¡”¤€ôøì…‘‘¥±•Ì¡”¹Ñ…É•Ð¹™¥±•Ì¤ì”¹Ñ…É•Ð¹Ù…±Õ”€ô€œœìô¤ì(€€ ±½…°µ±•…Èœ¤¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ±¥¬œ°±•…É1½…°¤ì((€€¼¨½™™±¥¹”€¨¼(€½¹ÍÐ…ÕÑ¼€ô€ …ÕÑ½Í…Ù”µÑ½±”œ¤ì(€…ÕÑ¼¹¡•­•€ô…¡”¹…ÕÑ½M…Ù•¹…‰±• ¤ì(€…ÕÑ¼¹…‘‘Ù•¹Ñ1¥ÍÑ•¹•È ¡…¹”œ°€ ¤€ôø…¡”¹Í•ÑÕÑ½M…Ù”¡…ÕÑ¼¹¡•­•¤¤ì((€€¼¨™¥ÉÍÐÉ•¹‘•ÉÌ€¨¼(€É•¹‘•É•¹É•Ì ¤ì(€É•¹‘•ÉI•¼ ¤ì(€É•¹‘•ÉI••¹Ð ¤ì(€É•¹‘•É½¹•ÉÑÌ ¤ì(€É•¹‘•É1¥­• ¤ì(€É•¹‘•É1½…° ¤ì(€É•¹‘•É=™™±¥¹” ¤ì(€É•¹‘•É½Õ¹Ð ¤ì(€É•¹‘•ÉeQA½ÁÕ±…È ¤ì(€É•¹‘•ÉM•…É¡!¥¹Ð ¤ì(€Í•ÑI…¹•¥±°¡Í••¬¤ì(€Í•ÑI…¹•¥±°¡Ù½°¤ì(€±½…‘QÉ•¹‘¥¹œ ¤ì(€±½…‘½¹•ÉÑÌ ¤ì(€±½…‘I…‘¥¼ ¤ì(€¥˜€¡åÑ%ÍM¥¹•‘%¸ ¤¤±½…‘eQA½ÁÕ±…È ¤ì((€€¼¨A]Í•ÉÙ¥”Ý½É­•È€¬…Õ‘¥¼…¡”€¨¼(€¥˜€ Í•ÉÙ¥•]½É­•Èœ¥¸¹…Ù¥…Ñ½È¤ì(€€€¹…Ù¥…Ñ½È¹Í•ÉÙ¥•]½É­•È¹É•¥ÍÑ•È œ¸½ÍÜ¹©Ìœ¤¹…Ñ   ¤€ôøíô¤ì(€ô(€…¡”¹¥¹¥Ñ…¡”¡½¹…¡•¡…¹”¤ì((€€¼¨=ÁÑ¥½¹…°…½Õ¹ÐÍå¹Œ€¨¼(€…½Õ¹Ð¹¥¹¥ÑMå¹Œ¡ì(€€€½¹ÁÁ±¥•èÉ•™É•Í¡™Ñ•ÉMå¹Œ°(€€€½¹¡…¹”è€ ¤€ôøì¥˜€¡åÑ%ÍM¥¹•‘%¸ ¤¤É•¹‘•É½Õ¹Ð ¤ìô°(€ô¤ì((€€¼¼½½±”=¹”Q…À€¬É•¹‘•É•½½±”‰ÕÑÑ½¸Ý¡•¸Í¥¹•½ÕÐ¸(€Í•ÑÕÁ=¹•Q…À ¤ì(€€¼¼I•ÑÉä½¹”Ñ¡”%LÍÉ¥ÁÐ¡…Ì±½…‘•€¡¥Ð¥Ì±½…‘•Ý¥Ñ …Íå¹Œ‘•™•È¤¸(€±•Ð½¹•Q…ÁQÉ¥•Ì€ô€Àì(€½¹ÍÐ½¹•Q…Á%¹Ñ•ÉÙ…°€ôÍ•Ñ%¹Ñ•ÉÙ…°  ¤€ôøì(€€€½¹•Q…ÁQÉ¥•Ì¬¬ì(€€€¥˜€¡åÑ%ÍM¥¹•‘%¸ ¤¤ì(€€€€€±•…É%¹Ñ•ÉÙ…°¡½¹•Q…Á%¹Ñ•ÉÙ…°¤ì(€€€€€É•ÑÕÉ¸ì(€€€ô(€€€¥˜€¡åÑ=¹•Q…ÁÙ…¥±…‰±” ¤€˜˜åÑ•Ñ±¥•¹Ñ% ¤¤ì(€€€€€±•…É%¹Ñ•ÉÙ…°¡½¹•Q…Á%¹Ñ•ÉÙ…°¤ì(€€€€€Í•ÑÕÁ=¹•Q…À ¤ì(€€€ô(€€€¥˜€¡½¹•Q…ÁQÉ¥•Ì€ø€ÐÀ¤±•…É%¹Ñ•ÉÙ…°¡½¹•Q…Á%¹Ñ•ÉÙ…°¤ì(€ô°€ÈÔÀ¤ì((€€¼¼Q¡”½½±”Í•ÍÍ¥½¸±…ÍÑÌ…‰½ÕÐ€Ä¡½ÕÈ¸UÁ‘…Ñ”Ñ¡”…½Õ¹Ð…ÉÝ¡•¸¥Ð•¹‘Ì¸(€Í•Ñ%¹Ñ•ÉÙ…°  ¤€ôøì(€€€½¹ÍÐ…É€ô€ …ÐµÍ¥¹•µ¥¸œ¤ì(€€€¥˜€¡…É€˜˜€……É¹¡¥‘‘•¸€˜˜€…åÑ%ÍM¥¹•‘%¸ ¤€˜˜€……½Õ¹Ð¹Íå¹MÑ…ÑÕÌ ¤¹Íå¹¥¹œ¤É•¹‘•É½Õ¹Ð ¤ì(€ô°€ÌÀÀÀÀ¤ì((€Ý¥¹‘½Ü¹}}Í½¹½É„€ôì(€€€Á±…å•È°ÍÑ…Ñ”°…¡”°…½Õ¹Ð°(€€€åÐèì¥ÍM¥¹•‘%¸èåÑ%ÍM¥¹•‘%¸°•Ñ½Õ¹ÐèåÑ•Ñ½Õ¹Ð°±¥•¹Ñ%èåÑ•Ñ±¥•¹Ñ%°½¹¹•ÐèåÑ½¹¹•Ð°‘¥Í½¹¹•ÐèåÑ¥Í½¹¹•Ðô°(€ôì)ô()¥¹¥Ð ¤ì