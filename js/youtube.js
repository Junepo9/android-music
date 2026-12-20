/* Sonora — Google account, YouTube Music and sync.
   Uses Google sign-in (authorization code + PKCE, no server) and the official
   YouTube Data API v3. The user makes one free Google OAuth Client ID and pastes
   it in Library. Sign-in is optional. When the user signs in, Sonora also syncs
   liked songs, recently played, recommendations and settings through the hidden
   Google Drive app folder. The sign-in stays saved: a refresh token renews the
   access token without asking the user again.
*/
import { cleanText } from './api.js?v=22';
import { callbackUrl, makePkce, randomToken, runAuth } from './oauth.js?v=22';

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

export async function fetchLikedVideos(limit = 50) {
  const cookies = getEmbeddedCookies();
  const body = JSON.stringify({
    context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20261213.16.00', hl: 'en', gl: 'US' }, user: { lockedSafetyMode: false } },
    browseId: 'FEmusic_liked_videos',
  });
  const res = youtubeMusicFetch('/youtubei/v1/browse?prettyPrint=false', body);
  if (!res) return [];
  let data = null;
  try { data = JSON.parse(res); } catch { data = null; }
  if (data && (data.error || (typeof data.status === 'number' && data.status >= 400))) {
    const code = Number(data.status) || 0;
    if (code === 401 || code === 403) {
      try { setEmbeddedCookies(''); } catch { /* ignore */ }
      throw new Error('YouTube session expired. Re-link in Library.');
    }
    return [];
  }
  if (!data) return [];
  const out = [];
  const seen = new Set();

  function textOf(obj) {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    if (Array.isArray(obj.runs)) return obj.runs.map((r) => (r && r.text) || '').join('');
    if (obj.simpleText) return obj.simpleText;
    return '';
  }

  function thumbsOf(thumb) {
    const t = thumb && (thumb.musicThumbnailRenderer || thumb);
    const arr = t && t.thumbnail && t.thumbnail.thumbnails;
    if (Array.isArray(arr) && arr.length) return arr[arr.length - 1].url || null;
    const arr2 = thumb && thumb.thumbnails;
    if (Array.isArray(arr2) && arr2.length) return arr2[arr2.length - 1].url || null;
    return null;
  }

  function videoIdOf(obj) {
    if (!obj) return '';
    const nav = obj.navigationEndpoint || obj.playNavigationEndpoint ||
      (obj.overlay && obj.overlay.musicItemThumbnailOverlayRenderer && obj.overlay.musicItemThumbnailOverlayRenderer.content && obj.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer && obj.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint);
    if (nav && nav.watchEndpoint && nav.watchEndpoint.videoId) return nav.watchEndpoint.videoId;
    if (obj.playlistItemData && obj.playlistItemData.videoId) return obj.playlistItemData.videoId;
    if (obj.videoId) return obj.videoId;
    // search for watch?v= in any string
    try {
      const s = JSON.stringify(obj);
      const m = s.match(/"videoId":"([^"]+)"/);
      if (m) return m[1];
    } catch { /* ignore */ }
    return '';
  }

  function pushItem(r) {
    if (!r || out.length >= limit) return;
    const vid = videoIdOf(r);
    if (!vid) return;
    const key = 'youtube:' + vid;
    if (seen.has(key)) return;
    // title
    let title = '';
    const flex = r.flexColumns || r.columns || [];
    if (Array.isArray(flex) && flex.length) {
      const first = flex[0] && (flex[0].musicResponsiveListItemFlexColumnRenderer || flex[0]);
      title = textOf(first && first.text);
    }
    if (!title && r.title) title = textOf(r.title);
    if (!title) title = 'Untitled';
    // artist/album
    let artist = 'YouTube Music';
    let album = '';
    if (Array.isArray(flex) && flex.length > 1) {
      const second = flex[1] && (flex[1].musicResponsiveListItemFlexColumnRenderer || flex[1]);
      const joined = textOf(second && second.text);
      const parts = joined.split('•').map((s) => s.trim()).filter(Boolean);
      if (parts[0]) artist = parts[0];
      if (parts[1]) album = parts[1];
    }
    const art = thumbsOf(r.thumbnail || r);
    let dur = 0;
    if (r.fixedColumns) {
      // duration sometimes in fixedColumns
    }
    seen.add(key);
    out.push({ key, source: 'youtube', id: vid, title: cleanText(title) || 'Untitled', artist: cleanText(artist) || 'YouTube Music', album: cleanText(album), artwork: art, duration: dur, live: false });
  }

  function walk(node) {
    if (node == null || out.length >= limit) return;
    if (Array.isArray(node)) { for (const x of node) walk(x); return; }
    if (typeof node !== 'object') return;
    // If this node is a responsive list item renderer, try to extract.
    if (node.musicResponsiveListItemRenderer) { pushItem(node.musicResponsiveListItemRenderer); return; }
    if (node.musicTwoRowItemRenderer) {
      const r = node.musicTwoRowItemRenderer;
      // two-row items have title/artist in .title and .subtitle
      const vid = videoIdOf(r);
      if (vid) {
        const title = textOf(r.title) || 'Untitled';
        const artist = textOf(r.subtitle) || 'YouTube Music';
        const art = thumbsOf(r.thumbnailRenderer || r.thumbnail);
        const key = 'youtube:' + vid;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ key, source: 'youtube', id: vid, title: cleanText(title) || 'Untitled', artist: cleanText(artist) || 'YouTube Music', album: '', artwork: art, duration: 0, live: false });
        }
      }
      return;
    }
    // Recurse into all values.
    for (const k of Object.keys(node)) {
      walk(node[k]);
    }
  }

  walk(data);
  return out.slice(0, limit);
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

