/* Android's music — lyrics.
   - Source: LRCLIB (https://lrclib.net), free, no key needed.
   - Returns plain lyrics and, when available, synced (LRC) lyrics.
*/

const cache = new Map();

function keyFor(track) {
  return String(track.title || '') + '|' + String(track.artist || '');
}

/** Parse LRC synced lyrics into [{ time, text }]. */
export function parseSynced(lrc) {
  const out = [];
  if (!lrc) return out;
  const lines = String(lrc).split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/);
    if (!m) continue;
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3] ? Number(('0.' + m[3]).padEnd(4, '0').slice(0, 4)) : 0;
    const time = min * 60 + sec + (m[3] ? Number(m[3]) / (m[3].length === 3 ? 1000 : 100) : 0);
    const text = (m[4] || '').trim();
    if (!text && out.length && out[out.length - 1].text === '') continue;
    out.push({ time, text });
  }
  // drop trailing empty
  while (out.length && !out[out.length - 1].text) out.pop();
  return out;
}

/** Fetch lyrics for a track. Returns { plain, synced: [{time,text}] }. */
export async function fetchLyrics(track, signal) {
  if (!track) return { plain: '', synced: [] };
  const k = keyFor(track);
  if (cache.has(k)) return cache.get(k);
  const title = String(track.title || '').trim();
  const artist = String(track.artist || '').trim();
  if (!title) return { plain: '', synced: [] };
  const url = 'https://lrclib.net/api/get?track_name=' + encodeURIComponent(title) +
    '&artist_name=' + encodeURIComponent(artist);
  try {
    const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) {
      // try search endpoint as fallback
      const sq = 'https://lrclib.net/api/search?track_name=' + encodeURIComponent(title) +
        '&artist_name=' + encodeURIComponent(artist);
      const r2 = await fetch(sq, { signal, headers: { Accept: 'application/json' } });
      if (!r2.ok) throw new Error('no lyrics');
      const arr = await r2.json();
      const first = Array.isArray(arr) && arr.length ? arr[0] : null;
      if (!first) throw new Error('no lyrics');
      const result = {
        plain: first.plainLyrics || '',
        synced: parseSynced(first.syncedLyrics),
      };
      cache.set(k, result);
      return result;
    }
    const data = await res.json();
    const result = {
      plain: data.plainLyrics || '',
      synced: parseSynced(data.syncedLyrics),
    };
    cache.set(k, result);
    return result;
  } catch (err) {
    const result = { plain: '', synced: [] };
    cache.set(k, result);
    return result;
  }
}

export function clearLyricsCache() {
  cache.clear();
}