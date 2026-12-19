/* Sonora â€” Google account, YouTube Music and sync.
   Uses Google sign-in (authorization code + PKCE, no server) and the official
   YouTube Data API v3. The user makes one free Google OAuth Client ID and pastes
   it in Library. Sign-in is optional. When the user signs in, Sonora also syncs
   liked songs, recently played, recommendations and settings through the hidden
   Google Drive app folder. The sign-in stays saved: a refresh token renews the
   access token without asking the user again.
*/
import { cleanText } from './api.js';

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

/** The redirect URL Google must allow. It is the folder this app runs in. */
export function redirectUri() {
  try { return new URL('./', location.href).href; } catch { return location.origin + '/'; }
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
    return storeToken(data.access_token, data.expires_in, data.scope || s.scope, s.profile, data.refresh_token ||'s.refresh_token);
  })();
  try { return await refreshing; } finally { refreshing = null; }
}

/** Get a valid access token, renewing it with the refresh token when neeÖX§zÍzó}\…ªìrëS…ëh¢V¥­æÊ¶§NŠŞiÛazjŞiÛh¢Z.¶›­‰ØäAã¹^h±ø•Û-v‹­¡÷ìzŞ¹ïªX[
Ü™Y[X[
HÂˆHÂˆÛÛœİ\ÈHİš[™ÊÜ™Y[X[
KœÜ]
	Ë‰ÊNÂˆYˆ
\Ë›[™İŠH™]\›ˆ[ÂˆÛÛœİH\ÖÌWKœ™\XÙJËKÙË	ÊÉÊKœ™\XÙJ×ËÙË	ËÉÊNÂˆÛÛœİœÛÛˆHXÛÙUT’PÛÛ\Û™[
]ØŠ
KœÜ]
	ÉÊK›X\

ÊHOˆ	ÉIÈ
È
	Ì	È
ÈË˜Ú\ÛÙP]

KÔİš[™ÊMŠJKœÛXÙJLŠJKš›Ú[Š	ÉÊJNÂˆÛÛœİ]HH”ÓÓ‹œ\œÙJœÛÛŠNÂˆ™]\›ˆÂˆİXˆİš[™Ê]KœİXˆ	ÉÊKˆ[XZ[ˆİš[™Ê]K™[XZ[	ÉÊKˆ˜[YNˆİš[™Ê]K›˜[YH]K™Ú]™[—Û˜[YH	ÉÊKˆXİ\™Nˆİš[™Ê]KœXİ\™H	ÉÊKˆNÂˆHØ]ÚÈ™]\›ˆ[ÈBŸB‚™^Ü\Ş[˜È[˜İ[ÛˆÙX\˜Ú[İUX™J]Y\K[Z]HJHÂˆÛÛœİ]HH]ØZ]]Ù]
	ÜÙX\˜Ú	ËÂˆ\ˆ	ÜÛš\]	ËˆNˆİš[™Ê]Y\H	ÉÊKˆ\Nˆ	İšY[ÉËˆšY[ĞØ]YÛÜRYˆ	ÌL	ËËÈ]\ÚXÂˆX^™\İ[Îˆİš[™Ê[Z]
KˆØY™TÙX\˜Úˆ	Û›Û™IËˆJNÂˆÛÛœİ˜XÚÜÈH×NÂˆ›Üˆ
ÛÛœİ][HÙˆ]Kš][\È×JHÂˆÛÛœİYH][H	‰ˆ][KšY	‰ˆ][KšYšY[ÒYÂˆÛÛœİÛš\]H][H	‰ˆ][KœÛš\]ÂˆYˆ
ZY\Ûš\]
HÛÛ[YNÂˆYˆ
×Š[]YšY[ßš]˜]HšY[ÊIÚK\İ
Ûš\]]H	ÉÊJHÛÛ[YNÂˆ˜XÚÜËœ\Ú
]˜XÚÊÛš\]Y
JNÂˆBˆ™]\›ˆY\˜][ÛœÊ˜XÚÜÊNÂŸB‚‹ÊŠˆH\Ù\‰ÜÈİÛˆ[İUX™H^[\İËˆ
‹Â™^Ü\Ş[˜È[˜İ[ÛˆØ]™Y^[\İÊ
HÂˆÛÛœİ]HH]ØZ]]Ù]
	Ü^[\İÉËÈ\ˆ	ÜÛš\]ÛÛ[]Z[ÉËZ[™Nˆ	İYIËX^™\İ[Îˆ	ÌIÈJNÂˆ™]\›ˆ
]Kš][\È×JVÖ‚‡’Óâ°¢6öç7BF‚Ò‡ç6æ—WBbbç6æ—WBçF‡VÖ&æ–Ç2’ÇÂ·Ó°¢6öç7B'BÒF‚æÖVF—VÒÇÂF‚æ†–v‚ÇÂF‚æFVfVÇBÇÂ·Ó°¢&WGW&â°¢–C¢æ–BÀ¢F—FÆS¢6ÆVåFW‡B‡ç6æ—WBbbç6æ—WBçF—FÆR’ÇÂuÆ–Æ—7BrÀ¢6÷VçC¢çVÖ&W"‡æ6öçFVçDFWF–Ç2bbæ6öçFVçDFWF–Ç2æ—FVÔ6÷VçB’ÇÂÀ¢'Gv÷&³¢'BçW&ÂÇÂçVÆÂÀ¢Ó°¢Ò’æf–ÇFW"‚‡’Óâæ–B“°§Ğ ¢ò¢¢G&6·2öbÆ–Æ—7BâW6RtÄÂrf÷"F†RW6W"w2Æ–¶VB×W6–2â¢ğ¦W‡÷'B7–æ2gVæ7F–öâÆ–Æ—7EG&6·2‡Æ–Æ—7D–BÂÆ–Ö—BÒS’°¢6öç7BFFÒv—B—DvWB‚wÆ–Æ—7D—FV×2rÂ°¢'C¢w6æ—WBÆ6öçFVçDFWF–Ç2rÀ¢Æ–Æ—7D–C¢7G&–ær‡Æ–Æ—7D–B’À¢Ö…&W7VÇG3¢7G&–ær†Æ–Ö—B’À¢Ò“°¢6öç7BG&6·2ÒµÓ°¢6öç7B6VVâÒæWr6WB‚“°¢f÷"†6öç7B—FVÒöbFFæ—FV×2ÇÂµÒ’°¢6öç7B6æ—WBÒ—FVÒbb—FVÒç6æ—WC°¢6öç7B–BÒ6æ—WBbb6æ—WBç&W6÷W&6T–Bbb6æ—WBç&W6÷W&6T–Bçf–FVô–C°¢–b‚–BÇÂ6VVâæ†2†–B’’6öçF–çVS°¢–b‚õâ„FVÆWFVBf–FV÷Å&—fFRf–FVò’Bö’çFW7B‡6æ—WBçF—FÆRÇÂrr’’6öçF–çVS°¢6VVâæFB†–B“°¢G&6·2çW6‚‡—EG&6²‡6æ—WBÂ–B’“°¢Ğ¢&WGW&âFDGW&F–öç2‡G&6·2“°§Ğ