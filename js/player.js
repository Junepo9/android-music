/* Android's music — audio engine.
   - One HTMLAudioElement for songs, YouTube audio-only streams and radio.
   - YouTube tracks NEVER use the video page or iframe player. They resolve an
     audio-only stream through the native bridge or Piped/Invidious.
   - Queue, shuffle/repeat, buffering info, and lock-screen controls (Media Session).
*/
import { streamUrl, isCacheable, resolveYouTubeAudio } from './api.js?v=23';
import { offlineUrl } from './cache.js?v=23';


/** The URL to give to the audio element for a track. */
export function sourceFor(track) {
  return (track && track.audioUrl) || streamUrl(track);
}

export class Player extends EventTarget {
  constructor({ ytContainer } = {}) {
    super();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.queue = [];
    this.index = -1;
    this.shuffle = false;
    this.repeat = 'off'; // 'off' | 'all' | 'one'
    this._nextIndex = -1; // planned next track, so prefetch and playback use the same song
    this.loading = false;
    this.mode = 'audio'; // always audio: no video element or iframe for music
    this._ytPlaying = false;
    this._ytTicker = 0;
    this._loadSeq = 0;
    this._native = null; // AndroidMusic bridge (APK only)
    this._nativeKey = '';
    this._nativeStateKey = '';
    this._nativeLast = 0;
    this.yt = null; // kept for compatibility; never initialized
    this._bindAudio();
    this._bindNativeMedia();
    this._bindMediaSession();
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get current() {
    return this.index >= 0 && this.index < this.queue.length ? this.queue[this.index] : null;
  }

  get playing() {
    if (this.mode === 'youtube') return this._ytPlaying;
    return !this.audio.paused && !this.audio.ended;
  }

  /* ---------- public controls ---------- */

  playList(tracks, index = 0) {
    if (!tracks || !tracks.length) return;
    this.queue = tracks.slice();
    this.index = Math.max(0, Math.min(index, this.queue.length - 1));
    this._load(true);
  }

  playTrack(track) {
    this.playList([track], 0);
  }

  toggle() {
    if (!this.current) return;
    if (this.playing) this.pause();
    else this.play();
  }

  play() {
    if (!this.current) return;
    if (this.mode === 'youtube') {
      if (this.yt) this.yt.play();
      return;
    }
    const p = this.audio.play();
    if (p && p.catch) {
      p.catch((err) => {
        if (err && err.name !== 'AbortError') {
          this.loading = false;
          this.emit('state', { playing: false, loading: false });
          this.emit('playblocked');
        }
      });
    }
  }

  pause() {
    if (this.mode === 'youtube') {
      if (this.yt) this.yt.pause();
      return;
    }
    this.audio.pause();
  }

  next(auto = false) {
    if (!this.queue.length) return;
    if (auto && this.repeat === 'one') {
      if (this.mode === 'youtube') {
        if (this.yt) this.yt.seek(0);
        this.play();
      } else {
        this.audio.currentTime = 0;
        this.play();
      }
      return;
    }
    let i;
    if (this._nextIndex >= 0 && this._nextIndex < this.queue.length && this._nextIndex !== this.index) {
      i = this._nextIndex;
    } else if (this.shuffle && this.queue.length > 1) {
      do { i = Math.floor(Math.random() * this.queue.length); } while (i === this.index);
    } else {
      i = this.index + 1;
      if (i >= this.queue.length) {
        if (auto && this.repeat !== 'all') {
          // Reached the end of the queue: ask the app for recommended songs.
          this.emit('queueend', { track: this.current });
          return;
        }
        i = 0;
      }
    }
    this.index = i;
    this._load(true);
  }

  prev() {
    if (!this.queue.length) return;
    const elapsed = this.mode === 'youtube' ? (this.yt ? this.yt.getTime() : 0) : this.audio.currentTime;
    if (elapsed > 3 || this.queue.length === 1) {
      if (this.mode === 'youtube') { if (this.yt) this.yt.seek(0); } else this.audio.currentTime = 0;
      return;
    }
    let i = this.index - 1;
    if (i < 0) i = this.queue.length - 1;
    this.index = i;
    this._load(true);
  }

  seek(seconds) {
    const t = this.current;
    if (!t || t.live) return;
    if (this.mode === 'youtube') {
      const d = this.yt ? this.yt.getDuration() : 0;
      const target = d > 0 ? Math.max(0, Math.min(seconds, d - 0.5)) : Math.max(0, seconds);
      if (this.yt) this.yt.seek(target);
      this.emit('time', this.timeInfo());
      return;
    }
    const d = this.audio.duration;
    if (isFinite(d) && d > 0) {
      this.audio.currentTime = Math.max(0, Math.min(seconds, d - 0.15));
    }
  }

  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    this.audio.volume = vol;
    if (this.yt) this.yt.setVolume(vol);
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    this._nextIndex = -1; // pick a new next track in the new mode
    this.emit('mode', { shuffle: this.shuffle, repeat: this.repeat });
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this._nextIndex = -1; // the old plan may not fit the new repeat mode
    this.emit('mode', { shuffle: this.shuffle, repeat: this.repeat });
  }

