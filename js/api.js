/* Sonora — online music sources.
   - Deezer charts: current popular songs (global and by genre), 30-second previews, no key needed.
   - Apple Music charts (iTunes RSS / Search): backup for popular songs, 30-second previews, no key.
   - Audius: free music streaming, no key needed (search).
   - Internet Archive: free live concerts and recordings, no key needed.
   - Radio Browser: free, open list of internet radio stations, no key needed.
*/

const AUDIUS_BASE = 'https://api.audius.co/v1';
const APP_NAME = 'AndroidMusic';
const ARCHIVE_BASE = 'https://archive.org';
const ITUNES_BASE = 'https://itunes.apple.com';
const DEEZER_BASE = 'https://api.deezer.com';

/** Home genre chips. `genre` is the Audius trending genre (empty = all genres). */
export const POPULAR_GENRES = [
  { name: 'All', genre: '' },
  { name: 'Pop', genre: 'Pop' },
  { name: 'Hip-Hop/Rap', genre: 'Hip-Hop/Rap' },
  { name: 'Electronic', genre: 'Electronic' },
  { name: 'Rock', genre: 'Rock' },
  { name: 'R&B/Soul', genre: 'R&B/Soul' },
  { name: 'Dance', genre: 'Dance' },
  { name: 'Jazz', genre: 'Jazz' },
  { name: 'Classical', genre: 'Classical' },
  { name: 'Country', genre: 'Country' },
  { name: 'Ambient', genre: 'Ambient' },
];
const RADIO_HOSTS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
];

/** Make text from an API safe to show. */
export function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The stream URL for a track. Empty for local files and YouTube. */
export function streamUrl(track) {
  if (!track) return '';
  if (track.source === 'audius') {
    // Redirects to a fresh signed stream URL every time, so saved links never expire.
    return `${AUDIUS_BASE}/tracks/${encodeURIComponent(track.id)}/stream?app_name=${APP_NAME}`;
  }
  if (track.source === 'archive' || track.source === 'radio' || track.source === 'itunes' || track.source === 'deezer') return track.url || '';
  return '';
}

/** True when a track can be streamed, cached and played offline. */
export function isCacheable(track) {
  return !!track && (track.source === 'audius' || track.source === 'archive' || track.source === 'itunes' || track.source === 'deezer') && !track.live && !!streamUrl(track);
}

/* ---------- Deezer (current charts and search, JSONP: the API has no CORS header) ---------- */

/** Run a JSONP request and return the JSON data. */
function jsonp(url, { timeout = 12000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(new Error('JSONP is not available.')); return; }
    const cb = '__sonora_dz_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const script = document.createElement('script');
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      try { delete window[cb]; } catch { window[cb] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => finish(reject, Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    window[cb] = (data) => finish(resolve, data);
    script.onerror = () => finish(reject, new Error('The music chart is not reachable.'));
    const timer = setTimeout(() => finish(reject, new Error('The music chart took too long.')), timeout);
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const sep = url.includes('?') ? '&' : '?';
    script.src = `${url ${sep}output=jsonp&callback=${cb}`;
    script.async = true;
    (document.head || document.documentElement).appendChild(script);
  });
}

function deezerTrack(t) {
  if (!t || !t.id || !t.preview || !/^https:\/\//.test(t.preview)) return null;
  const album = t.album || {};
  const art = album.cover_big || album.cover_medium || album.cover || null;
  return {
    key: 'deezer:' + t.id,
    source: 'deezer',
    id: String(t.id),
    title: cleanText(t.title) || 'Untitled',
    artist: cleanText((t.artist && t.artist.name) || 'Unknown artist'),
    artwork: art,
    duration: 30,
    preview: true,
    live: false,
    url: t.preview,
  };
}

/** Top songs right now from the Deezer chart (global, or one genre). */
async function deezerChart(genreId, limit, signal) {
  const id = /^\d+$/.test(String(genreId)) ? String(genreId) : '0';
  const data = await jsonp(`${DEEZER_BASE}/chart/${id}/tracks?limit=${encodeURIComponent(limit)}`, { signal, timeout: 10000 });
  const list = (data && Array.isArray(data