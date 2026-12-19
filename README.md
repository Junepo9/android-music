# Android's music — Free Music (WIP / Beta)

> **Status: Work in progress (beta).** This project is not finished. Features may
> break, change, or be removed. Use at your own risk.

A free music web app (PWA). Play full songs from Audius, live shows from the
Internet Archive, radio stations from around the world, and your YouTube Music
library. Songs save for offline play.

Live site: https://junepo9.github.io/android-music/
Preview site: https://hey-h5mb1d-preview.freebuff.site/

## Features

- Trending and popular tracks from Audius (free, full songs).
- Search songs and artists.
- Live shows from the Internet Archive.
- Radio stations from around the world.
- YouTube Music integration with your Google account (optional).
- Offline caching of songs.
- Installable as a PWA (Add to Home Screen).
- Android APK (beta, WebView wrapper) built by GitHub Actions.

## Tech

- Plain HTML, CSS, and JavaScript (ES modules). No build step.
- Service worker for offline support.
- Audius API for music, Radio Browser for stations, Internet Archive for shows.
- Android app: minimal WebView wrapper, built in CI (see `.github/workflows/`).

## Run locally

Open `index.html` in a browser, or serve the folder with any static server:

    npx serve .

## Android APK (beta)

A real Android APK is built by the `Build Android APK` GitHub Actions workflow
and attached to the latest release (`app-release.apk`). It is a WebView
wrapper around the web app (beta quality). The APK loads the GitHub Pages site.

Download: https://github.com/Junepo9/android-music/releases/latest

To build it yourself: run the workflow from the Actions tab, or trigger it by
pushing a `v*` tag.

## Deploy

- GitHub Pages: push to `main`; Pages serves the root.
- Freebuff Sites: deploy `freebuff-sites-build/` with its `manifest.json`.

## License

See repository for license details.
