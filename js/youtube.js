/* Sonora — Google account, YouTube Music and sync.
   Uses Google sign-in (authorization code + PKCE, no server) and the official
   YouTube Data API v3. The user makes one free Google OAuth Client ID and pastes
   it in Library. Sign-in is optional. When the user signs in, Sonora also syncs
   liked songs, recently played, recommendations and settings through the hidden
   Google Drive app folder. The sign-in stays saved: a refresh token renews the
   access token without asking the user again.
*/
import { cleanText } from './api.js?v=23';
import { callbackUrl, makePkce, randomToken, runAuth } from './oauth.js?v=23';

const CLIENT_KEY = 'sonora:yt:client:v1';
const TOKEN_KEY = 'sonora:yt:token:v1';
const SYNC_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/youtube.readonly',
  SYNC_SCOPE,
].join(' ');
const API_BASE = 'https://www.googleapis.com/youtube/v3/';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
let refreshing = null;

export function getClientId() {
  try { return localStorage.getItem(CLIENT_KEY) || ''; } catch { return ''; }
}

export function setClientId(id) {
  try {
    const clean = String(id || '').trim();
    if (clean) localStorage.setItem(CLIENT_KEY, clean);
    else localStorage.removeItem(CLIENT_KEY);
  } catch { /* ignore */ }
  resetGIS();
}

/** The redirect URL Google must allow. It is the OAuth callback page of this app. */
export function redirectUri() {
  return callbackUrl();
}

function readSession() {
  try {
    const raw = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch { return null; }
}

function writeSession(rec) {
  try { localStorage.setItem(TOKEN_KEY, JSON.stringify(rec)); } catch { /* ignore */ }
}

/** The stored session if its access token is still valid, else null. */
export function getToken() {
  const raw = readSession();
  if (!raw || !raw.access_token) return null;
  if (!raw.expires_at || Date.now() >= raw.expires_at - 30000) return null;
  return raw;
}

function hasScope(token, scope) {
  if (!token || typeof token.scope !== 'string' || !token.scope) return true; // old token: no scope list
  return token.scope.split(/\s+/).includes(scope);
}
/** True when the user is signed in and can use YouTube Music and sync. */
export function isSignedIn() {
  if (isEmbeddedSignedIn()) return true;
  const s = readSession();
  return !!(s && s.profile && hasScope(s, SYNC_SCOPE));
}

/** The Google profile stored at sign-in: { email, name, picture }, or null. */
export function getAccount() {
  const s = readSession();
  return (s && s.profile) || null;
}

/** True when a YouTube access token is usable right now. */
export function isConnected() {
  return !!getToken();
}

export function disconnect() {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  try { localStorage.removeItem('sonora:yt:cookies:v1'); } catch { /* ignore */ }
}

const COOKIE_KEY = 'sonora:yt:cookies:v1';
export function setEmbeddedCookies(cookies) {
  try {
    if (cookies) localStorage.setItem(COOKIE_KEY, String(cookies));
    else localStorage.removeItem(COOKIE_KEY);
  } catch { /* ignore */ }
  try {
    if (window.AndroidMusic && typeof window.AndroidMusic.setYouTubeCookies === 'function') {
      window.AndroidMusic.setYouTubeCookies(cookies || '');
    }
  } catch { /* ignore */ }
}
export function getEmbeddedCookies() {
  try { return localStorage.getItem(COOKIE_KEY) || ''; } catch { return ''; }
}
export function isEmbeddedSignedIn() {
  try { return !!localStorage.getItem(COOKIE_KEY); } catch { return false; }
}

export function youtubeMusicFetch(path, bodyJson) {
  try {
    if (window.AndroidMusic && typeof window.AndroidMusic.youtubeMusicFetch === 'function') {
      return window.AndroidMusic.youtubeMusicFetch(String(path || ''), String(bodyJson || ''));
    }
  } catch { /* ignore */ }
  // PWA fallback: direct fetch (may be blocked by CORS).
  return null;
}

function sapisidFromCookies(cookies) {
  const m = String(cookies || '').match(/(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID|__Secure-1PAPISID)=([^;]+)/);
  return m ? m[1].trim() : '';
}

export async function validateSession(cookies) {
  const c = cookies || getEmbeddedCookies();
  if (!c) return false;
  // Use the native bridge to avoid CORS.
  let res = null;
  try {
    const body = JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20261213.16.00', hl: 'en', gl: 'US' }, user: { lockedSafetyMode: false } } });
    res = youtubeMusicFetch('/youtubei/v1/account/account_menu?prettyPrint=false', body);
  } catch { res = null; }
  if (res) {
    try {
      const data = JSON.parse(res);
      if (data && !data.error) return true;
    } catch { /* fall through */ }
    // If native returned an HTTP error string, fail.
    if (typeof res === 'string' && /40[13]/.test(res)) return false;
  }
  // Fallback: if no bridge, accept cookies presence (PWA).
  if (!window.AndroidMusic) return !!c;
  return false;
}

/* ---------- YouTube Music generic renderer parser ---------- */

function ytmText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => (r && r.text) || '').join('');
  if (obj.simpleText) return obj.simpleText;
  if (obj.content) return ytmText(obj.content);
  return '';
}

