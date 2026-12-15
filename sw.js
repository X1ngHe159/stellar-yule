/* 星穹之树 · Service Worker
 * 首次访问后把整个应用外壳缓存到本地，断网也能打开并游玩。
 * 页面导航走网络优先（保证拿到最新版本），静态资源走缓存优先并在后台更新。
 */
'use strict';

var VERSION = 'stellar-yule-v1';
var CACHE_PREFIX = 'stellar-yule-';
var APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/geometry.js',
  './js/shaders.js',
  './js/renderer.js',
  './js/audio.js',
  './js/app.js',
  './js/pwa.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-64.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return cache.addAll(APP_SHELL);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf(CACHE_PREFIX) === 0 && key !== VERSION) {
          return caches.delete(key);
        }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function putInCache(request, response) {
  if (!response || !response.ok || response.type === 'opaque') return;
  var copy = response.clone();
  caches.open(VERSION).then(function (cache) {
    cache.put(request, copy).catch(function () {});
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // 页面导航：网络优先；断网时用缓存的首页兜底。
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(function (response) {
        putInCache(new Request('./index.html', { cache: 'reload' }), response);
        return response;
      }).catch(function () {
        return caches.match('./index.html').then(function (cached) {
          return cached || caches.match('./');
        });
      })
    );
    return;
  }

  // 静态资源：缓存优先，同时后台刷新。
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(function (cached) {
      var network = fetch(request).then(function (response) {
        putInCache(request, response);
        return response;
      }).catch(function () {
        return cached;
      });
      return cached || network;
    })
  );
});
