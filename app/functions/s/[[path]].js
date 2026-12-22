// 공유 카드 보기 (/s/<토큰>) — 로그인 없이 열리지만, 추측할 수 없는 토큰이 있어야 하고
// 카드 이미지 한 장(문제·선생님 답변·해설)만 보여 줍니다. 학생 이름·질문·다른 문항은 어디에도 없습니다.
const NOINDEX = { 'x-robots-tag': 'noindex, nofollow, noarchive', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (status, title, inner, head = '') => new Response(
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>${head}
<style>body{margin:0;background:#f3f4f6;font-family:'Malgun Gothic','Apple SD Gothic Neo',system-ui,sans-serif;color:#111827}.w{max-width:760px;margin:0 auto;padding:16px}.c{background:#fff;border-radius:16px;box-shadow:0 2px 10px rgba(15,23,42,.08);overflow:hidden}.c img{display:block;width:100%;height:auto}.n{font-size:12px;color:#6b7280;margin:12px 4px;line-height:1.6}a.b{display:inline-block;margin-top:8px;background:#111827;color:#fff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 16px;border-radius:10px}.m{padding:48px 20px;text-align:center;font-size:15px;line-height:1.8}</style></head><body><div class="w">${inner}</div></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache', ...NOINDEX } });

export async function onRequest({ request, env, params }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
  const parts = [].concat(params.path || []);
  const token = parts[0] || '';
  const wantImg = parts[1] === 'img' && parts.length === 2;
  if (!/^[a-f0-9]{48}$/.test(token) || (parts.length > 1 && !wantImg) || parts.length > 2 || !env.DB) {
    return page(404, '찾을 수 없음', '<div class="c"><div class="m">없는 주소입니다.</div></div>');
  }
  let row = null;
  try { row = await env.DB.prepare(wantImg ? 'SELECT title, type, data, expires FROM shares WHERE token = ?' : 'SELECT title, expires FROM shares WHERE token = ?').bind(token).first(); } catch (_) {}
  if (!row) return page(404, '찾을 수 없음', '<div class="c"><div class="m">없거나 폐기된 링크입니다.</div></div>');
  if (row.expires < Date.now()) return page(410, '만료된 링크', '<div class="c"><div class="m">유효 기간이 지난 링크입니다.<br>선생님께 다시 요청하세요.</div></div>');
  if (wantImg) {
    const bytes = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : Uint8Array.from(row.data);
    return new Response(request.method === 'HEAD' ? null : bytes, { headers: { 'content-type': row.type, 'cache-control': 'private, max-age=600', ...NOINDEX } });
  }
  const origin = new URL(request.url).origin;
  const img = `${origin}/s/${token}/img`;
  const days = Math.max(1, Math.ceil((row.expires - Date.now()) / 86400000));
  const head = `<meta property="og:type" content="website"><meta property="og:title" content="${esc(row.title)}"><meta property="og:description" content="핀셋질문 · 선생님 답변 카드"><meta property="og:image" content="${img}">`;
  return page(200, row.title, `<div class="c"><img src="${img}" alt="${esc(row.title)}"></div><div class="n">${esc(row.title)} · 선생님 답변 카드<br>이 링크는 약 ${days}일 뒤 사라집니다.</div><a class="b" href="${img}" download="answer-card">이미지 저장</a>`, head);
}
