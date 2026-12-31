/* Service worker: opens the page without a connection.
   Every request goes to the network first, and the stored copy is used only when there is no answer, so a new version is never kept back. version.json, which tells the page of
   one, and the data API are left alone: the page itself keeps the last forecasts (see "Offline" in index.html), without warnings and observations.
   Stored: the page once for all its addresses, its icons and the outlines of the counties. */
const CACHE = 'meteoron-page';      // GitHub Pages has other sites of the same owner on this origin, so the name tells whose it is
const ROOT = self.registration.scope;
const FILES = ['manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'geo/index.json', 'geo/coast.json'];
const SLOW = 3000;                  // ms: with a weak signal the stored copy is used after this long
const FONTS = 'https://fonts.googleapis.com/';      // the page is not drawn before this answer, so with a weak signal it goes without: the device's own font is used
const wait = () => new Promise((r) => setTimeout(r, SLOW));

/* What a request is stored under: the page for its own addresses, a file without its query; null: not handled here */
function keyOf({ method, mode, url }) {
  const { href } = Object.assign(new URL(url), { search: '', hash: '' });
  if (method !== 'GET' || !href.startsWith(ROOT)) return null;
  const path = href.slice(ROOT.length);
  if (mode === 'navigate') return /^((index|lab|sources|privacy)(\.html)?\/?)?$/.test(path) ? ROOT : null;
  return /^(manifest\.webmanifest$|icons\/|geo\/)/.test(path) ? href : null;
}

async function answer(request, key, event) {
  const cache = await caches.open(CACHE), stored = () => cache.match(key);
  const fresh = fetch(request).then(async (res) => {
    if (res.ok && !res.redirected) await cache.put(key, res.clone());
    return res;
  });
  event.waitUntil(fresh.catch(() => {}));      // a late answer is stored for the next time
  const late = wait().then(stored).then((res) => res || fresh);
  try {
    const res = await Promise.race([fresh, late]);
    return res.status >= 500 ? await stored() || res : res;
  } catch (e) {
    const res = await stored();
    if (res) return res;
    throw e;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.add(new Request(ROOT, { cache: 'no-cache' }));
    /* The rest is not needed to open the page, so a missing file does not stop the installation; it is stored when it is asked for */
    const counties = await fetch(`${ROOT}geo/index.json`).then((r) => r.json()).then(Object.values, () => []);
    await Promise.allSettled([...FILES, ...counties.map((id) => `geo/${id}.json`)].map((file) => cache.add(ROOT + file)));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event, key = keyOf(request);
  if (key) event.respondWith(answer(request, key, event));
  else if (request.url.startsWith(FONTS)) event.respondWith(Promise.race([fetch(request), wait().then(() => Response.error())]));
});
