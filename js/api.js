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
    script.src = `${url}${sep}output=jsonp&callback=${cb}`;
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
    album: cleanText(album.title) || '',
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
  const list = (data && Array.isArray(data.data) ? data.data : []).map(deezerTrack).filter(Boolean);
  return list;
}

/** Top songs right now from the Deezer chart (global). Returns up to `limit` tracks (max 100). */
export async function deezerTopTracks({ limit = 100, signal } = {}) {
  const list = await deezerChart('0', Math.min(100, Math.max(1, limit)), signal);
  return list;
}

/** Search songs on Deezer (used to build personal recommendations). */
export async function deezerSearch(query, limit = 6, signal) {
  const q = String(query || '').trim();
  if (!q) return [];
  const data = await jsonp(`${DEEZER_BASE}/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(limit)}`, { signal, timeout: 10000 });
  return (data && Array.isArray(data.data) ? data.data : []).map(deezerTrack).filter(Boolean);
}

/* ---------- Apple Music charts (popular songs, 30-second previews) ---------- */

function itunesArtwork(images) {
  if (!Array.isArray(images) || !images.length) return null;
  const last = images[images.length - 1];
  const url = typeof last === 'string' ? last : (last && last.label);
  if (!url) return null;
  return String(url).replace(/\/\d+x\d+bb\.(png|jpe?g)$/i, '/400x400bb.jpg');
}