function ytmThumb(obj) {
  if (!obj) return null;
  const candidates = [
    obj.thumbnail, obj.thumbnailRenderer, obj.thumbnailDetails,
    obj.musicThumbnailRenderer && obj.musicThumbnailRenderer.thumbnail,
    obj.musicThumbnailRenderer && obj.musicThumbnailRenderer.thumbnailDetails,
  ];
  for (const c of candidates) {
    const arr = c && c.thumbnails;
    if (Array.isArray(arr) && arr.length) return arr[arr.length - 1].url || null;
  }
  const direct = obj.thumbnails;
  if (Array.isArray(direct) && direct.length) return direct[direct.length - 1].url || null;
  return null;
}

function ytmVideoId(obj) {
  if (!obj) return '';
  const overlay = obj.overlay && obj.overlay.musicItemThumbnailOverlayRenderer && obj.overlay.musicItemThumbnailOverlayRenderer.content;
  const nav = obj.navigationEndpoint || obj.playNavigationEndpoint ||
    (overlay && overlay.musicPlayButtonRenderer && overlay.musicPlayButtonRenderer.playNavigationEndpoint) ||
    (obj.title && obj.title.runs && obj.title.runs[0] && obj.title.runs[0].navigationEndpoint) ||
    (obj.subtitle && obj.subtitle.runs && obj.subtitle.runs[0] && obj.subtitle.runs[0].navigationEndpoint);
  if (nav) {
    if (nav.watchEndpoint && nav.watchEndpoint.videoId) return nav.watchEndpoint.videoId;
    if (nav.watchPlaylistEndpoint) return '';
    if (nav.browseEndpoint) return '';
  }
  if (obj.playlistItemData && obj.playlistItemData.videoId) return obj.playlistItemData.videoId;
  if (obj.videoId) return String(obj.videoId);
  try {
    const s = JSON.stringify(obj);
    const m = s.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (m) return m[1];
  } catch { /* ignore */ }
  return '';
}

function ytmDuration(text) {
  const m = String(text || '').match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
  if (!m) return 0;
  return m[3] ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) : (Number(m[1]) * 60 + Number(m[2]));
}

function ytmFlexText(r, idx) {
  const flex = r && (r.flexColumns || r.columns);
  const col = Array.isArray(flex) ? flex[idx] : null;
  const inner = col && (col.musicResponsiveListItemFlexColumnRenderer || col);
  return ytmText(inner && inner.text);
}

function ytmFixedText(r) {
  const fixed = r && r.fixedColumns;
  if (!Array.isArray(fixed)) return '';
  return fixed.map((c) => ytmText(c && (c.musicResponsiveListItemFixedColumnRenderer || c) && (c.musicResponsiveListItemFixedColumnRenderer || c).text)).join(' ');
}

function ytmMakeTrack(vid, title, artist, album, artwork, duration) {
  return {
    key: 'youtube:' + vid, source: 'youtube', id: vid,
    title: cleanText(title) || 'Untitled',
    artist: cleanText(artist) || 'YouTube Music',
    album: cleanText(album), artwork: artwork || null,
    duration: Number(duration) || 0, live: false, via: 'YouTube Music',
  };
}