  /** The track that will play after the current one, if it is known. */
  peekNext() {
    if (!this.queue.length) return null;
    if (this.repeat === 'one') return null;
    if (this._nextIndex >= 0 && this._nextIndex < this.queue.length && this._nextIndex !== this.index) {
      return this.queue[this._nextIndex] || null;
    }
    let i;
    if (this.shuffle && this.queue.length > 1) {
      i = Math.floor(Math.random() * this.queue.length);
      if (i === this.index) i = (i + 1) % this.queue.length;
    } else {
      i = this.index + 1;
      if (i >= this.queue.length) i = this.repeat === 'all' ? 0 : -1;
    }
    if (i < 0 || i === this.index) return null;
    this._nextIndex = i; // next() will use this same track
    return this.queue[i] || null;
  }

  timeInfo() {
    const live = !!(this.current && this.current.live);
    if (this.mode === 'youtube') {
      return {
        current: this.yt ? this.yt.getTime() : 0,
        duration: this.yt ? this.yt.getDuration() : 0,
        live: false,
        buffered: 0,
      };
    }
    const a = this.audio;
    let duration = a.duration;
    if (!isFinite(duration) || duration < 0) duration = 0;
    return { current: a.currentTime || 0, duration: live ? 0 : duration, live, buffered: this._bufferEnd() };
  }

  /* ---------- internals ---------- */

  _bufferEnd() {
    const a = this.audio;
    try {
      const b = a.buffered;
      if (b && b.length) return b.end(b.length - 1);
    } catch { /* ignore */ }
    return 0;
  }

  _emitBuffer() {
    this.emit('buffer', { buffered: this._bufferEnd(), duration: this.audio.duration || 0 });
  }

  _stopAudio() {
    const a = this.audio;
    try {
      a.pause();
      a.removeAttribute('src');
      a.load();
    } catch { /* ignore */ }
    this._emitBuffer();
  }

  _load(autoplay) {
    const t = this.current;
    if (!t) return;
    const seq = ++this._loadSeq;
    this.loading = true;
    this._nextIndex = -1;
    this.mode = 'audio';
    this._ytPlaying = false;
    this._stopYTTicker();
    try { this.audio.pause(); } catch { /* ignore */ }
    this.emit('track', { track: t });
    this.emit('state', { playing: false, loading: true });
    this._updateMediaSession();
    this._syncNative(true);

    const needsResolve = t.source === 'youtube' || t.source === 'piped' || t.source === 'invidious';
    const start = async () => {
      let url = '';
      if (needsResolve) {
        // Always resolve an audio-only stream. Never load a YouTube watch page or video.
        try {
          const info = await resolveYouTubeAudio(t.id);
          if (seq !== this._loadSeq || this.current !== t) return;
          t.audioUrl = info.url;
          t.audioMime = info.mimeType;
          t.audioBitrate = info.bitrate;
          t.audioSource = info.source;
          t.audioQuality = info.quality;
          t._audioAt = Date.now();
          this.emit('source', { track: t, info });
          url = info.url;
        } catch (err) {
          if (seq !== this._loadSeq || this.current !== t) return;
          this.loading = false;
          this.emit('state', { playing: false, loading: false });
          this.emit('error', { track: t, error: err });
          return;
        }
      } else {
        url = streamUrl(t);
      }
      if (seq !== this._loadSeq || this.current !== t) return;
      this._stopAudio();
      // In the APK, saved songs play from the phone storage. On the web, use the stream URL.
      const local = !needsResolve ? offlineUrl(t) : '';
      if (local) {
        this.audio.removeAttribute('crossorigin');
        this.audio.src = local;
      } else {
        if (isCacheable(t)) this.audio.crossOrigin = 'anonymous';
        else this.audio.removeAttribute('crossorigin');
        this.audio.src = url;
      }
      this._emitBuffer();
      this._updateMediaSession();
      this._syncNative(true);
      if (autoplay) this.play();
    };
    start();
  }