function parseYtmSearch(data, limit) {
  const out = [];
  const seen = new Set();
  try {
    const tabs = data && data.contents && data.contents.tabbedSearchResultsRenderer && data.contents.tabbedSearchResultsRenderer.tabs;
    const tab = tabs && tabs[0] && tabs[0].tabRenderer && tabs[0].tabRenderer.content;
    const sections = (tab && tab.sectionListRenderer && tab.sectionListRenderer.contents) || [];
    for (const sec of sections) {
      let items = [];
      if (sec && sec.musicShelfRenderer) items = sec.musicShelfRenderer.contents || [];
      else if (sec && sec.itemSectionRenderer) items = sec.itemSectionRenderer.contents || [];
      else if (sec && sec.musicCardShelfRenderer) items = sec.musicCardShelfRenderer.contents || [];
      for (const it of items) {
        const r = it && it.musicResponsiveListItemRenderer;
        if (!r) continue;
        const titleRuns = r.flexColumns && r.flexColumns[0] && r.flexColumns[0].musicResponsiveListItemFlexColumnRenderer && r.flexColumns[0].musicResponsiveListItemFlexColumnRenderer.text && r.flexColumns[0].musicResponsiveListItemFlexColumnRenderer.text.runs;
        const title = (titleRuns && titleRuns[0] && titleRuns[0].text) || 'Untitled';
        const subRuns = r.flexColumns && r.flexColumns[1] && r.flexColumns[1].musicResponsiveListItemFlexColumnRenderer && r.flexColumns[1].musicResponsiveListItemFlexColumnRenderer.text && r.flexColumns[1].musicResponsiveListItemFlexColumnRenderer.text.runs;
        let artist = 'YouTube Music';
        let album = '';
        if (subRuns) {
          const joined = subRuns.map((x) => (x && x.text) || '').join('');
          const parts = joined.split('•').map((s) => s.trim()).filter(Boolean);
          if (parts[0]) artist = parts[0];
          if (parts[1]) album = parts[1];
        }
        const thumbs = r.thumbnail && r.thumbnail.musicThumbnailRenderer && r.thumbnail.musicThumbnailRenderer.thumbnail && r.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails;
        const art = (thumbs && thumbs.length) ? thumbs[thumbs.length - 1].url : null;
        let videoId = '';
        const playNav = r.overlay && r.overlay.musicItemThumbnailOverlayRenderer && r.overlay.musicItemThumbnailOverlayRenderer.content && r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer && r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint;
        const nav = r.navigationEndpoint || playNav;
        if (nav && nav.watchEndpoint && nav.watchEndpoint.videoId) videoId = nav.watchEndpoint.videoId;
        if (!videoId && r.playlistItemData && r.playlistItemData.videoId) videoId = r.playlistItemData.videoId;
        // Only songs have a watchable videoId; skip artists/albums/playlists cards.
        if (!videoId) continue;
        const key = 'youtube:' + videoId;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, source: 'youtube', id: videoId, title: cleanYTText(title) || 'Untitled', artist: cleanYTText(artist) || 'YouTube Music', album: cleanYTText(album), artwork: art, duration: 0, live: false });
        if (out.length >= limit) return out;
      }
      if (out.length >= limit) return out;
    }
  } catch { /* ignore */ }
  return out;
}

export async function searchYouTube(query, limit = 25) {
  const q = String(query || '').trim();
  if (!q) return [];
  // Embedded (APK) path: route through native bridge, no web OAuth token needed.
  if (isEmbeddedSignedIn()) {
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
    let out = parseYtmSearch(data, limit);
    if (!out.length) {
      try { localStorage.setItem('sonora:diag:ytmkeys', JSON.stringify(Object.keys(data || {}))); } catch { /* ignore */ }
      try { window.diagLog && window.diagLog('YTM search returned 0 items; top-level keys: ' + Object.keys(data || {}).join(', ')); } catch { /* ignore */ }
    }
    // Prefer original studio tracks over covers.
    const originals = out.filter((t) => !/cover|karaoke|tribute|live|session|remix|sped up|slowed/i.test(((t.title || '') + ' ' + (t.artist || ''))));
    return (originals.length ? originals : out).slice(0, limit);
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