function itunesEntry(entry) {
  if (!entry) return null;
  const links = Array.isArray(entry.link) ? entry.link : [entry.link];
  const enc = links.find((l) => l && l.attributes && (l.attributes.rel === 'enclosure' || String(l.attributes.type || '').startsWith('audio')));
  const url = enc && enc.attributes && enc.attributes.href;
  if (!url || !/^https:\/\//.test(url)) return null;
  const name = entry['im:name'] && entry['im:name'].label;
  const artist = entry['im:artist'] && entry['im:artist'].label;
  const idRaw = entry.id && entry.id.attributes && entry.id.attributes['im:id'];
  const album = entry['im:collection'] && entry['im:collection']['im:name'] && entry['im:collection']['im:name'].label;
  const id = String(idRaw || url.split('/').pop() || url);
  const duration = Number(entry['im:duration'] && entry['im:duration'].label) || Number(enc.attributes['im:duration'] && enc.attributes['im:duration'].label) || 30000;
  return {
    key: 'itunes:' + id,
    source: 'itunes',
    id,
    title: cleanText(name) || 'Untitled',
    artist: cleanText(artist) || 'Unknown artist',
    album: cleanText(album) || '',
    artwork: itunesArtwork(entry['im:image']),
    duration: Math.round(duration / 1000) || 30,
    preview: true,
    live: false,
    url,
  };
}

/** Top songs from the Apple Music chart for a country. Each track plays a 30-second preview. */
async function itunesPopular({ limit = 24, country = 'us', signal } = {}) {
  const data = await getJSON(`${ITUNES_BASE}/${country}/rss/topsongs/limit=${limit}/json`, { signal, timeout: 12000 });
  const raw = data && data.feed && data.feed.entry;
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return entries.map(itunesEntry).filter(Boolean);
}

/** Top songs right now. Deezer chart first (current and modern), Apple chart as backup. */
export async function popularTracks({ genre = '', limit = 24, country = 'us', signal } = {}) {
  const g = POPULAR_GENRES.find((x) => x.name === genre || x.dz === String(genre));
  const genreId = g ? g.dz : (/^\d+$/.test(String(genre)) ? String(genre) : '0');
  try {
    const list = await deezerChart(genreId, limit, signal);
    if (list.length) return list;
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
  }
  return itunesPopular({ limit, country, signal });
}

async function getJSON(url, { signal, timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
  const relay = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', relay, { once: true });
  }
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('Request failed (' + res.status + ')');
    return await res.json();
  } catch (err) {
    if (timedOut) throw new Error('The service took too long. Check your connection.');
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}

/* ---------- Audius ---------- */

function normAudius(t) {
  const art = t.artwork || {};
  return {
    key: 'audius:' + t.id,
    source: 'audius',
    id: String(t.id),
    title: cleanText(t.title) || 'Untitled',
    artist: cleanText((t.user && t.user.name) || 'Unknown artist'),
    artwork: art['480x480'] || art['1000x1000'] || art['150x150'] || null,
    duration: Number(t.duration) || 0,
    live: false,
  };
}

function audiusList(data) {
  return (data && Array.isArray(data.data) ? data.data : [])
    .filter((t) => t && t.id && t.is_streamable !== false)
    .map(normAudius);
}

export async function audiusSearch(query, limit = 25, signal) {
  const params = new URLSearchParams({ app_name: APP_NAME, query, limit: String(limit) });
  const data = await getJSON(`${AUDIUS_BASE}/tracks/search?${params}`, { signal });
  return audiusList(data);
}

/** Trending (most popular) full-length tracks on Audius, optionally by genre. */
export async function audiusTrending({ genre = '', limit = 24, time = 'week', signal } = {}) {
  const params = new URLSearchParams({ app_name: APP_NAME, limit: String(limit), time });
  if (genre) params.set('genre', genre);
  const data = await getJSON(`${AUDIUS_BASE}/tracks/trending?${params}`, { signal });
  return audiusList(data).slice(0, limit);
}

/* ---------- Internet Archive ---------- */

function archiveRecording(doc) {
  const creator = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
  const year = doc.year ? String(doc.year) : '';
  const id = String(doc.identifier);
  return {
    key: 'archive-item:' + id,
    source: 'archive-item',
    id,
    title: cleanText(doc.title || id) || 'Recording',
    artist: [creator ? cleanText(creator) : '', year].filter(Boolean).join(' · ') || 'Internet Archive',
    artwork: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(id)}`,
    duration: 0,
    live: false,
  };
}

async function archiveSearch(query, rows, signal) {
  const params = new URLSearchParams({ q: query, rows: String(rows), page: '1', output: 'json' });
  for (const field of ['identifier', 'title', 'creator', 'year']) params.append('fl[]', field);
  params.append('sort[]', 'downloads desc');
  const data = await getJSON(`${ARCHIVE_BASE}/advancedsearch.php?${params}`, { signal, timeout: 15000 });
  const docs = data && data.response && Array.isArray(data.response.docs) ? data.response.docs : [];
  return docs.filter((d) => d && d.identifier).map(archiveRecording);
}

/** Popular live concerts from the Live Music Archive. */
export async function archiveConcerts({ limit = 10, signal } = {}) {
  return archiveSearch('collection:etree AND format:MP3', limit, signal);
}

/** Search live recordings. */
export async function archiveSearchRecordings(query, limit = 20, signal) {
  const safe = String(query).replace(/[()[\]{}"\\]/g, ' ').trim();
  if (!safe) return [];
  return archiveSearch(`(${safe}) AND format:MP3 AND collection:(etree OR audio_music OR music OR jamendo)`, limit, signal);
}

function parseArchiveLength(v) {
  if (typeof v === 'number') return isFinite(v) && v > 0 ? Math.round(v) : 0;
  if (typeof v !== 'string') return 0;
  const s = v.trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const parts = s.split(':').map((p) => Number(p));
  if (parts.some((n) => !isFinite(n))) return 0;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return Math.round(sec);
}

function archiveFileUrl(identifier, name) {
  const safeName = String(name).split('/').map(encodeURIComponent).join('/');
  return `${ARCHIVE_BASE}/download/${encodeURIComponent(identifier)}/${safeName}`;
}

/** Turn one Internet Archive recording into a playable track list. */
export async function archiveTracks(identifier, signal) {
  const id = String(identifier || '').trim();
  if (!id) throw new Error('Missing recording id.');
  const data = await getJSON(`${ARCHIVE_BASE}/metadata/${encodeURIComponent(id)}`, { signal, timeout: 20000 });
  const meta = (data && data.metadata) || {};
  const creatorRaw = Array.isArray(meta.creator) ? meta.creator[0] : meta.creator;
  const artist = cleanText(creatorRaw) || 'Internet Archive';
  const album = cleanText(meta.title) || id;
  const files = (Array.isArray(data && data.files) ? data.files : [])
    .filter((f) => f && typeof f.name === 'string' && /\.(mp3|ogg|oga|m4a|flac|wav|opus)$/i.test(f.name));
  const mp3 = files.filter((f) => /\.mp3$/i.test(f.name));
  const pool = (mp3.length ? mp3 : files)
    .filter((f) => {
      if (/\.mp3$/i.test(f.name)) return true;
      if (/\.m4a$/i.test(f.name)) return true;
      if (/\.ogg$/i.test(f.name) || /\.oga$/i.test(f.name)) return true;
      if (/\.opus$/i.test(f.name)) return true;
      return false;
    })
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
  const seen = new Set();
  const out = [];
  for (const f of pool) {
    if (out.length >= 100) break;
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    const duration = parseArchiveLength(f.length);
    if (duration > 60 * 60) continue; // skip very long files
    const baseName = f.name.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');
    out.push({
      key: 'archive:' + id + ':' + f.name,
      source: 'archive',
      id: id + '/' + f.name,
      title: cleanText(f.title) || cleanText(baseName) || 'Untitled',
      artist,
      album,
      artwork: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(id)}`,
      duration,
      live: false,
      url: archiveFileUrl(id, f.name),
    });
  }
  return out;
}