  _onYTState(state) {
    const t = this.current;
    if (!t || t.source !== 'youtube') return;
    if (state === 1) { // playing
      this._ytPlaying = true;
      this.loading = false;
      this._startYTTicker();
      this.emit('state', { playing: true, loading: false });
      this.emit('time', this.timeInfo());
      this._setMediaState('playing');
    } else if (state === 2) { // paused
      this._ytPlaying = false;
      this.loading = false;
      this._stopYTTicker();
      this.emit('state', { playing: false, loading: false });
      this._setMediaState('paused');
    } else if (state === 3) { // buffering
      this.loading = true;
      this.emit('state', { playing: this._ytPlaying, loading: true });
    } else if (state === 0) { // ended
      this._ytPlaying = false;
      this._stopYTTicker();
      if (this.repeat === 'one') {
        if (this.yt) { this.yt.seek(0); this.yt.play(); }
        return;
      }
      this.emit('state', { playing: false, loading: false });
      this.next(true);
    } else if (state === 5) { // cued
      this.loading = false;
      this._ytPlaying = false;
      this.emit('state', { playing: false, loading: false });
      this.emit('time', this.timeInfo());
    }
  }

  _onYTError() {
    const t = this.current;
    if (!t || t.source !== 'youtube') return;
    this._ytPlaying = false;
    this.loading = false;
    this._stopYTTicker();
    this.emit('state', { playing: false, loading: false });
    this.emit('error', { track: t });
  }

  _startYTTicker() {
    this._stopYTTicker();
    this._ytTicker = setInterval(() => {
      if (this.mode === 'youtube') {
        this.emit('time', this.timeInfo());
        this._syncNative(false);
      }
    }, 250);
  }

  /** Update the codec/source pill after the resolved stream changes. */
  setResolvedInfo(info) {
    const t = this.current;
    if (!t || !info) return;
    t.audioMime = info.mimeType || t.audioMime;
    t.audioQuality = info.quality || t.audioQuality;
    t.audioSource = info.source || t.audioSource;
    this.emit('source', { track: t, info });
  }

  _stopYTTicker() {
    if (this._ytTicker) {
      clearInterval(this._ytTicker);
      this._ytTicker = 0;
    }
  }

  _bindAudio() {
    const a = this.audio;

    a.addEventListener('playing', () => {
      if (this.mode !== 'audio') return;
      this.loading = false;
      this.emit('state', { playing: true, loading: false });
      this._setMediaState('playing');
    });

    a.addEventListener('play', () => {
      if (this.mode !== 'audio') return;
      this.emit('state', { playing: true, loading: this.loading });
    });

    a.addEventListener('pause', () => {
      if (this.mode !== 'audio') return;
      this.loading = false;
      this.emit('state', { playing: false, loading: false });
      this._setMediaState('paused');
    });

    a.addEventListener('waiting', () => {
      if (this.mode !== 'audio') return;
      this.loading = true;
      this.emit('state', { playing: true, loading: true });
    });

    a.addEventListener('stalled', () => {
      if (this.mode !== 'audio') return;
      this.loading = true;
      this.emit('state', { playing: true, loading: true });
    });

    a.addEventListener('canplay', () => {
      if (this.mode !== 'audio') return;
      this.loading = false;
      this.emit('state', { playing: !a.paused, loading: false });
    });

    a.addEventListener('timeupdate', () => {
      if (this.mode !== 'audio') return;
      this.emit('time', this.timeInfo());
      this._syncNative(false);
    });
    a.addEventListener('seeked', () => {
      if (this.mode !== 'audio') return;
      this._syncNative(true);
    });
    a.addEventListener('progress', () => {
      if (this.mode !== 'audio') return;
      this._emitBuffer();
    });
    a.addEventListener('durationchange', () => {
      if (this.mode !== 'audio') return;
      this.emit('time', this.timeInfo());
    });
    a.addEventListener('loadedmetadata', () => {
      if (this.mode !== 'audio') return;
      this.emit('time', this.timeInfo());
    });

    a.addEventListener('ended', () => {
      if (this.mode !== 'audio') return;
      if (this.repeat === 'one') {
        a.currentTime = 0;
        this.play();
        return;
      }
      this.next(true);
    });

    a.addEventListener('error', () => {
      if (this.mode !== 'audio') return;
      if (!this.current || !a.getAttribute('src')) return;
      this.loading = false;
      this.emit('state', { playing: false, loading: false });
      this.emit('error', { track: this.current });
    });
  }

