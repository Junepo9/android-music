# Android's music — Free Music

A free music web app (PWA). Play full songs from Audius, live shows from the Internet Archive, radio stations from around the world, and your YouTube Music library. Songs save for offline play.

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

## Tech

- Plain HTML, CSS, and JavaScript (ES modules). No build step.
- Service worker for offline support.
- Audius API for music, Radio Browser for stations, Internet Archive for shows.

## Run locally

Open `index.html` in a browser, or serve the folder with any static server:

    npx serve .

## Deploy

- GitHub Pages: push to `main`; Pages serves the root.
- Freebuff Sites: deploy `freebuff-sites-build/` with its `manifest.json`.

## License

See repository for license details.
