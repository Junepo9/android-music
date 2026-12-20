/* Android's music — shared OAuth 2.0 helper (PKCE).
   - Website / PWA: opens a popup. Google and Spotify redirect to oauth/callback.html,
     which posts the result back to this window.
   - APK: Google blocks embedded WebViews, so the AndroidMusic bridge opens the
     system browser (Chrome Custom Tab / default browser). The callback page sends
     the result back with the androidmusic://oauth/callback deep link, and
     MainActivity passes it to window.__androidOAuth.
*/

/** True when the APK bridge can open the system browser. */
export function canOpenExternal() {
  return typeof window !== 'undefined'
    && !!(window.AndroidMusic && typeof window.AndroidMusic.openUrl === 'function');
}

/** True when the APK bridge can open the embedded browser. */
export function canOpenEmbedded() {
  return typeof window !== 'undefined'
    && !!(window.AndroidMusic && typeof window.AndroidMusic.openAuthBrowser === 'function');
}

/** The redirect URL that Google and Spotify must allow. */
export function callbackUrl() {
  try { return new URL('./oauth/callback.html', location.href).href; }
  catch { return 'https://junepo9.github.io/android-music/oauth/callback.html'; }
}

function base64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Random URL-safe text. */
export function randomToken(len = 24) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

/** PKCE verifier and S256 challenge. */
export async function makePkce() {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/** Read code / error / state from a callback URL (query or hash). */
export function parseAuthResult(href) {
  let url;
  try { url = new URL(href); } catch { return { code: '', state: '', error: '', errorDescription: '' }; }
  const q = url.searchParams;
  const h = new URLSearchParams(url.hash.replace(/^#/, ''));
  const get = (k) => q.get(k) || h.get(k) || '';
  return {
    code: get('code'),
    state: get('state'),
    error: get('error'),
    errorDescription: get('error_description'),
  };
}

function errorText(res) {
  if (res.error === 'access_denied') return 'Sign-in was cancelled.';
  return res.errorDescription || res.error || 'Sign-in failed.';
}

function deliver(pending, href) {
  const res = parseAuthResult(href);
  const list = Object.values(pending);
  // State validation: reject on mismatch instead of silently resolving.
  if (res.state && !pending[res.state] && list.length) {
    for (const k of Object.keys(pending)) {
      const e = pending[k];
      delete pending[k];
      clearTimeout(e.timer);
      if (e.cleanup) e.cleanup();
      try { e.reject(new Error('Sign-in check failed (state mismatch). Try again.')); } catch { /* ignore */ }
    }
    return;
  }
  const entry = (res.state && pending[res.state]) || (list.length === 1 ? list[0] : null);
  if (!entry) return;
  if (res.state && pending[res.state]) delete pending[res.state];
  else for (const k of Object.keys(pending)) delete pending[k];
  clearTimeout(entry.timer);
  if (entry.cleanup) entry.cleanup();
  if (res.error) entry.reject(new Error(errorText(res)));
  else if (!res.code) entry.reject(new Error('Sign-in did not return a code. Try again.'));
  else entry.resolve(res);
}

/* The APK deep link arrives through MainActivity at any time. Install one dispatcher. */
function ensureApkDispatcher() {
  if (typeof window === 'undefined') return;
  if (!window.__androidOAuthPending) window.__androidOAuthPending = {};
  if (!window.__androidOAuth) {
    window.__androidOAuth = (href) => {
      try { deliver(window.__androidOAuthPending, String(href || '')); } catch { /* ignore */ }
    };
  }
}

/* The embedded browser result arrives through MainActivity at any time. Install one dispatcher. */
function ensureEmbeddedDispatcher() {
  if (typeof window === 'undefined') return;
  if (!window.__androidEmbeddedOAuthPending) window.__androidEmbeddedOAuthPending = {};
  if (!window.handleNativeOAuthCallback) {
    window.handleNativeOAuthCallback = (href) => {
      try { deliver(window.__androidEmbeddedOAuthPending, String(href || '')); } catch { /* ignore */ }
    };
  }
}

/**
 * Open the sign-in page and wait for the callback.
 * Resolves { code, state }, or rejects with an Error.
 */
export function runAuth({ url, state, redirect, timeoutMs = 180000, popupName = 'sonora-auth', embedded = false, provider = '' }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    if (embedded && canOpenEmbedded()) {
      ensureEmbeddedDispatcher();
      const pending = window.__androidEmbeddedOAuthPending;
      const entry = {
        resolve: (v) => done(resolve, v),
        reject: (e) => done(reject, e),
        timer: 0,
        cleanup: null,
      };
      entry.timer = setTimeout(() => {
        if (pending[state]) delete pending[state];
        done(reject, new Error('Sign-in took too long. Try again.'));
      }, timeoutMs);
      pending[state] = entry;
      try {
        const opened = window.AndroidMusic.openAuthBrowser(url, provider || '');
        if (opened === false) {
          delete pending[state];
          clearTimeout(entry.timer);
          done(reject, new Error('Could not open the browser. Try again.'));
        }
      } catch {
        delete pending[state];
        clearTimeout(entry.timer);
        done(reject, new Error('Could not open the browser. Try again.'));
      }
      return;
    }

    if (canOpenExternal()) {
      ensureApkDispatcher();
      const pending = window.__androidOAuthPending;
      const entry = {
        resolve: (v) => done(resolve, v),
        reject: (e) => done(reject, e),
        timer: 0,
        cleanup: null,
      };
      entry.timer = setTimeout(() => {
        if (pending[state]) delete pending[state];
        done(reject, new Error('Sign-in took too long. Try again.'));
      }, timeoutMs);
      pending[state] = entry;
      try {
        const opened = window.AndroidMusic.openUrl(url);
        if (opened === false) {
          delete pending[state];
          clearTimeout(entry.timer);
          done(reject, new Error('Could not open the browser. Try again.'));
        }
      } catch {
        delete pending[state];
        clearTimeout(entry.timer);
        done(reject, new Error('Could not open the browser. Try again.'));
      }
      return;
    }

    const popup = window.open('about:blank', popupName, 'width=520,height=660,menubar=no,toolbar=no');
    if (!popup) {
      done(reject, new Error('Allow pop-ups for this page, then try again.'));
      return;
    }
    try { popup.location.href = url; } catch { /* ignore */ }

    const onMessage = (ev) => {
      if (ev.origin !== location.origin) return;
      const d = ev.data;
      if (!d || typeof d !== 'object' || d.type !== 'sonora-oauth' || typeof d.href !== 'string') return;
      const res = parseAuthResult(d.href);
      if (res.state !== state) return;
      finish();
      if (res.error) reject(new Error(errorText(res)));
      else if (!res.code) reject(new Error('Sign-in did not return a code. Try again.'));
      else resolve(res);
    };
    const cleanup = () => {
      clearInterval(timer);
      clearTimeout(deadline);
      window.removeEventListener('message', onMessage);
      try { if (!popup.closed) popup.close(); } catch { /* ignore */ }
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
    };
    window.addEventListener('message', onMessage);
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };
    const timer = setInterval(() => {
      if (popup.closed) { fail('Sign-in window closed.'); return; }
      let href = '';
      try { href = popup.location.href; } catch { return; } // still on the provider page
      if (!href || !href.startsWith(redirect)) return;
      const res = parseAuthResult(href);
      if (!res.error && !res.code) return; // not back from the provider yet
      if (res.state !== state) { fail('Sign-in check failed. Try again.'); return; }
      cleanup();
      if (settled) return;
      settled = true;
      if (res.error) reject(new Error(errorText(res)));
      else resolve(res);
    }, 350);
    const deadline = setTimeout(() => fail('Sign-in took too long. Try again.'), timeoutMs);
  });
}
