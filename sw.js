const CACHE_NAME = 'daily-tracker-v19';
const RUNTIME_CACHE = 'daily-tracker-runtime-v11';
const APP_SHELL = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];

// Pinned CDN assets the app needs to render offline after the first
// online load (Tailwind, Lucide, Chart.js, fonts).
const CDN_HOSTS = [
  'cdn.tailwindcss.com',
  'unpkg.com',
  'cdn.jsdelivr.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
];

self.addEventListener('install', (event) => {
  // No skipWaiting here: the page shows an update prompt first,
  // then posts SKIP_WAITING. Local data is never touched by updates.
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        APP_SHELL.map((url) =>
          fetch(new Request(url, { cache: 'no-store' }))
            .then((res) => (res && res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  // The page hands us the push server config so pushsubscriptionchange
  // can resubscribe without the app being open. Cached, not localStorage
  // (service workers cannot read localStorage).
  if (event.data && event.data.type === 'PUSH_CONFIG') {
    event.waitUntil(
      caches.open('hondas-day-push-config').then((cache) =>
        cache.put('/push-config.json', new Response(JSON.stringify(event.data.config || {}), {
          headers: { 'Content-Type': 'application/json' }
        }))
      ).catch(() => {})
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // CDN runtime cache: stale-while-revalidate so the app shell, styling,
  // icons, charts and fonts keep working offline after one online load.
  if (url.origin !== self.location.origin) {
    if (!CDN_HOSTS.includes(url.hostname)) return;
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const network = fetch(req)
          .then((response) => {
            if (response && (response.status === 200 || response.type === 'opaque')) {
              cache.put(req, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  const isHtmlOrManifest =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/manifest.json');
  const isIcon = url.pathname.endsWith('.png');

  const netReq = isHtmlOrManifest
    ? new Request(req.url, { cache: 'no-store', credentials: 'same-origin' })
    : isIcon
      ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      : req;

  event.respondWith(
    fetch(netReq)
      .then((response) => {
        if (response && response.status === 200 && !url.search.includes('drive=')) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return (await caches.match('./index.html')) || (await caches.match('./'));
        }
        return Response.error();
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action || data.action || '';
  const targetUrl = data.url || (action
    ? `./?action=${encodeURIComponent(action)}${data.hour !== undefined && data.hour !== '' ? '&hour=' + encodeURIComponent(data.hour) : ''}`
    : './');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('navigate' in client && 'focus' in client) {
          return client.navigate(new URL(targetUrl, self.registration.scope).href)
            .then((c) => (c || client).focus())
            .catch(() => client.focus());
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});

// Periodic Background Sync (where supported/granted): refresh the app shell
// cache. This does not run reminder logic; see README notification limits.
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'hondas-day-refresh') {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        Promise.allSettled(
          APP_SHELL.map((url) =>
            fetch(new Request(url, { cache: 'no-store' }))
              .then((res) => (res && res.ok ? cache.put(url, res) : null))
              .catch(() => null)
          )
        )
      )
    );
  }
});

// Web Push handler: real server push from push/worker.js (Cloudflare),
// delivered by the browser vendor's push service even when the app is
// fully closed. Setup steps: push/README.md.
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (e) {
    payload = { title: "Honda's Day", body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'Daily Tracker';
  const options = {
    body: payload.body || '',
    tag: payload.tag || 'hondas-day-push',
    icon: './icon-192.png',
    badge: './icon-192.png',
    vibrate: [120, 60, 120],
    data: { url: payload.url || './', action: payload.action || '', hour: payload.hour }
  };
  // Action buttons where supported (Android Chrome). Web notifications
  // cannot take typed replies outside the app — tapping opens the
  // quick-log popup inside the app instead.
  if (payload.action === 'log-hour') {
    options.actions = [{ action: 'log-hour', title: payload.lang === 'ar' ? 'تسجيل الساعة' : 'Log hour' }];
  } else if (payload.action && payload.action.startsWith('prayer-')) {
    options.actions = [{ action: payload.action, title: payload.lang === 'ar' ? 'تسجيل الصلاة' : 'Mark prayer' }];
  } else if (payload.action === 'fasting') {
    options.actions = [{ action: 'fasting', title: payload.lang === 'ar' ? 'فتح الصيام' : 'Open fasting' }];
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

// If the push service rotates/expires the subscription, resubscribe with
// the same VAPID key and re-register with the server (config cached by
// the page via the PUSH_CONFIG message above).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open('hondas-day-push-config');
      const res = await cache.match('/push-config.json');
      const config = res ? await res.json().catch(() => null) : null;
      if (!config || !config.serverUrl) return;
      const keyB64 = config.publicKey ||
        (event.oldSubscription && event.oldSubscription.options &&
         event.oldSubscription.options.applicationServerKey
          ? btoa(String.fromCharCode(...new Uint8Array(event.oldSubscription.options.applicationServerKey)))
              .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
          : '');
      if (!keyB64) return;
      const padding = '='.repeat((4 - keyB64.length % 4) % 4);
      const raw = atob((keyB64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
      const applicationServerKey = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) applicationServerKey[i] = raw.charCodeAt(i);
      const subscription = event.newSubscription ||
        await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      const base = String(config.serverUrl).replace(/\/+$/, '');
      await fetch(base + '/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: subscription.toJSON(), prefs: config.prefs || {} })
      });
      if (event.oldSubscription && event.oldSubscription.endpoint !== subscription.endpoint) {
        await fetch(base + '/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: event.oldSubscription.endpoint })
        }).catch(() => {});
      }
    } catch (e) { /* page re-syncs on next open */ }
  })());
});
