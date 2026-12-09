// Service Worker：版本常量 + cache:'reload' 安装 + Cache-First 极速离线策略（v5.0：预缓存全部三方案 JSON + lab-parser.js，满足 E3、W1、W2）
const SW_VERSION = '5.0.1';
const CACHE_NAME = `all-tracker-static-v${SW_VERSION}`;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './data/protocol.json',
  './data/protocol-lr.json',
  './data/protocol-t.json',
  './data/demo-patients.json',
  './js/app.js',
  './js/constants.js',
  './js/db.js',
  './js/derive.js',
  './js/lab-parser.js',
  './js/ics.js',
  './js/ui.js',
  './js/views/protocol-ref.js',
  './js/views/home.js',
  './js/views/detail.js',
  './js/views/detail-modals.js',
  './js/views/patient-chemo.js',
  './js/views/patient-complications.js',
  './js/views/patient-profile.js',
  './js/views/patient-form.js',
  './js/views/calendar.js',
  './js/views/patients.js',
  './js/views/settings.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          PRECACHE_ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' })))
        )
      )
      .then(() => {
        if (!self.registration.active) {
          return self.skipWaiting();
        }
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Cache-First 策略：病房弱网/离线秒开；版本更新由 SW_VERSION + updateViaCache:'none' + SKIP_WAITING 横幅驱动
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        })
        .catch(() => {
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return Response.error();
        });
    })
  );
});
