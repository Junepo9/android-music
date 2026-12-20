/* Android's music — Spotify account and catalog.
   OAuth 2.0 Authorization Code + PKCE. No client secret is stored in the app.
   The Spotify plugin is a Metadata / Catalog plugin: it adds playlists, liked
   songs and search results. Audio comes from enabled Audio plugins (Audius or
   YouTube). The Spotify Web Playback SDK is not used (it does not work for free
   accounts or inside a WebView).
*/
import { cleanText } from './api.js?v=23';
import { callbackUrl, makePkce, randomToken, runAuth, canOpenExternal } from './oauth.js?v=23';

// Default Spotify Client ID. Register an app at https://developer.spotify.com/dashboard
// and paste its Client ID here. No Client ID paste UI is shipped.
const DEFAULT_CLIENT_ID = '';
const CLIENT_KEY = 'sonora:sp:client:v1';
const TOKEN_KEY = 'sonora:sp:token:v1';
const SCOPES = [
  'user-read-private',
  'user-read-email',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'user-read-recently-played',
].join(' ');
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_BASE = 'https://api.spotify.com/v1/';
let refreshing = null;

export function getClientId() {
  try {
    const stored = localStorage.getItem(CLIENT_KEY);
    if (stored) return stored;
  } catch { /* ignore */ }
  return DEFAULT_CLIENT_ID || '';
}

export function setClientId(id) {
  try {
    const clean = String(id || '').trim();
    if (clean) localStorage.setItem(CLIENT_KEY, clean);
    else localStorage.removeItem(CLIENT_KEY);
  } catch { /* ignore */ }
}

/** The redirect URL to add in the Spotify Developer Dashboard. */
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

/** True when the user is signed in to Spotify. */
function spDcFromCookie(cookie) {
  const m = String(cookie || '').match(/(?:^|;\s*)sp_dc=([^;]+)/);
  return m ? m[1].trim() : '';
}

export function isSignedIn() {
  const s = readSession();
  return !!(s && s.profile && (s.refresh_token || s.cookie || s.sp_dc || (s.access_token && Date.now() < (s.expires_at || 0))));
}

/** { id, name, email, picture } or null. */
export function getAccount() {
  const s = readSession();
  return (s && s.profile) || null;
}

export function isConnected() {
  return !!getToken();
}

export function disconnect() {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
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

async function refreshAccessToken() {
  const s = readSession();
  if (!s) return null;
  const clientId = s.client_id || getClientId();
  // OAuth refresh-token path.
  if (s.refresh_token && clientId) {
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
        throw new Error('Spotify is not reachable. Check your connection.');
      }
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok || !data || !data.access_token) {
        if (res.status === 400 || res.status === 401) {
          const cur = readSession();
          if (cur) { cur.refresh_token = ''; cur.access_token = ''; cur.expires_at = 0; writeSession(cur); }
          return null;
        }
        throw new Error('Could not renew your Spotify sign-in. Try again.');
      }
      return storeToken(data.access_token, data.expires_in, data.scope || s.scope, s.profile, data.refresh_token || s.refresh_token);
    })();
    try { return await refreshing; } finally { refreshing = null; }
  }
  // Embedded (zero-config) path: refresh using the sp_dc cookie.
  const cookie = s.cookie || s.sp_dc || spDcFromCookie(s.cookie || '');
  if (cookie) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      let raw = null;
      try {
        if (window.AndroidMusic && typeof window.AndroidMusic.spotifyGetAccessToken === 'function') {
          raw = window.AndroidMusic.spotifyGetAccessToken(cookie);
        }
      } catch { raw = null; }
      if (!raw) return null;
      let data = null;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (!data || !data.accessToken || data.isAnonymous === true) {
        if (data && (data.status === 401 || data.status === 403)) {
          const cur = readSession();
          if (cur) { cur.access_token = ''; cur.expires_at = 0; cur.cookie = ''; cur.sp_dc = ''; writeSession(cur); }
        }
        return null;
      }
      const expiresAt = Number(data.expirationTimestampMs || data.expiresAt || 0);
      const expiresIn = expiresAt > Date.now()
        ? Math.max(60, Math.round((expiresAt - Date.now()) / 1000))
        : 3600;
      const nextClientId = data.clientId ? String(data.clientId) : (s.client_id || '');
      const rec = storeToken(data.accessToken, expiresIn, SCOPES, s.profile, '');
      if (nextClientId) rec.client_id = nextClientId;
      rec.cookie = cookie;
      rec.sp_dc = data.sp_dc ? String(data.sp_dc) : spDcFromCookie(cookie);
      if (expiresAt > 0) rec.expires_at = expiresAt;
      writeSession(rec);
      return rec;
    })();
    try { return await refreshing; } finally { refreshing = null; }
  }
  return null;
}

