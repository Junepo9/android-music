/* Sonora — YouTube IFrame engine (the official YouTube player).
   It is only loaded when the user plays a YouTube track.
*/

let apiPromise = null;

function loadApi() {
  if (window.YT && typeof window.YT.Player === 'function') return Promise.resolve();
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') { try { prev(); } catch { /* ignore */ } }
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => { apiPromise = null; reject(new Error('YouTube player did not load. Check your connection.')); };
    document.head.append(s);
  });
  return apiPromise;
}

export class YouTubeEngine {
  constructor(container, handlers = {}) {
    this.container = container;
    this.handlers = handlers;
    this.player = null;
    this.ready = false;
    this.videoId = null;
  }

  init() {
    if (this.player) return Promise.resolve();
    if (!this.container) return Promise.reject(new Error('YouTube player box is missing.'));
    return loadApi().then(() => new Promise((resolve, reject) => {
      const host = this.container;
      host.replaceChildren();
      const target = document.createElement('div');
      host.append(target);
      let settled = false;
      const done = (ok, err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) resolve(); else reject(err);
      };
      const timer = setTimeout(() => done(false, new Error('YouTube player took too long to load.')), 15000);
      try {
        this.player = new window.YT.Player(target, {
          width: '100%',
          height: '100%',
          videoId: '',
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            iv_load_policy: 3,
            origin: location.origin,
          },
          events: {
            onReady: () => {
              this.ready = true;
              done(true);
              if (typeof this.handlers.onReady === 'function') this.handlers.onReady();
            },
            onStateChange: (e) => {
              if (typeof this.handlers.onState === 'function') this.handlers.onState(e && e.data);
            },
            onError: (e) => {
              if (typeof this.handlers.onError === 'function') this.handlers.onError(e && e.data);
            },
          },
        });
      } catch (err) {
        done(false, err);
      }
    }));
  }

  async load(videoId, autoplay) {
    await this.init();
    this.videoId = videoId;
    if (autoplay) this.player.loadVideoById({ videoId, startSeconds: 0 });
    else this.player.cueVideoById({ videoId, startSeconds: 0 });
  }

  play() {
    try { if (this.player) this.player.playVideo(); } catch { /* ignore */ }
  }

  pause() {
    try { if (this.player) this.player.pauseVideo(); } catch { /* ignore */ }
  }

  stop() {
    this.videoId = null;
    try { if (this.player && this.ready) this.player.stopVideo(); } catch { /* ignore */ }
  }

  seek(seconds) {
    try { if (this.player && this.ready) this.player.seekTo(seconds, true); } catch { /* ignore */ }
  }

  setVolume(v) {
    try { if (this.player) this.player.setVolume(Math.round(Math.max(0, Math.min(1, v)) * 100)); } catch { /* ignore */ }
  }

  getTime() {
    try { return (this.player && this.player.getCurrentTime && this.player.getCurrentTime()) || 0; } catch { return 0; }
  }

  getDuration() {
    try { return (this.player && this.player.getDuration && this.player.getDuration()) || 0; } catch { return 0; }
  }
}