  _bindMediaSession() {
    // In the APK the native PlaybackService owns the system media session.
    if (this._nativeMedia()) return;
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler('play', () => this.play());
      ms.setActionHandler('pause', () => this.pause());
      ms.setActionHandler('previoustrack', () => this.prev());
      ms.setActionHandler('nexttrack', () => this.next(false));
      ms.setActionHandler('seekto', (d) => { if (d && d.seekTime != null) this.seek(d.seekTime); });
      ms.setActionHandler('seekbackward', (d) => { this.seek(this.timeInfo().current - ((d && d.seekOffset) || 10)); });
      ms.setActionHandler('seekforward', (d) => { this.seek(this.timeInfo().current + ((d && d.seekOffset) || 10)); });
    } catch { /* not critical */ }
  }

  _setMediaState(s) {
    if (!this._nativeMedia() && 'mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = s; } catch { /* not critical */ }
    }
    this._syncNative(true);
  }

  /* ---------- Android APK: media notification + control panel card ---------- */

  _bindNativeMedia() {
    if (typeof window === 'undefined') return;
    const b = window.AndroidMusic;
    if (!b || typeof b.updateMedia !== 'function') return;
    this._native = b;
    window.__androidMedia = (msg) => this._onNativeMedia(msg);
  }

  _nativeMedia() {
    const b = this._native;
    return !!(b && (typeof b.updatePlaybackState === 'function' || typeof b.updateMedia === 'function'));
  }

  _syncNative(force = false) {
    const b = this._native;
    const t = this.current;
    if (!b || !t) return;
    const playing = !!this.playing;
    const info = this.timeInfo();
    const duration = info.duration || t.duration || 0;
    const position = info.current || 0;
    const album = t.album || '';
    const artist = t.live ? 'LIVE · ' + (t.artist || '') : (t.artist || '');
    const now = Date.now();

    if (typeof b.updateMetadata === 'function' && typeof b.updatePlaybackState === 'function') {
      // Send album, title, artist and cover only when they change.
      const metaKey = t.key + '|' + album + '|' + (t.artwork || '') + '|' + Math.round(duration);
      if (force || metaKey !== this._nativeKey) {
        this._nativeKey = metaKey;
        try {
          b.updateMetadata(t.title || '', artist, album, t.artwork || '', Math.round(duration * 1000));
        } catch { /* ignore */ }
      }
      // Send play state + position: at once on a state change, else twice a second.
      const stateKey = t.key + '|' + (playing ? '1' : '0');
      if (force || stateKey !== this._nativeStateKey || now - this._nativeLast >= 500) {
        this._nativeStateKey = stateKey;
        this._nativeLast = now;
        try {
          b.updatePlaybackState(playing, Math.round(position * 1000), Math.round(duration * 1000));
        } catch { /* ignore */ }
      }
      return;
    }

    // Older APK bridge: one JSON call with everything (values in seconds).
    const key = t.key + '|' + (playing ? '1' : '0');
    if (!force && key === this._nativeKey && now - this._nativeLast < 500) return;
    this._nativeKey = key;
    this._nativeLast = now;
    const payload = {
      title: t.title || '',
      artist,
      album,
      artwork: t.artwork || '',
      playing,
      live: !!t.live,
      duration,
      position,
    };
    try { b.updateMedia(JSON.stringify(payload)); } catch { /* ignore */ }
  }

  _onNativeMedia(msg) {
    const action = msg && msg.action;
    if (action === 'play') this.play();
    else if (action === 'pause') this.pause();
    else if (action === 'toggle') this.toggle();
    else if (action === 'next') this.next(false);
    else if (action === 'prev') this.prev();
    else if (action === 'seek' && msg.position != null) this.seek(Number(msg.position) || 0);
  }

  _updateMediaSession() {
    if (this._nativeMedia()) return;
    if (!('mediaSession' in navigator)) return;
    const t = this.current;
    if (!t) return;
    const artwork = t.artwork ? [{ src: t.artwork, sizes: '480x480', type: 'image/jpeg' }] : [];
    const album = t.album || (t.source === 'radio' ? "Android's music Radio"
      : t.source === 'youtube' ? 'YouTube'
        : t.source === 'archive' ? 'Internet Archive'
          : "Android's music");
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title,
        artist: t.artist,
        album,
        artwork,
      });
    } catch { /* not critical */ }
  }
}
