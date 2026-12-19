/* Sonora — service worker. */
const VERSION = 'sonora-shell-v7';
const AUDIO_CACHE = 'sonora-audio-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(['./'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
