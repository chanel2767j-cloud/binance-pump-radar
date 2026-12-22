/* 선물 급등 레이더 v11 — 서비스워커 (오프라인 셸 캐시) */
const CACHE = 'bpr-v11-20261222';
const SHELL = ['./', './index.html', './radar-core.js', './seed.js', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    /* 같은 출처(rsxdrop.com)의 다른 앱 캐시는 건드리지 않고, 이 앱의 옛 캐시(bpr-*)만 지운다 */
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k.indexOf('bpr-') === 0).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 외부 API 요청은 그대로 네트워크로

  // 페이지(HTML): 네트워크 우선, 실패 시 캐시(오프라인 셸)
  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('index.html')) {
    e.respondWith(
      fetch(req).then((r) => {
        const c = r.clone();
        caches.open(CACHE).then((cc) => cc.put('./index.html', c)).catch(() => {});
        return r;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }
  // 정적 파일: 캐시 우선
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((r) => {
      if (r && r.ok) { const c = r.clone(); caches.open(CACHE).then((cc) => cc.put(req, c)).catch(() => {}); }
      return r;
    }))
  );
});