/** Walk every nested YouTube Music renderer and pull out playable songs. */
function parseYtmItems(data, limit = 50) {
  const out = [];
  const seen = new Set();
  const push = (t) => {
    if (!t || !t.id || seen.has(t.key) || out.length >= limit) return;
    seen.add(t.key);
    out.push(t);
  };
  function walk(node) {
    if (node == null || out.length >= limit) return;
    if (Array.isArray(node)) { for (const x of node) { if (out.length >= limit) break; walk(x); } return; }
    if (typeof node !== 'object') return;
    if (node.musicResponsiveListItemRenderer) {
      const r = node.musicResponsiveListItemRenderer;
      const vid = ytmVideoId(r);
      if (vid) {
        const title = ytmFlexText(r, 0) || ytmText(r.title) || 'Untitled';
        let sub = ytmFlexText(r, 1) || ytmText(r.subtitle) || '';
        const fixed = ytmFixedText(r);
        const dur = ytmDuration(fixed) || ytmDuration(sub) || ytmDuration(ytmText(r.title));
        const parts = sub.split('•').map((s) => s.trim()).filter(Boolean);
        const artist = parts[0] || 'YouTube Music';
        const album = parts[1] || '';
        push(ytmMakeTrack(vid, title, artist, album, ytmThumb(r), dur));
      }
      return;
    }
    if (node.musicTwoRowItemRenderer) {
      const r = node.musicTwoRowItemRenderer;
      const vid = ytmVideoId(r);
      if (vid) {
        const title = ytmText(r.title) || 'Untitled';
        const sub = ytmText(r.subtitle) || '';
        const parts = sub.split('•').map((s) => s.trim()).filter(Boolean);
        const artist = parts[0] || sub || 'YouTube Music';
        push(ytmMakeTrack(vid, title, artist, parts[1] || '', ytmThumb(r), ytmDuration(sub)));
      }
      return;
    }
    if (node.musicCardShelfRenderer) {
      const r = node.musicCardShelfRenderer;
      const vid = ytmVideoId(r);
      if (vid) {
        const title = ytmText(r.title) || 'Untitled';
        const sub = ytmText(r.subtitle) || '';
        const parts = sub.split('•').map((s) => s.trim()).filter(Boolean);
        push(ytmMakeTrack(vid, title, parts[0] || sub || 'YouTube Music', parts[1] || '', ytmThumb(r), ytmDuration(sub)));
      }
      // The card shelf also holds the related tracks below the top result.
      if (Array.isArray(r.contents)) { for (const x of r.contents) walk(x); }
      return;
    }
    if (node.playlistVideoRenderer) {
      const r = node.playlistVideoRenderer;
      const vid = r.videoId || '';
      if (vid) {
        const title = ytmText(r.title) || 'Untitled';
        const artist = ytmText(r.shortBylineText) || ytmText(r.ownerText) || 'YouTube Music';
        push(ytmMakeTrack(vid, title, artist, '', ytmThumb(r), ytmDuration(ytmText(r.lengthText))));
      }
      return;
    }
    if (node.videoRenderer) {
      const r = node.videoRenderer;
      const vid = r.videoId || '';
      if (vid) {
        const title = ytmText(r.title) || 'Untitled';
        const artist = ytmText(r.ownerText) || ytmText(r.shortBylineText) || 'YouTube Music';
        push(ytmMakeTrack(vid, title, artist, '', ytmThumb(r), ytmDuration(ytmText(r.lengthText))));
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (out.length >= limit) break;
      walk(node[k]);
    }
  }
  walk(data);
  return out;
}

export async function fetchLikedVideos(limit = 50) {
  const cookies = getEmbeddedCookies();
  if (!cookies && !window.AndroidMusic) return [];
  const browseIds = ['FEmusic_liked_videos', 'VLLM', 'LM'];
  let sawAuthError = false;
  let lastKeys = '';
  for (const browseId of browseIds) {
    const body = JSON.stringify({
      context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20261213.16.00', hl: 'en', gl: 'US' }, user: { lockedSafetyMode: false } },
      browseId,
    });
    const res = youtubeMusicFetch('/youtubei/v1/browse?prettyPrint=false', body);
    if (!res) continue;
    let data = null;
    try { data = JSON.parse(res); } catch { data = null; }
    if (!data) continue;
    if (data.error || (typeof data.status === 'number' && data.status >= 400)) {
      const code = Number(data.status) || 0;
      if (code === 401 || code === 403) sawAuthError = true;
      continue;
    }
    const items = parseYtmItems(data, limit);
    lastKeys = Object.keys(data || {}).join(', ');
    if (items.length) {
      try { localStorage.setItem('sonora:diag:ytmliked', String(items.length)); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('YTM liked music (' + browseId + '): ' + items.length + ' songs'); } catch { /* ignore */ }
      return items.slice(0, limit);
    }
  }
  try { localStorage.setItem('sonora:diag:ytmliked', '0'); } catch { /* ignore */ }
  try {
    const msg = 'YTM liked music returned 0 items' + (lastKeys ? '; top-level keys: ' + lastKeys : '');
    localStorage.setItem('sonora:diag:ytmkeys', lastKeys);
    if (window.diagLog) window.diagLog(msg);
  } catch { /* ignore */ }
  if (sawAuthError) {
    try { setEmbeddedCookies(''); } catch { /* ignore */ }
    throw new Error('YouTube session expired. Re-link in Library.');
  }
  return [];
}

function storeToken(accessToken, expiresIn, scope, profile, refreshToken) {
  const old = readSession();
  const rec = {
    access_token: accessToken,
    expires_at: Date.now() + (Number(expiresIn) || 3600) * 1000,
    scope: String(scope || ''),
    profile: profile || (old && old.profile) || null,
    refresh_token: refreshToken || (old && old.refresh_token) || '',
  };
  writeSession(rec);
  return rec;
}

/** Use the saved refresh token to get a new access token. Keeps the sign-in alive. */
async function refreshAccessToken() {
  const s = readSession();
  if (!s || !s.refresh_token) return null;
  const clientId = getClientId();
  if (!clientId) return null;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let res;
    try {
      res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          grant_type: 'refresh_token',
          refresh_token: s.refresh_token,
        }).toString(),
      });
    } catch {
      throw new Error('Google is not reachable. Check your connection.');
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || !data || !data.access_token) {
      // invalid_grant: the refresh token is dead. Keep the profile, ask for sign-in again.
      const code = data && data.error;
      if (code === 'invalid_grant' || res.status === 400 || res.status === 401) {
        const cur = readSession();
        if (cur) { cur.refresh_token = ''; cur.access_token = ''; cur.expires_at = 0; writeSession(cur); }
        return null;
      }
      throw new Error('Could not renew your Google sign-in. Try again.');
    }
    return storeToken(data.access_token, data.expires_in, data.scope || s.scope, s.profile, data.refresh_token || s.refresh_token);
  })();
  try { return await refreshing; } finally { refreshing = null; }
}

