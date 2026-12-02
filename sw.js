/* 이목구비 · 홈 화면 앱 셸 캐시
 * 새 배포가 있으면 먼저 네트워크에서 받아 옵니다 (온라인일 때 항상 최신).
 * 네트워크가 없을 때만 마지막으로 받아 둔 화면을 보여 줍니다.
 */
const CACHE = 'lf-test-shell-v1';
const SHELL = [
  './', './app.js', './manifest.webmanifest',
  './vendor/react.js', './vendor/react-dom.js', './vendor/peerjs.min.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/')) return;      // 서버는 항상 네트워크
  if (u.pathname.startsWith('/rt/')) return;       // 중계 대리(대화 내용)는 캐시하지 않음

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./') : undefined)))
  );
});