/* ---------- Radio Browser ---------- */

function normStation(s) {
  const tag = (s.tags || '').split(',')[0];
  const place = s.countrycode || s.country || '';
  const sub = [place, tag].filter(Boolean).join(' · ');
  const fav = typeof s.favicon === 'string' && s.favicon.startsWith('https://') ? s.favicon : null;
  return {
    key: 'radio:' + s.stationuuid,
    source: 'radio',
    id: s.stationuuid,
    title: cleanText(s.name || 'Radio').replace(/\s+/g, ' ').trim() || 'Radio',
    artist: cleanText(sub) || 'Radio station',
    artwork: fav,
    duration: 0,
    live: true,
    url: s.url_resolved,
  };
}

function usableStations(list) {
  const seenUrl = new Set();
  const out = [];
  for (const s of list) {
    if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
    const url = s.url_resolved;
    if (typeof url !== 'string' || !url.startsWith('https://')) continue; // https page blocks http audio
    if (String(s.hls) === '1' || /\.m3u8(\?|$)/i.test(url)) continue;
    if (seenUrl.has(url)) continue;
    seenUrl.add(url);
    out.push(normStation(s));
  }
  return out;
}

async function radioRequest(params, limit, signal) {
  const qs = new URLSearchParams({
    limit: String(limit), hidebroken: 'true', order: 'votes', reverse: 'true', ...params,
  });
  let lastErr;
  for (const host of RADIO_HOSTS) {
    try {
      const data = await getJSON(`${host}/json/stations/search?${qs}`, { signal, timeout: 8000 });
      if (Array.isArray(data)) return data;
    } catch (err) {
      if (err.name === 'AbortError' && signal && signal.aborted) throw err;
      lastErr = err;
    }
  }
  throw lastErr || new Error('The radio list is not reachable.');
}

export async function radioTop(limit = 10, signal) {
  const raw = await radioRequest({}, Math.max(limit * 6, 60), signal);
  return usableStations(raw).slice(0, limit);
}

export async function radioSearch(query, limit = 30, signal) {
  const raw = await radioRequest({ name: query }, Math.max(limit * 3, 60), signal);
  return usableStations(raw).slice(0, limit);
}

/* ---------- Piped / Invidious / iTunes providers ---------- */

const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
];
const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
];

function pickAudioStream(streams) {
  if (!Array.isArray(streams) || !streams.length) return '';
  const audio = streams.filter((s) => s && s.url);
  if (!audio.length) return '';
  audio.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  const opus = audio.find((s) => /opus/i.test(String(s.mimeType || s.type || '')));
  return (opus || audio[0]).url;
}

