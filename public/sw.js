const VERSION = 'wenura-private-v100';
const CACHE = VERSION + ':' + self.registration.scope;
const ASSETS = [
  'icons/depot.svg','icons/wallet.svg','index.html','style.css?v=96','mobile.css?v=100','workflow.js','app.js?v=97','payments.js?v=95','stock.js?v=92','pwa.js','oms.png','onesam.png','x-pert.png',
  'oms-collection.jpg',
  'workspace-config.js','offline-vault.js','workspace-api.js','workspace.js?v=94',
  'spark-catalogue.js','private-drive.js','spark-workspace.js?v=76','product-series.js',
  'manifest.webmanifest',
  'icons/icon.svg','icons/icon-192.png','icons/icon-512.png','icons/apple-touch-icon.png'
];
const scope = new URL(self.registration.scope);
const staticURLs = ASSETS.map(asset => new URL(asset, scope).href);

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(ASSETS);
  if (self.skipWaiting) await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names.filter(name => name !== CACHE && name.endsWith(':' + scope.href) &&
    /^(wenura-private-|purchasing-control-|charger-flow-)/.test(name)).map(name => caches.delete(name)));
  await self.clients.claim();
})()));

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const index = new URL('index.html', scope);
  const shell = event.request.mode === 'navigate' && url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === index.pathname);
  if (!shell && !staticURLs.includes(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request, {cache:'no-cache'});
      // Cache only the published shell assets. API responses never reach this handler.
      if (response.ok && !response.redirected) await cache.put(shell ? index.href : url.href, response.clone());
      return response;
    } catch {
      return (await cache.match(shell ? index.href : url.href)) || Response.error();
    }
  })());
});