/** Get a valid access token, renewing it with the refresh token when needed. */
export async function ensureToken() {
  const valid = getToken();
  if (valid) return valid;
  if (!isSignedIn()) return null;
  try { return await refreshAccessToken(); } catch { return null; }
}

async function fetchProfile(accessToken) {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || (!data.email && !data.name)) return null;
    return {
      email: String(data.email || ''),
      name: String(data.name || data.given_name || ''),
      picture: String(data.picture || ''),
    };
  } catch { return null; }
}

async function exchangeCode(code, verifier, redirect) {
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: getClientId(),
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirect,
      }).toString(),
    });
  } catch {
    throw new Error('Google is not reachable. Check your connection.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || !data.access_token) {
    const desc = (data && (data.error_description || data.error)) || ('error ' + res.status);
    throw new Error('Google sign-in failed: ' + desc);
  }
  return data;
}

/** Open the Google sign-in page. Uses PKCE so the sign-in can stay saved.
 *  Website: popup window. APK: system browser, then the androidmusic:// deep link. */
export async function connect(loginHint = '') {
  const hint = typeof loginHint === 'string' ? loginHint.trim() : (loginHint && loginHint.email ? String(loginHint.email).trim() : '');
  const clientId = getClientId();
  if (!clientId) throw new Error('Add your Google Client ID first.');
  const redirect = redirectUri();
  const state = 'sonora-google-' + randomToken(12);
  let pkce = null;
  try { pkce = await makePkce(); } catch { pkce = null; }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: pkce ? 'code' : 'token',
    scope: SCOPES,
    include_granted_scopes: 'true',
    state,
    prompt: hint ? 'consent' : 'select_account consent',
  });
  if (hint) params.set('login_hint', hint);
  if (pkce) {
    params.set('access_type', 'offline');
    params.set('code_challenge', pkce.challenge);
    params.set('code_challenge_method', 'S256');
  }
  const res = await runAuth({
    url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString(),
    state,
    redirect,
    timeoutMs: 120000,
    popupName: 'sonora-google',
  });
  let token = '';
  let expiresIn = 0;
  let scope = SCOPES;
  let refresh = '';
  if (res.code) {
    if (!pkce) throw new Error('Sign-in could not be checked. Try again.');
    const data = await exchangeCode(res.code, pkce.verifier, redirect);
    token = data.access_token;
    expiresIn = data.expires_in;
    scope = data.scope || SCOPES;
    refresh = data.refresh_token || '';
  }
  if (!token) throw new Error('Google did not return a token.');
  // Read the profile so the account card can show the name and email.
  const profile = await fetchProfile(token);
  if (!profile) throw new Error('Could not read your Google profile. Try again.');
  return storeToken(token, expiresIn, scope, profile, refresh);
}

