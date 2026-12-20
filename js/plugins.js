/* Android's music — plugin registry.
   Built-in provider modules only. No remote code is downloaded or run.
   Installed / enabled state and priority order are saved in localStorage and
   synced to the linked account (see account.js).
*/
const STORE_KEY = 'sonora:plugins:v1';

/* Built-in modules, installed by default. Optional modules start in Discover. */
const DEFS = [
  {
    id: 'newpipe', status: 'coming-soon', name: 'NewPipe YouTube', category: 'Audio', author: "Android's music", version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'YouTube audio source for the player. It works together with the YouTube Music plugin to find and play videos.',
    capabilities: ['Search', 'Play'],
    glyph: 'N', color: '#e5484d',
  },
  {
    id: 'lrclib', status: 'active', name: 'LRCLib Lyrics', category: 'Lyrics', author: "Android's music", version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Free lyrics with time-synced lines for songs. No account or key is needed.',
    capabilities: ['Lyrics'],
    glyph: 'L', color: '#2f9e8f',
  },
  {
    id: 'spotify', status: 'active', name: 'Spotify', category: 'Metadata / Catalog', author: 'Spotify', version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: 'spotify',
    description: 'Plays no audio by itself. It adds Spotify playlists, liked songs and search results to the app. Audio comes from enabled Audio plugins (Audius, YouTube).',
    capabilities: ['Search', 'Playlists', 'Library'],
    glyph: 'S', color: '#1db954',
  },
  {
    id: 'lossless', status: 'coming-soon', name: 'Lossless Sources', category: 'Audio', author: "Android's music", version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Reserved for high quality FLAC audio sources. The switch is saved with your account.',
    capabilities: ['Play'],
    glyph: 'H', color: '#8b5cf6',
  },
  {
    id: 'ytmusic', status: 'active', name: 'YouTube Music', category: 'Metadata / Catalog', author: 'Google', version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: 'google',
    description: 'Your YouTube Music playlists, liked music and search. It needs a Google sign-in in Accounts & Sign-In.',
    capabilities: ['Search', 'Playlists', 'Library'],
    glyph: 'Y', color: '#ff0033',
  },
  {
    id: 'audius', status: 'active', name: 'Audius', category: 'Audio / Catalog', author: 'Audius', version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Free full-length songs from the Audius network. It is the main audio source for songs and recommendations.',
    capabilities: ['Search', 'Play', 'Trending'],
    glyph: 'A', color: '#7c5cff',
  },
  {
    id: 'archive', status: 'active', name: 'Internet Archive Live Shows', category: 'Audio', author: 'Internet Archive', version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Live concerts and recordings from the Internet Archive. No key is needed.',
    capabilities: ['Search', 'Play'],
    glyph: 'I', color: '#a16207',
  },
  {
    id: 'radio', status: 'active', name: 'Radio Browser', category: 'Radio', author: 'Radio Browser', version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Internet radio stations from around the world. Free and open list, no key is needed.',
    capabilities: ['Search', 'Stream'],
    glyph: 'R', color: '#0891b2',
  },
  {
    id: 'recommender', status: 'active', name: 'Play Next Recommender', category: 'Recommendations', author: "Android's music", version: '1.0.0',
    builtIn: true, defaultEnabled: true, requires: '',
    description: 'Builds the "For you" row from your liked songs and plays similar songs when the queue ends.',
    capabilities: ['Recommendations'],
    glyph: 'P', color: '#ff8a3d',
  },
  {
    id: 'deezer', status: 'active', name: 'Deezer', category: 'Metadata / Catalog', author: 'Deezer', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Top 100 chart and song search from the public Deezer API. Plays 30-second previews. No key is needed.',
    capabilities: ['Search', 'Charts'],
    glyph: 'D', color: '#a238ff',
  },
  {
    id: 'lastfm', status: 'needs-key', name: 'Last.fm', category: 'Metadata / Scrobbling', author: 'Last.fm', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Reserved for scrobbling and artist recommendations. The switch is saved with your account.',
    capabilities: ['Recommendations', 'Scrobbling'],
    glyph: 'F', color: '#d51007',
  },
  {
    id: 'musicbrainz', status: 'active', name: 'MusicBrainz', category: 'Metadata', author: 'MusicBrainz', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Reserved for open music metadata (artists, releases, track info). The switch is saved with your account.',
    capabilities: ['Metadata'],
    glyph: 'M', color: '#ba478f',
  },
  {
    id: 'coverart', status: 'active', name: 'Cover Art Archive', category: 'Artwork', author: 'Cover Art Archive', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Reserved for missing album art lookups. The switch is saved with your account.',
    capabilities: ['Artwork'],
    glyph: 'C', color: '#0ea5e9',
  },
  {
    id: 'piped', status: 'active', name: 'Piped', category: 'Audio', author: 'Piped', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Free original YouTube song search and audio streams through public Piped instances. No key is needed.',
    capabilities: ['Search', 'Play', 'Streams'],
    glyph: 'P', color: '#ff4d8d',
  },
  {
    id: 'invidious', status: 'active', name: 'Invidious', category: 'Audio', author: 'Invidious', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Free original YouTube song search and audio streams through public Invidious instances. No key is needed.',
    capabilities: ['Search', 'Play', 'Streams'],
    glyph: 'I', color: '#f97316',
  },
  {
    id: 'itunes', status: 'active', name: 'iTunes Catalog', category: 'Metadata', author: 'Apple', version: '1.0.0',
    builtIn: false, defaultEnabled: false, requires: '',
    description: 'Free iTunes song metadata, artist and artwork lookup. No key is needed.',
    capabilities: ['Metadata', 'Search'],
    glyph: 'T', color: '#0ea5e9',
  },
];
const byId = new Map(DEFS.map((d) => [d.id, d]));
const listeners = new Set();