/** Get a valid access token, renewing it when needed. */
export async function ensureToken() {
  const valid = getToken();
  if (valid) return valid;
  if (!isSignedIn()) return null;
  try { return await refreshAccessToken(); } catch { return null; }
}

async function fetchProfile(accessToken) {
  try {
    const res = await fetch(API_BASE + 'me', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.id) return null;
    return {
      id: String(data.id || ''),
      name: String(data.display_name || data.id || ''),
      email: String(data.email || ''),
      picture: (Array.isArray(data.images) && data.images[0] && data.images[0].url) || '',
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
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
      }).toString(),
    });
  } catch {
    throw new Error('Spotify is not reachable. Check your connection.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || !data.access_token) {
    const desc = (data && (data.error_description || data.error)) || ('error ' + res.status);
    throw new Error('Spotify sign-in failed: ' + desc);
  }
  return data;
}

/** Sign in with Spotify (PKCE). Keeps the session with a refresh token. */
export async function connect() {
  const clientId = getClientId();
  if (!clientId) throw new Error('Add your Spotify Client ID first.');
  const redirect = redirectUri();
  let pkce;
  try { pkce = await makePkce(); } catch { throw new Error('Sign-in could not be checked. Try again.'); }
  // In the APK the callback page redirects to the androidmusic:// deep link only
  // when the state carries "-apk-". Keep it for system-browser (APK) flows.
  const apk = (typeof canOpenExternal === 'function') ? canOpenExternal() : false;
  const state = 'sonora-spotify-' + (apk ? 'apk-' : '') + randomToken(12);
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    show_dialog: 'false',
  });
  const res = await runAuth({
    url: AUTH_URL + '?' + params.toString(),
    state,
    redirect,
    timeoutMs: 180000,
    popupName: 'sonora-spotify-auth',
    embedded: false,
    provider: 'spotify',
  });
  const data = await exchangeCode(res.code, pkce.verifier, redirect);
  const profile = await fetchProfile(data.access_token);
  if (!profile) throw new Error('Could not read your Spotify profile. Try again.');
  return storeToken(data.access_token, data.expires_in, data.scope || SCOPES, profile, data.refresh_token || '');
}

/** Sign in from an embedded-browser extracted access token (no Client ID needed). */
export async function signInWithToken(payload) {
  const accessToken = (typeof payload === 'string')
    ? payload.trim()
    : String((payload && (payload.accessToken || payload.token)) || '').trim();
  if (!accessToken) throw new Error('Spotify did not return a token. Try again.');
  const clientId = (payload && (payload.clientId || payload.client_id)) ? String(payload.clientId || payload.client_id).trim() : '';
  const clientToken = (payload && (payload.clientToken || payload.client_token)) ? String(payload.clientToken || payload.client_token).trim() : '';
  const cookie = (payload && (payload.cookies || payload.cookie)) ? String(payload.cookies || payload.cookie) : '';
  const spDc = (payload && payload.sp_dc) ? String(payload.sp_dc).trim() : spDcFromCookie(cookie);
  const expiresAt = (payload && (payload.expiresAt || payload.expires_at)) ? Number(payload.expiresAt || payload.expires_at) : 0;
  const expiresIn = expiresAt > Date.now()
    ? Math.max(60, Math.round((expiresAt - Date.now()) / 1000))
    : 3600;
  let profile = null;
  if (payload && typeof payload === 'object' && (payload.profileId || payload.profileName || payload.profileEmail)) {
    const id = String(payload.profileId || '').trim();
    if (id) {
      profile = {
        id,
        name: String(payload.profileName || id),
        email: String(payload.profileEmail || ''),
        picture: String(payload.profileImage || ''),
      };
    }
  }
  if (!profile) profile = await fetchProfile(accessToken);
  if (!profile || !profile.id) throw new Error('Could not read your Spotify profile (HTTP status check failed). Try again.');
  const rec = storeToken(accessToken, expiresIn, SCOPES, profile, '');
  if (clientId) rec.client_id = clientId;
  if (clientToken) rec.client_token = clientToken;
  if (cookie) rec.cookie = cookie;
  if (spDc) rec.sp_dc = spDc;
  if (expiresAt > 0) rec.expires_at = expiresAt;
  writeSession(rec);
  return rec;
}