/* ---------- API ---------- */

async function ytGet(path, params) {
  const token = await ensureToken();
  if (!token) throw new Error('Sign in with Google first.');
  const url = API_BASE + path + '?' + new URLSearchParams(params).toString();
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/json' } });
  } catch {
    throw new Error('YouTube is not reachable. Check your connection.');
  }
  if (res.status === 401) {
    // Access token expired early: keep the saved sign-in and refresh on the next call.
    const cur = readSession();
    if (cur) { cur.access_token = ''; cur.expires_at = 0; writeSession(cur); }
    const next = await ensureToken();
    if (next) return ytGetOnce(path, params, next);
    throw new Error('Your Google sign-in ended. Sign in again.');
  }
  return parseYT(res);
}

async function ytGetOnce(path, params, token) {
  const url = API_BASE + path + '?' + new URLSearchParams(params).toString();
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/json' } });
  } catch {
    throw new Error('YouTube is not reachable. Check your connection.');
  }
  return parseYT(res);
}

async function parseYT(res) {
  if (res.status === 401) throw new Error('Your Google sign-in ended. Sign in again.');
  if (!res.ok) {
    let msg = 'YouTube request failed (' + res.status + ').';
    try {
      const data = await res.json();
      if (data && data.error && data.error.message) msg = String(data.error.message);
    } catch { /* ignore */ }
    if (res.status === 403 && /quota|limit/i.test(msg)) msg = 'The YouTube daily limit is reached. Try again tomorrow.';
    if (res.status === 403 && /not been used|disabled|not enabled/i.test(msg)) msg = 'Enable YouTube Data API v3 for your Google project.';
    throw new Error(msg);
  }
  return res.json();
}

function parseISODuration(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(String(s || ''));
  if (!m) return 0;
  return (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + Math.round(Number(m[4]) || 0);
}

function ytTrack(snippet, id) {
  const th = (snippet && snippet.thumbnails) || {};
  const art = th.medium || th.high || th.default || {};
  let title = cleanText((snippet && snippet.title) || 'YouTube video') || 'YouTube video';
  title = title.replace(/\s*-\s*Video$/i, '').trim() || title;
  let artist = cleanText((snippet && (snippet.videoOwnerChannelTitle || snippet.channelTitle)) || 'YouTube');
  if (!artist || /^video$/i.test(artist)) artist = cleanText((snippet && snippet.channelTitle) || 'YouTube');
  if (/^video$/i.test(artist)) artist = 'YouTube';
  return {
    key: 'youtube:' + id,
    source: 'youtube',
    id,
    title,
    artist,
    artwork: art.url || null,
    duration: 0,
    live: false,
  };
}

async function addDurations(tracks) {
  if (!tracks.length) return tracks;
  const ids = tracks.map((t) => t.id).filter(Boolean);
  const durations = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const data = await ytGet('videos', { part: 'contentDetails', id: ids.slice(i, i + 50).join(',') });
      for (const item of data.items || []) {
        durations.set(item.id, parseISODuration(item.contentDetails && item.contentDetails.duration));
      }
    } catch { /* durations are optional */ }
  }
  for (const t of tracks) t.duration = durations.get(t.id) || 0;
  return tracks;
}

