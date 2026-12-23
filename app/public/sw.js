const CORE = 'pinset-core-v22';
const DATA = 'pinset-data-v1'; // 문항 데이터·이미지 묶음 (버전을 올려도 지우지 않음)
// 앱 화면은 './' 하나로만 저장합니다. index.html 은 서버가 './' 로 돌려보내는데, 그렇게 이동된 응답은 브라우저가 화면으로 열어 주지 않습니다.
const PRE = ['./', 'books.json', 'tailwind.css', 'fonts.css', 'jszip.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs',   // PDF 해설용 (글꼴·문자표 cmaps/standard_fonts 는 처음 쓸 때 저장)
  'fonts/Pretendard-Regular.woff2', 'fonts/Pretendard-Medium.woff2', 'fonts/Pretendard-SemiBold.woff2', 'fonts/Pretendard-Bold.woff2', 'fonts/Pretendard-ExtraBold.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CORE).then(c => c.addAll(PRE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter(k => k.startsWith('pinset-core-') && k !== CORE).map(k => caches.delete(k)));
    // 예전 방식(40문항 묶음, 파일명 두 자리 번호)의 저장분은 더 이상 쓰이지 않으므로 정리 (서버 교재 이미지 등은 유지)
    try { const c = await caches.open(DATA); for (const r of await c.keys()) { if (/\/[pe]\d{2}\.json$/.test(new URL(r.url).pathname)) await c.delete(r); } } catch (_) {}
    await self.clients.claim();
  })());
});

const isPack = (u) => /\/(?:books\/[^/]+\/)?[pe]\d+\.json$/.test(u.pathname);
const isBookData = (u) => /\/(?:books\/[^/]+\/)?data\.json$/.test(u.pathname);

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
// 화면 열기: 온라인이면 서버에서, 끊겼으면 어떤 주소(/index.html 등)로 열어도 저장해 둔 앱 화면을 돌려줍니다.
async function openPage(req, url) {
  const cache = await caches.open(CORE);
  try {
    const res = await fetch(req);
    if (res.ok && !res.redirected && url.pathname === new URL('./', self.registration.scope).pathname) cache.put('./', res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match('./');
    if (hit) return hit;
    throw err;
  }
}
async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/s/')) return;   // 공유 카드 페이지는 항상 서버에서 직접
  if (url.pathname.startsWith('/api/')) {
    // 개인 데이터(로그인 정보·상태·질문)는 캐시하지 않고, 교재 목록·문항·이미지만 오프라인용으로 보관
    if (/^\/api\/img\//.test(url.pathname)) { e.respondWith(cacheFirst(req, DATA)); return; }
    if (/^\/api\/books(\/[^/]+\/items)?$/.test(url.pathname)) { e.respondWith(networkFirst(req, DATA)); return; }
    return;
  }
  if (isPack(url)) { e.respondWith(cacheFirst(req, DATA)); return; }
  if (isBookData(url)) { e.respondWith(networkFirst(req, DATA)); return; }
  if (req.mode === 'navigate') {
    e.respondWith(openPage(req, url));
    return;
  }
  e.respondWith(networkFirst(req, CORE));
});
