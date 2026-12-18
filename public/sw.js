const CACHE_NAME = 'stocksync-pro-static-v3';
const STATIC_ASSETS = [
  '/icons/icon.svg',
  '/icons/icon-maskable.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/manifest.webmanifest',
];

// Rutas sensibles o autenticadas administrativas que nunca deben guardarse en Cache Storage
const NO_CACHE_ROUTE_PREFIXES = [
  '/admin',
  '/discrepancias',
  '/onboarding',
  '/servidores',
  '/login',
  '/compartir',
  '/api/',
];

function isNoCacheRoute(pathname) {
  return NO_CACHE_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(STATIC_ASSETS.map((url) => cache.add(url)))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (type === 'CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
  }
});

// Background Sync: cuando el navegador detecta reconexión, avisa a las pestañas activas para vaciar la cola IndexedDB
self.addEventListener('sync', (event) => {
  if (event.tag === 'stocksync-offline-queue') {
    event.waitUntil(
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
          clients.forEach((client) => {
            client.postMessage({ type: 'TRIGGER_SYNC' });
          });
        })
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Nunca interceptar mutaciones (POST/PUT/DELETE, Server Actions) ni APIs
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Cache-first para assets estáticos inmutables de Next.js, iconos y manifest
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // Network-first para navegación (cachea módulos operativos para uso offline en bodega, nunca rutas admin/sensibles)
  if (request.mode === 'navigate') {
    const cacheable = !isNoCacheRoute(url.pathname);
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (cacheable && response.ok && response.type === 'basic') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(async () => {
          if (cacheable) {
            const cached =
              (await caches.match(request)) ||
              (await caches.match(url.pathname)) ||
              (await caches.match('/'));
            if (cached) return cached;
          }
          return new Response(
            '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin conexión | StockSync Pro</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0a;color:#e4e4e7;font-family:system-ui,sans-serif;padding:24px;text-align:center}.card{max-width:420px;background:#141416;border:1px solid #27272a;border-radius:16px;padding:24px}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#a1a1aa;margin:0 0 16px;line-height:1.5}button{background:#0891b2;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-weight:600;cursor:pointer}</style></head><body><div class="card"><h1>Sin conexión a internet</h1><p>Esta vista aún no estaba guardada en caché local. Los conteos y auditorías guardados offline permanecen seguros en tu dispositivo y se sincronizarán automáticamente al recuperar cobertura.</p><button onclick="location.reload()">Reintentar</button></div></body></html>',
            {
              status: 503,
              statusText: 'Service Unavailable',
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }
          );
        })
    );
  }
});