/** Popular music on YouTube Music for a country (the chart=mostPopular list in Music). */
export async function popularYouTube({ limit = 20, regionCode = 'US' } = {}) {
  const data = await ytGet('videos', {
    part: 'snippet,contentDetails',
    chart: 'mostPopular',
    videoCategoryId: '10', // Music
    regionCode: String(regionCode || 'US'),
    maxResults: String(limit),
  });
  const tracks = [];
  for (const item of data.items || []) {
    const id = item && item.id;
    const snippet = item && item.snippet;
    if (!id || !snippet) continue;
    if (/^(Deleted video|Private video)$/i.test(snippet.title || '')) continue;
    const t = ytTrack(snippet, id);
    t.duration = parseISODuration(item.contentDetails && item.contentDetails.duration);
    tracks.push(t);
  }
  return tracks;
}

/** Search YouTube Music videos. */
/* ---------- Google One Tap / Sign in with Google (GIS) ---------- */

let gisInitialized = false;
let gisCredentialCallback = null;

/** True when the Google Identity Services (GIS) library is loaded. */
export function oneTapAvailable() {
  return typeof window !== 'undefined' && !!window.google && !!window.google.accounts && !!window.google.accounts.id;
}

/** Initialise GIS once with the saved Client ID. Returns true on success. */
function ensureGISInit(onCredential) {
  if (!oneTapAvailable()) return false;
  const clientId = getClientId();
  if (!clientId) return false;
  gisCredentialCallback = typeof onCredential === 'function' ? onCredential : gisCredentialCallback;
  if (gisInitialized) return true;
  try {
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: (resp) => {
        if (resp && typeof resp.credential === 'string' && typeof gisCredentialCallback === 'function') {
          gisCredentialCallback(resp.credential, resp);
        }
      },
      auto_select: true,
      cancel_on_tap_outside: false,
      context: 'signin',
      itp_support: true,
    });
    gisInitialized = true;
    return true;
  } catch {
    return false;
  }
}

/** Reset the GIS init flag (call after the Client ID changes). */
export function resetGIS() {
  gisInitialized = false;
  gisCredentialCallback = null;
}

/** Show the Google One Tap prompt. onCredential gets the JWT credential string. */
export function startOneTap(onCredential, onStatus) {
  if (!ensureGISInit(onCredential)) return false;
  try {
    window.google.accounts.id.prompt((notification) => {
      if (typeof onStatus === 'function') onStatus(notification);
    });
    return true;
  } catch {
    return false;
  }
}

/** Render a "Sign in with Google" button into the given element. */
export function renderGoogleButton(container, onCredential) {
  if (!container || !ensureGISInit(onCredential)) return false;
  try {
    container.replaceChildren ? container.replaceChildren() : (container.innerHTML = '');
    window.google.accounts.id.renderButton(container, {
      theme: 'outline',
      size: 'large',
      type: 'standard',
      shape: 'rectangular',
      text: 'signin_with',
      logo_alignment: 'left',
      width: 280,
    });
    return true;
  } catch {
    return false;
  }
}

/** Stop automatic sign-in on the next page load (call on sign-out). */
export function disableAutoSelect() {
  if (!oneTapAvailable()) return;
  try { window.google.accounts.id.disableAutoSelect(); } catch { /* ignore */ }
}