export async function pipedSearch(query, limit = 10, signal) {
  const q = String(query || '').trim();
  if (!q) return [];
  for (const base of PIPED_INSTANCES) {
    try {
      const res = await fetch(base + '/search?q=' + encodeURIComponent(q) + '&filter=music_songs', { signal });
      if (!res.ok) continue;
      const data = await res.json();
      const items = Array.isArray(data) ? data : (data && (data.items || data.results || []));
      const out = [];
      for (const item of items || []) {
        if (out.length >= limit) break;
        const id = item && (item.url || item.id || '').toString().replace(/^.*v=|^.*\//, '');
        if (!id) continue;
        // Fetch streams for the selected video.
        let streamUrl = '';
        try {
          const sr = await fetch(base + '/streams/' + encodeURIComponent(id), { signal });
          if (sr.ok) {
            const sd = await sr.json();
            streamUrl = pickAudioStream(sd && (sd.audioStreams || sd.audio_streams || []));
          }
        } catch { /* stream fetch is optional */ }
        if (!streamUrl) continue;
        out.push({
          key: 'piped:' + id,
          source: 'piped',
          id,
          title: cleanText(item.title) || 'Untitled',
          artist: cleanText(item.uploaderName || item.uploader || item.channel || 'YouTube'),
          album: '',
          artwork: (item.thumbnail || item.thumbnails && item.thumbnails[0] && item.thumbnails[0].url) || null,
          duration: Number(item.duration) || 0,
          live: false,
          url: streamUrl,
        });
      }
      if (out.length) return out;
    } catch { /* try next instance */ }
  }
  return [];
}

export async function invidiousSearch(query, limit = 10, signal) {
  const q = String(query || '').trim();
  if (!q) return [];
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const res = await fetch(base + '/api/v1/search?q=' + encodeURIComponent(q) + '&type=video', { signal });
      if (!res.ok) continue;
      const data = await res.json();
      const items = Array.isArray(data) ? data : (data && (data.items || []));
      const out = [];
      for (const item of items || []) {
        if (out.length >= limit) break;
        const id = item && item.videoId;
        if (!id) continue;
        let streamUrl = '';
        try {
          const vr = await fetch(base + '/api/v1/videos/' + encodeURIComponent(id), { signal });
          if (vr.ok) {
            const vd = await vr.json();
            const streams = vd && (vd.adaptiveFormats || vd.formatStreams || []);
            const audio = (Array.isArray(streams) ? streams : []).filter((s) => s && /audio/i.test(String(s.type || s.mimeType || '')) && s.url);
            audio.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
            if (audio.length) streamUrl = audio[0].url;
          }
        } catch { /* optional */ }
        if (!streamUrl) continue;
        out.push({
          key: 'invidious:' + id,
          source: 'invidious',
          id,
          title: cleanText(item.title) || 'Untitled',
          artist: cleanText(item.author) || 'YouTube',
          album: '',
          artwork: (item.videoThumbnails && item.videoThumbnails[0] && item.videoThumbnails[0].url) || null,
          duration: Number(item.lengthSeconds) || 0,
          live: false,
          url: streamUrl,
        });
      }
      if (out.length) return out;
    } catch { /* try next */ }
  }
  return [];
}

export async function itunesSearch(query, limit = 10, signal) {
  const q = String(query || '').trim();
  if (!q) return [];
  const data = await getJSON(ITUNES_BASE + '/search?term=' + encodeURIComponent(q) + '&entity=song&limit=' + encodeURIComponent(limit), { signal });
  const results = (data && Array.isArray(data.results)) ? data.results : [];
  return results.map((entry) => {
    const id = entry && entry.trackId;
    if (!id) return null;
    return {
      key: 'itunes:' + id,
      source: 'itunes',
      id: String(id),
      title: cleanText(entry.trackName) || 'Untitled',
      artist: cleanText(entry.artistName) || 'Unknown artist',
      album: cleanText(entry.collectionName) || '',
      artwork: (entry.artworkUrl100 || '').replace(/100x100bb/, '400x400bb'),
      duration: entry.trackTimeMillis ? Math.round(entry.trackTimeMillis / 1000) : 0,
      live: false,
      url: entry.previewUrl || '',
      preview: true,
    };
  }).filter(Boolean);
}