function readState() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch { raw = null; }
  if (!raw || typeof raw !== 'object') raw = {};
  const installed = raw.installed && typeof raw.installed === 'object' ? raw.installed : {};
  const enabled = raw.enabled && typeof raw.enabled === 'object' ? raw.enabled : {};
  const order = Array.isArray(raw.order) ? raw.order.filter((id) => byId.has(id)) : [];
  for (const d of DEFS) if (!order.includes(d.id)) order.push(d.id);
  return { installed, enabled, order };
}

function writeState(st) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch { /* storage full */ }
}

function notify() {
  for (const fn of listeners) {
    try { fn(); } catch { /* a listener failed */ }
  }
}

function installedOf(st, def) {
  if (def.builtIn) return true;
  return st.installed[def.id] === true;
}

function enabledOf(st, def) {
  if (!installedOf(st, def)) return false;
  if (typeof st.enabled[def.id] === 'boolean') return st.enabled[def.id];
  return !!def.defaultEnabled;
}

function publicPlugin(st, def) {
  return {
    ...def,
    installed: installedOf(st, def),
    enabled: enabledOf(st, def),
    requiresSignIn: def.requires === 'google' ? 'Google' : def.requires === 'spotify' ? 'Spotify' : '',
  };
}

/** All plugins in priority order. */
export function list() {
  const st = readState();
  return st.order.map((id) => publicPlugin(st, byId.get(id)));
}

/** Installed plugins only, in priority order. */
export function installedList() {
  return list().filter((p) => p.installed);
}

/** Plugins that can be installed from Discover. */
export function discoverList() {
  return list().filter((p) => !p.installed);
}

export function get(id) {
  const def = byId.get(id);
  if (!def) return null;
  return publicPlugin(readState(), def);
}

export function isInstalled(id) {
  const def = byId.get(id);
  return !!def && installedOf(readState(), def);
}

export function isEnabled(id) {
  const def = byId.get(id);
  return !!def && enabledOf(readState(), def);
}

/** Priority-ordered ids of the enabled plugins. */
export function enabledIds() {
  return list().filter((p) => p.enabled && p.status !== 'coming-soon').map((p) => p.id);
}

/** Install (or re-enable) a plugin. */
export function install(id) {
  const def = byId.get(id);
  if (!def) return false;
  if (def.status === 'coming-soon') return false;
  const st = readState();
  if (!def.builtIn) st.installed[id] = true;
  st.enabled[id] = true;
  if (!st.order.includes(id)) st.order.push(id);
  writeState(st);
  notify();
  return true;
}

/** Remove an optional plugin, or disable a built-in plugin. */
export function uninstall(id) {
  const def = byId.get(id);
  if (!def) return false;
  const st = readState();
  if (def.builtIn) {
    st.enabled[id] = false;
  } else {
    delete st.installed[id];
    delete st.enabled[id];
  }
  writeState(st);
  notify();
  return true;
}

export function setEnabled(id, on) {
  const def = byId.get(id);
  if (!def) return false;
  if (def.status === 'coming-soon') return false;
  const st = readState();
  if (on) {
    if (!def.builtIn) st.installed[id] = true;
    st.enabled[id] = true;
  } else {
    st.enabled[id] = false;
  }
  writeState(st);
  notify();
  return true;
}

/** Move a plugin up (-1) or down (+1) in the priority order. */
export function move(id, delta) {
  const st = readState();
  const i = st.order.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= st.order.length) return false;
  st.order.splice(i, 1);
  st.order.splice(j, 0, id);
  writeState(st);
  notify();
  return true;
}

/** Run fn when the plugin state changes. */
export function onChange(fn) {
  if (typeof fn === 'function') listeners.add(fn);
}

/** Re-read the state from storage (for example after an account sync). */
export function reload() {
  notify();
}

export { STORE_KEY as PLUGIN_STORE_KEY };