/** Decode a Google JWT ID token into a plain object (no signature check; GIS already verified delivery). */
export function decodeCredential(credential) {
  try {
    const parts = String(credential).split('.');
    if (parts.length < 2) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(atob(b64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
    const data = JSON.parse(json);
    return {
      sub: String(data.sub || ''),
      email: String(data.email || ''),
      name: String(data.name || data.given_name || ''),
      picture: String(data.picture || ''),
    };
  } catch { return null; }
}

function cleanYTText(s) { return cleanText(s) || ''; }

/** Search YouTube Music with the Songs filter (FILTER_SONG) through the native bridge. */
export async function searchYouTubeMusic(query, limit = 25) {
  const q = String(query || '').trim();
  if (!q) return [];
  if (!isEmbeddedSignedIn()) return [];
  const body = JSON.stringify({
    context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20261213.16.00', hl: 'en', gl: 'US' }, user: { lockedSafetyMode: false } },
    query: q,
    params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D',
  });
  const res = youtubeMusicFetch('/youtubei/v1/search?prettyPrint=false', body);
  if (!res) throw new Error('Sign in with Google first.');
  let data = null;
  try { data = JSON.parse(res); } catch { throw new Error('Search failed.'); }
  if (data && (data.error || (typeof data.status === 'number' && data.status >= 400))) {
    const code = Number(data.status) || 0;
    if (code === 401 || code === 403) {
      try { setEmbeddedCookies(''); } catch { /* ignore */ }
      throw new Error('YouTube session expired. Re-link in Library.');
    }
    throw new Error((data.error && (data.error.message || data.error)) || 'Search failed.');
  }
  const out = parseYtmItems(data, Math.max(limit * 2, 25));
  if (!out.length) {
    try { localStorage.setItem('sonora:diag:ytmkeys', JSON.stringify(Object.keys(data || {}))); } catch { /* ignore */ }
    try { window.diagLog && window.diagLog('YTM search returned 0 items; top-level keys: ' + Object.keys(data || {}).join(', ')); } catch { /* ignore */ }
  }
  return out.slice(0, limit);
}

export async function searchYouTube(query, limit = 25) {
  const q = String(query || '').trim();
  if (!q) return [];
  // Embedded (APK) path: route through native bridge, no web OAuth token needed.
  if (isEmbeddedSignedIn()) {
    return searchYouTubeMusic(q, limit);
  }
  const data = await ytGet('search', {
    part: 'snippet',
    q,
    type: 'video',
    videoCategoryId: '10', // Music
    maxResults: String(limit),
    safeSearch: 'none',
  });
  const tracks = [];
  for (const item of data.items || []) {
    const id = item && item.id && item.id.videoId;
    const snippet = item && item.snippet;
    if (!id || !snippet) continue;
    if (/^(Deleted video|Private video)$/i.test(snippet.title || '')) continue;
    tracks.push(ytTrack(snippet, id));
  }
  return addDurations(tracks);
}

/** The user's own YouTube playlists. */
export async function savedPlaylists() {
  if (isEmbeddedSignedIn() && !getToken()) return [];
  const data = await ytGet('playlists', { part: 'snippet,contentDetails', mine: 'true', maxResults: '25' });
  return (data.items || []).map((p) => {
    const th = (p.snippet && p.snippet.thumbnails) || {};
    const art = th.medium || th.high || th.default || {};
    return {
      id: p.id,
      title: cleanText(p.snippet && p.snippet.title) || 'Playlist',
      count: Number(p.contentDetails && p.contentDetails.itemCount) || 0,
      artwork: art.url || null,
    };
  }).filter((p) => p.id);
}

/** Tracks of a playlist. Use 'LL' for the user's liked music. */
export async function playlistTracks(playlistId, limit = 50) {
  if (isEmbeddedSignedIn() && String(playlistId) === 'LL') {
    try {
      const liked = await fetchLikedVideos(limit);
      if (liked && liked.length) return liked;
    } catch { /* fall through */ }
    return [];
  }
  const data = await ytGet('playlistItems', {
    part: 'snippet,contentDetails',
    playlistId: String(playlistId),
    maxResults: String(limit),
  });
  const tracks = [];
  const seen = new Set();
  for (const item of data.items || []) {
    const snippet = item && item.snippet;
    const id = snippet && snippet.resourceId && snippet.resourceId.videoId;
    if (!id || seen.has(id)) continue;
    if (/^(Deleted video|Private video)$/i.test(snippet.title || '')) continue;
    seen.add(id);
    tracks.push(ytTrack(snippet, id));
  }
  return addDurations(tracks);
}
