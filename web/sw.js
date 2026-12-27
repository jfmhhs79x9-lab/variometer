// Network first so updates arrive, saved copy when offline. Recordings never pass through here.
const NAME = 'variometer-11';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', ...['analysis', 'app', 'capture-worklet', 'compat', 'draw', 'dsp', 'es', 'i18n', 'link', 'native', 'phone', 'recorder', 'report', 'review', 'rows', 'sensors', 'store', 'words', 'zip'].map(f => `js/${f}.js`), ...['Light', 'Regular', 'SemiBold'].map(f => `fonts/fira-${f}.woff`), 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(k => k.put(e.request, c))); } return r; }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('./') : Response.error())));
});
