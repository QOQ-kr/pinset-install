const CORE = 'pinset-core-v28';
const DATA = 'pinset-data-v1'; // 문항 데이터·이미지 묶음 (버전을 올려도 지우지 않음)
// 앱 화면은 './' 하나로만 저장합니다. index.html 은 서버가 './' 로 돌려보내는데, 그렇게 이동된 응답은 브라우저가 화면으로 열어 주지 않습니다.
const PRE = ['./', 'books.json', 'tailwind.css', 'fonts.css', 'jszip.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs',   // PDF 문제·해설용 (글꼴·문자표 cmaps/standard_fonts 는 처음 쓸 때 저장)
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

// 와이파이는 잡혔는데 인터넷이 안 되면 요청이 실패하지 않고 멈춰 있습니다. 저장본이 있으면 3초만 기다리고,
// 한 번 늦으면 30초 동안은 저장본을 바로 보여 줍니다. 서버 오류(5xx)·사용량 초과(429)일 때도 저장본을 씁니다.
const WAIT = 3000;
let slowUntil = 0;
async function freshOr(e, req, cache, key, opts, canSave) {
  const net = fetch(req).then(res => {
    slowUntil = 0;
    if (res.ok && canSave(res)) cache.put(key, res.clone()).catch(() => {});
    return res;
  });
  const failed = net.catch(() => null);
  const hit = await cache.match(key, opts);
  if (!hit) return net;
  e.waitUntil(failed);   // 늦게라도 도착하면 다음에 쓸 저장본을 새것으로
  const late = new Promise(r => setTimeout(r, Date.now() < slowUntil ? 0 : WAIT, 'late'));
  const res = await Promise.race([failed, late]);
  if (res === 'late') { slowUntil = Date.now() + 30000; return hit; }
  return res && res.status < 500 && res.status !== 429 ? res : hit;
}
const networkFirst = async (e, req, cacheName) => freshOr(e, req, await caches.open(cacheName), req, { ignoreSearch: true }, () => true);
// 화면 열기: 온라인이면 서버에서, 끊겼으면 어떤 주소(/index.html 등)로 열어도 저장해 둔 앱 화면을 돌려줍니다.
const openPage = async (e, req, url) => freshOr(e, req, await caches.open(CORE), './', {}, (res) => !res.redirected && url.pathname === new URL('./', self.registration.scope).pathname);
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
    if (/^\/api\/books(\/[^/]+\/items)?$/.test(url.pathname)) { e.respondWith(networkFirst(e, req, DATA)); return; }
    return;
  }
  if (isPack(url)) { e.respondWith(cacheFirst(req, DATA)); return; }
  if (isBookData(url)) { e.respondWith(networkFirst(e, req, DATA)); return; }
  if (req.mode === 'navigate') {
    e.respondWith(openPage(e, req, url));
    return;
  }
  e.respondWith(networkFirst(e, req, CORE));
});
