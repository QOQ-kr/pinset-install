// 정적 교재 파일(/books/...)은 로그인한 사용자만 받을 수 있습니다.
// 파일마다 DB를 조회하면 느려지므로, 확인된 세션은 이 서버 인스턴스 메모리에 60초간 기억합니다.
// (계정 비활성화·로그아웃은 최대 60초 늦게 반영될 수 있습니다)
const OK = new Map();
async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
export async function onRequest({ request, env }) {
  const m = (request.headers.get('cookie') || '').match(/(?:^|; )pk_session=([^;]+)/);
  if (!m) return new Response('login required', { status: 401 });
  const hash = await sha256hex(m[1]);
  const now = Date.now();
  if (!((OK.get(hash) || 0) > now)) {
    const row = await env.DB.prepare('SELECT 1 AS ok FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1').bind(hash, now).first();
    if (!row) { OK.delete(hash); return new Response('login required', { status: 401 }); }
    if (OK.size > 500) OK.clear();
    OK.set(hash, now + 60000);
  }
  return env.ASSETS.fetch(request);
}
