# Android's music — Free Music (WIP / Beta)

> **Status: Work in progress (beta).** This project is not finished. Features may
> break, change, or be removed. Use at your own risk.

A free music web app (PWA). Play full songs from Audius, live shows from the
Internet Archive, radio stations from around the world, Spotify and YouTube
Music catalogs, and your own files. Songs save for offline play in the APK.

## v1.0.30 highlights

- YouTube and YouTube Music play audio only. The app resolves an audio-only
  stream and never loads a YouTube watch page, video stream or video ad.
- Original-song search ranks the canonical studio track first. It uses Deezer,
  iTunes and MusicBrainz metadata, YouTube Music Songs search (WEB_REMIX) and
  Piped/Invidious fallbacks, and filters covers, karaoke, remixes and spam.
- Fixed YouTube Music liked count and liked-song loading through multiple
  browse IDs (`FEmusic_liked_videos`, `VLLM`, `LM`) with key logging.
- Spotify embedded login supports popups, clean Chrome Mobile UA, cookie and
  token capture, `/v1/me` validation and clear step/HTTP diagnostics.
- Liquid Glass UI rework: floating glass capsules, rim highlights, adaptive
  track tint, morphing tab pill, press springs, sheet slide-up and list stagger.
  Live blur is limited to two small chrome surfaces (mini-player and tab bar).
- True low-end performance: automatic low-end/Lite glass mode, FPS watchdog,
  no blur/filters/animations in Lite mode, 1-second progress updates, smaller
  artwork, settings that persist, and exact low-end reason plus FPS diagnostics.

Live site: https://junepo9.github.io/android-music/
Preview site: https://hey-h5mb1d-preview.freebuff.site/

## Features

- Trending and popular tracks from Audius (free, full songs).
- Search songs and artists.
- Live shows from the Internet Archive.
- Radio stations from around the world.
- Deezer Top 100 chart (optional plugin).
- YouTube Music integration with your Google account (optional).
- Accounts & Sign-In hub: link Google and/or Spotify to one app profile.
  These are separate services, so you sign in to each one you want to use.
- Plugin Manager: built-in provider modules (Audio, Lyrics, Catalog, Radio,
  Recommendations) with install, disable and priority controls.
- Offline caching of songs in the APK.
- Installable as a PWA (Add to Home Screen).
- Android APK (beta, WebView wrapper) built by GitHub Actions.

## OAuth callback

Google and Spotify sign-in use OAuth 2.0 Authorization Code + PKCE (no client
secret in the app). The redirect URL is:

    https://junepo9.github.io/android-music/oauth/callback.html

- In a browser, the page posts the result back to the app popup.
- In the APK, Google blocks embedded WebViews, so the app opens the system
  browser and the callback page returns with the `androidmusic://oauth/callback`
  deep link.

Add that redirect URL in your Google OAuth client and in your Spotify app
settings.

## Tech

- Plain HTML, CSS, and JavaScript (ES modules). No build step.
- Service worker for offline support.
- Audius API for music, Deezer/Spotify/YouTube for catalog, Radio Browser for
  stations, Internet Archive for shows, LRCLIB for lyrics.
- Plugin registry: `js/plugins.js` (built-in modules only; no remote code).
- Android app: minimal WebView wrapper, built in CI (see `.github/workflows/`).

## Run locally

Open `index.html` in a browser, or serve the folder with any static server:

    npx serve .

## Android APK (beta)

A real Android APK is built by the `Build Android APK` GitHub Actions workflow
and attached to a release (latest: v1.0.30, `app-release.apk`). It is a WebView
wrapper around the web app (beta quality).

Download: https://github.com/Junepo9/android-music/releases/latest

To build it yourself: run the workflow from the Actions tab, or trigger it by
pushing a `v*` tag.

## Deploy

- GitHub Pages: push to `main`; Pages serves the root.
- Freebuff Sites: deploy `freebuff-sites-build/` with its `manifest.json`.

## License

See repository for license details.

## Credits

Beta tester: JamesBryan00 , Creator:Junep09