/* ---------- Web API ---------- */

async function apiGet(path, params) {
  const token = await ensureToken();
  if (!token) throw new Error('Sign in with Spotify first.');
  const url = API_BASE + path + (params ? '?' + new URLSearchParams(params).toString() : '');
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/json' } });
  } catch {
    throw new Error('Spotify is not reachable. Check your connection.');
  }
  if (res.status === 401) {
    const cur = readSession();
    if (cur) { cur.access_token = ''; cur.expires_at = 0; writeSession(cur); }
    const next = await ensureToken();
    if (next) {
      try {
        res = await fetch(url, { headers: { Authorization: 'Bearer ' + next.access_token, Accept: 'application/json' } });
      } catch { throw new Error('Spotify is not reachable. Check your connection.'); }
    }
  }
  if (res.status === 401) throw new Error('Your Spotify sign-in ended. Sign in again.');
  if (!res.ok) {
    let msg = 'Spotify request failed (' + res.status + ').';
    try {
      const data = await res.json();
      if (data && data.error && data.error.message) msg = String(data.error.message);
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}

function spotifyTrack(t) {
  if (!t || !t.id) return null;
  const artists = (Array.isArray(t.artists) ? t.artists : []).map((a) => a && a.name).filter(Boolean).join(', ');
  const images = (t.album && Array.isArray(t.album.images)) ? t.album.images : [];
  const art = images.find((i) => i && i.url) || null;
  const album = (t.album && t.album.name) || '';
  return {
    key: 'spotify:' + t.id,
    source: 'spotify',
    id: String(t.id),
    title: cleanText(t.name) || 'Untitled',
    artist: cleanText(artists) || 'Unknown artist',
    album: cleanText(album),
    artwork: art ? art.url : null,
    duration: t.duration_ms ? Math.round(t.duration_ms / 1000) : 0,
    live: false,
  };
}

/** Search Spotify tracks. */
export async function searchTracks(query, limit = 10) {
  const q = String(query || '').trim();
  if (!q) return [];
  const data = await apiGet('search', { q, type: 'track', limit: String(limit) });
  const items = (data && data.tracks && Array.isArray(data.tracks.items)) ? data.tracks.items : [];
  return items.map(spotifyTrack).filter(Boolean);
}

/** The user's Spotify playlists. */
export async function savedPlaylists() {
  const data = await apiGet('me/playlists', { limit: '25' });
  return (data && Array.isArray(data.items) ? data.items : []).map((p) => {
    const images = (p.images && Array.isArray(p.images)) ? p.images : [];
    const art = images.find((i) => i && i.url) || null;
    return {
      id: p.id,
      title: cleanText(p.name) || 'Playlist',
      count: Number(p.tracks && p.tracks.total) || 0,
      artwork: art ? art.url : null,
    };
  }).filter((p) => p.id);
}

/** Tracks of a playlist. Use 'liked' for the user's liked songs. */
export async function playlistTracks(playlistId, limit = 50) {
  let data;
  if (playlistId === 'liked') {
    data = await apiGet('me/tracks', { limit: String(limit) });
  } else {
    data = await apiGet('playlists/' + encodeURIComponent(String(playlistId)) + '/tracks', { limit: String(limit) });
  }
  const items = (data && Array.isArray(data.items) ? data.items : []);
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const t = spotifyTrack(item && (item.track || item));
    if (!t || seen.has(t.key)) continue;
    seen.add(t.key);
    out.push(t);
  }
  return out;
}
