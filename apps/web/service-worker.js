// This worker is only built for production. Multiple Pages projects share an origin.
const scope = self.registration.scope;
const prefix = 'tracepilot:' + scope + ':';
const version = prefix + '__REVISION__';
const assets = new Set(__ASSETS__.map((name) => new URL(name, scope).href));
const shell = new URL('index.html', scope).href;
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(version)
            .then((cache) => cache.addAll([...assets].map((url) => new Request(url, { cache: 'reload' })))),
    );
});
// Let a waiting update activate only after the old tabs close. Never interrupt a run.
self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const old = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== version);
            await Promise.all(old.map((key) => caches.delete(key)));
            await self.clients.claim();
        })(),
    );
});
self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    const home = request.mode === 'navigate' && [scope, shell].includes(url.origin + url.pathname);
    if (!home && !assets.has(url.href)) return;
    event.respondWith(
        (async () => {
            const cache = await caches.open(version);
            return (await cache.match(home ? shell : url.href)) || fetch(request);
        })(),
    );
});
