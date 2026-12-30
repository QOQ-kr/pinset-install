// 핀셋질문 API (Cloudflare Pages Functions + D1)
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => { if (Uint8Array.fromHex) return Uint8Array.fromHex(h); const d = (c) => (c & 15) + (c > 64 ? 9 : 0), b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = d(h.charCodeAt(i * 2)) << 4 | d(h.charCodeAt(i * 2 + 1)); return b; };
const J = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const ERR = (status, msg) => J({ error: msg }, status);

// 저장 형식: "반복횟수$해시". 반복 횟수는 환경변수 PBKDF2_ITER(기본 25000)로 정하고, 이미 만든 계정은 저장된 값을 그대로 씁니다.
async function derive(password, saltHex, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: iter }, key, 256);
  return hex(bits);
}
const iterOf = (env) => Math.min(100000, Math.max(1000, Number(env.PBKDF2_ITER) || 25000));
async function hashPw(env, password, saltHex) { const it = iterOf(env); return it + '$' + await derive(password, saltHex, it); }
async function checkPw(password, u) {
  const m = String(u.hash).match(/^(\d+)\$(.+)$/);
  const it = m ? Number(m[1]) : 100000;
  return eq(await derive(password, u.salt, it), m ? m[2] : u.hash);
}
async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function eq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function cookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? m[1] : '';
}
async function authUser(request, env) {
  const tok = cookie(request, 'pk_session');
  if (!tok) return null;
  const th = await sha256hex(tok);
  return await env.DB.prepare('SELECT u.id, u.username, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1').bind(th, Date.now()).first();
}
function newSalt() { return hex(crypto.getRandomValues(new Uint8Array(16))); }
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
async function body(request) { try { return await request.json(); } catch (_) { return {}; } }
const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(s);
const okItem = (s) => typeof s === 'string' && s.length > 0 && s.length <= 80 && !/[\/\\]/.test(s);

// 질문 첨부(풀이 사진·필기 스냅샷)와 공유 링크용 표. 기존 설치본에도 자동으로 만들어지도록 처음 쓸 때 한 번 만듭니다.
const Q_FILE_KINDS = ['photo', 'board', 'overlay'];
const Q_FILE_MAX_BYTES = 700000;      // 파일 1개 (브라우저에서 이미 100~300KB로 줄여 보냄)
const Q_FILE_MAX_PER_Q = 5;           // 질문 1개당 첨부 수
const Q_FILE_MAX_PER_USER = 80;       // 학생 1명이 서버에 동시에 둘 수 있는 첨부 수
const Q_FILE_KEEP_DAYS = 30;          // 답변 완료 후 첨부를 보관하는 기간
const SHARE_DAYS = 30;                // 공유 링크 유효 기간
const SHARE_MAX_BYTES = 1500000;
const IMG_TYPES = ['image/webp', 'image/jpeg', 'image/png'];
// 교재 파일(문제 이미지·해설) 저장 위치: DB(D1) 전체 크기가 D1_BOOK_MB(기본 300MB)를 넘지 않는 동안은 D1 의 images 표, 그 뒤로는 R2.
//  - R2 바인딩(FILES)이 없으면 모두 D1 에 넣습니다(300MB 기준 없음, DB 한도 500MB 까지). D1 한 줄에 못 넣는 1.8MB 초과 파일은 공간이 남아도 R2 로 갑니다.
//  - R2 에 있는 파일은 r2_files 표에 한 줄씩 적고, 이미 D1 에 올린 교재는 그대로 D1 에서 읽습니다.
//  - 무료 범위(10GB)를 넘어 요금이 나오지 않도록 합계가 R2_LIMIT_MB(기본 9000MB)에 닿으면 업로드를 거부합니다. 합계는 settings 의 r2_bytes 에 둡니다.
const BOOK_FILE_MAX_BYTES = 1800000;  // D1 에 넣을 때 파일 1개 (한 줄 한도 약 2MB 안쪽)
const R2_FILE_MAX_BYTES = 5000000;    // R2 에 넣을 때 파일 1개
const R2_LIMIT_MB = 9000;
const D1_BOOK_MB = 300;               // R2 를 쓸 때 D1 에 교재 파일을 넣는 기준. 나머지 공간은 학생 기록·문항 목록 몫으로 남깁니다.
const d1BookLimit = (env) => (Number(env.D1_BOOK_MB) || D1_BOOK_MB) * 1e6;
const fileMax = (env) => (env.FILES ? R2_FILE_MAX_BYTES : BOOK_FILE_MAX_BYTES);
const r2Limit = (env) => (Number(env.R2_LIMIT_MB) || R2_LIMIT_MB) * 1e6;
const r2Key = (book, kind, item) => `${book}/${kind}/${item}`;
// 오프라인 저장용 묶음(POST /api/imgs/<교재>): 무료 플랜의 계산 시간(요청당 10ms)과 D1 한 칸 한도(글자로 바꾸면 2배)에 맞춘 크기
const BUNDLE_FILES = 20, BUNDLE_BYTES = 3e6, BUNDLE_D1_FILE = 900000;
const R2_OFF = () => J({ error: '파일 저장소(R2)가 사이트에 연결되어 있지 않습니다. 설치 프로그램에서 사이트를 다시 업데이트해 주세요.', code: 'r2_off' }, 503);
// 문제·해설은 이미지(jpg/png/webp) 또는 PDF. PDF는 서버에서 열어 보지 않고 그대로 저장하며, 화면 그리기·글자 추출은 브라우저(pdf.js)가 합니다.
const isPdf = (buf) => { const b = new Uint8Array(buf, 0, Math.min(1024, buf.byteLength)); for (let i = 0; i + 4 < b.length; i++) if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46 && b[i + 4] === 0x2d) return true; return false; };
// 사이트 파일에 들어 있는 "기본 포함" 교재의 해설을 관리자가 새로 올리면 images 표에 저장하고, 어떤 문항이 바뀌었는지는 settings 의 xov:<교재> 에 {문항ID: {f:"pdf"|"img", v:올린시각}} 로 적어 둡니다.
const okJsonKey = (s) => okItem(s) && !/["\u0000-\u001f]/.test(s);
let _tablesReady = false;
async function ensureTables(db) {
  if (_tablesReady) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS q_files (id INTEGER PRIMARY KEY AUTOINCREMENT, question_id INTEGER NOT NULL, user_id INTEGER NOT NULL, kind TEXT NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL, created INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS q_files_q ON q_files (question_id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, question_id INTEGER NOT NULL, title TEXT NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS shares_q ON shares (question_id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS grades (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, total INTEGER NOT NULL, graded INTEGER NOT NULL, correct INTEGER NOT NULL, pending INTEGER NOT NULL, taken INTEGER NOT NULL, data TEXT NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS grades_u ON grades (user_id, taken)'),
    db.prepare('CREATE TABLE IF NOT EXISTS r2_files (book_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (book_id, kind, item_id))'),
  ]);
  _tablesReady = true;
}
const toBytes = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d) : Uint8Array.from(d));
const imgType = (request) => { const t = (request.headers.get('content-type') || '').split(';')[0].trim(); return IMG_TYPES.includes(t) ? t : ''; };
const qIdsWhere = (where) => `SELECT id FROM questions WHERE ${where}`;

// D1 이 돌려준 오류를 관리자가 알아볼 수 있는 안내로 바꿉니다. (문구: developers.cloudflare.com/d1/observability/debug-d1)
const DB_LIMIT_MB = 500;              // 무료 플랜 DB 1개 한도. 유료 플랜이면 환경변수 DB_LIMIT_MB 로 바꿉니다(예: 10000).
function dbError(e) {
  const s = String((e && e.message) || e) + ' ' + String((e && e.cause && e.cause.message) || '');
  if (/maximum DB size|maximum account storage|SQLITE_FULL|disk is full/i.test(s)) return J({ error: '서버 저장 공간(DB 용량)이 가득 찼습니다.', code: 'db_full' }, 507);
  if (/daily row (read|write) limit/i.test(s)) return J({ error: '오늘 쓸 수 있는 서버 사용량을 모두 썼습니다. 한국 시각 오전 9시 이후에 다시 시도해 주세요.', code: 'db_daily' }, 503);
  if (/overloaded/i.test(s)) return J({ error: '서버가 잠시 붐빕니다. 잠시 뒤 다시 시도해 주세요.', code: 'db_busy' }, 503);
  return J({ error: '서버 오류 500', code: 'server' }, 500);
}
export async function onRequest(ctx) {
  try { return await handle(ctx); }
  catch (e) { console.error(ctx.request.method, new URL(ctx.request.url).pathname, e); return dbError(e); }
}

// 비밀번호 시도 제한(10분에 8번). 확인하기 전에 먼저 세어야 동시에 여러 번 보내도 막힙니다. 맞으면 부른 쪽에서 기록을 지웁니다.
async function tooMany(db, key) {
  const now = Date.now();
  const r = await db.prepare('INSERT INTO attempts (k, n, reset) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN reset > ?3 THEN n + 1 ELSE 1 END, reset = CASE WHEN reset > ?3 THEN reset ELSE ?2 END RETURNING n').bind(key, now + 600000, now).first();
  return r.n > 8;
}

async function handle({ request, env }) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const m = request.method;
  const db = env.DB;
  if (!db) return ERR(500, 'DB 바인딩이 없습니다.');
  try { await ensureTables(db); } catch (e) { const r = dbError(e); return r.status === 500 ? ERR(500, '데이터베이스 표를 준비하지 못했습니다.') : r; }

  // ---- login (no auth)
  if (p[0] === 'login' && m === 'POST') {
    const b = await body(request);
    const username = clip(b.username, 60).trim().toLowerCase();
    const password = String(b.password || '');
    if (!username || !password) return ERR(400, '아이디와 비밀번호를 입력하세요.');
    const ip = request.headers.get('cf-connecting-ip') || '';
    const key = username + '|' + ip;
    const now = Date.now();
    if (await tooMany(db, key)) return ERR(429, '시도가 너무 많습니다. 10분 뒤에 다시 하세요.');
    const u = await db.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    let ok = false;
    if (u && u.active) ok = await checkPw(password, u);
    else await derive(password, newSalt(), iterOf(env));
    if (!ok) {
      return ERR(401, '아이디 또는 비밀번호가 틀립니다.');
    }
    await db.prepare('DELETE FROM attempts WHERE k = ?').bind(key).run();
    const tok = hex(crypto.getRandomValues(new Uint8Array(32)));
    const exp = now + 30 * 86400000;
    await db.batch([
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)').bind(await sha256hex(tok), u.id, exp),
      db.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(now, u.id),
      db.prepare('DELETE FROM sessions WHERE expires < ?').bind(now),
    ]);
    return J({ user: { id: u.id, username: u.username, name: u.name, role: u.role } }, 200, { 'set-cookie': `pk_session=${tok}; Path=/; Max-Age=${30 * 86400}; HttpOnly; Secure; SameSite=Lax` });
  }

  const me = await authUser(request, env);
  if (p[0] === 'logout' && m === 'POST') {
    const tok = cookie(request, 'pk_session');
    if (tok) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256hex(tok)).run();
    return J({ ok: true }, 200, { 'set-cookie': 'pk_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  }
  if (!me) return ERR(401, '로그인이 필요합니다.');
  const isAdmin = me.role === 'admin';

  // ---- me
  if (p[0] === 'me' && !p[1] && m === 'GET') return J({ user: me });
  if (p[0] === 'me' && p[1] === 'password' && m === 'POST') {
    const b = await body(request);
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(me.id).first();
    const key = 'pw|' + me.id;
    if (await tooMany(db, key)) return ERR(429, '시도가 너무 많습니다. 10분 뒤에 다시 하세요.');
    if (!(await checkPw(String(b.old || ''), u))) {
      return ERR(403, '현재 비밀번호가 틀립니다.');
    }
    await db.prepare('DELETE FROM attempts WHERE k = ?').bind(key).run();
    const np = String(b.new || '');
    if (np.length < 4) return ERR(400, '새 비밀번호는 4자 이상이어야 합니다.');
    const salt = newSalt();
    // 비밀번호를 바꾸면 지금 이 기기만 남기고 다른 기기의 로그인은 모두 풉니다.
    await db.batch([
      db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').bind(salt, await hashPw(env, np, salt), me.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(me.id, await sha256hex(cookie(request, 'pk_session'))),
    ]);
    return J({ ok: true });
  }

  // 학생 본인 아이디 바꾸기 (현재 비밀번호 확인). 관리자 계정은 설치 도구가 아이디로 찾으므로 바꿀 수 없습니다.
  if (p[0] === 'me' && p[1] === 'username' && m === 'POST') {
    if (isAdmin) return ERR(403, '관리자 아이디는 바꿀 수 없습니다.');
    const b = await body(request);
    const nu = clip(b.username, 40).trim().toLowerCase();
    if (!/^[a-z0-9_.-]{2,40}$/.test(nu)) return ERR(400, '아이디는 영문 소문자·숫자·._- 2~40자만 쓸 수 있습니다.');
    if (nu === 'admin') return ERR(400, '사용할 수 없는 아이디입니다.');
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(me.id).first();
    if (nu === u.username) return ERR(400, '지금 쓰는 아이디와 같습니다.');
    const key = 'un|' + me.id;
    if (await tooMany(db, key)) return ERR(429, '시도가 너무 많습니다. 10분 뒤에 다시 하세요.');
    if (!(await checkPw(String(b.password || ''), u))) {
      return ERR(403, '현재 비밀번호가 틀립니다.');
    }
    await db.prepare('DELETE FROM attempts WHERE k = ?').bind(key).run();
    const dup = await db.prepare('SELECT id FROM users WHERE username = ?').bind(nu).first();
    if (dup) return ERR(409, '이미 사용 중인 아이디입니다.');
    try { await db.prepare('UPDATE users SET username = ? WHERE id = ?').bind(nu, me.id).run(); }
    catch (_) { return ERR(409, '이미 사용 중인 아이디입니다.'); }
    return J({ ok: true, user: { id: me.id, username: nu, name: me.name, role: me.role } });
  }

  // ---- books
  if (p[0] === 'books' && !p[1] && m === 'GET') {
    // 앱을 열 때마다 부르므로 한 번에 묻는다
    const [r, set] = await db.batch([db.prepare('SELECT id, title, scheme, units, cnt, created FROM books ORDER BY created'), db.prepare("SELECT k, v FROM settings WHERE k IN ('hidden', 'removed') OR k LIKE 'xov:%'")]);
    const hs = set.results.find(x => x.k === 'hidden'), rs = set.results.find(x => x.k === 'removed');
    const xov = {};
    for (const x of set.results) if (x.k.startsWith('xov:')) { try { xov[x.k.slice(4)] = JSON.parse(x.v); } catch (_) {} }
    return J({ books: r.results.map(b => ({ id: b.id, title: b.title, scheme: b.scheme, units: JSON.parse(b.units || '[]'), count: b.cnt, created: b.created })), hidden: hs ? JSON.parse(hs.v) : [],
      // '삭제됨' 표시는 사이트 파일에 든 교재용입니다. 같은 코드로 새로 올린 교재까지 가리지 않게 뺍니다.
      removed: (rs ? JSON.parse(rs.v) : []).filter(id => !r.results.some(b => b.id === id)), xov });
  }
  if (p[0] === 'books' && p[2] === 'items' && m === 'GET') {
    const r = await db.prepare('SELECT data FROM book_items WHERE book_id = ? ORDER BY ord').bind(p[1]).all();
    return new Response('[' + r.results.map(x => x.data).join(',') + ']', { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' } });
  }
  if (p[0] === 'img' && p.length === 4 && m === 'GET') {
    const f = await db.prepare('SELECT type FROM r2_files WHERE book_id = ? AND kind = ? AND item_id = ?').bind(p[1], p[2], p[3]).first();
    if (f) {
      if (!env.FILES) return R2_OFF();
      const o = await env.FILES.get(r2Key(p[1], p[2], p[3]));
      if (!o) return new Response('not found', { status: 404 });
      return new Response(o.body, { headers: { 'content-type': (o.httpMetadata && o.httpMetadata.contentType) || f.type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }
    const r = await db.prepare('SELECT type, data FROM images WHERE book_id = ? AND kind = ? AND item_id = ?').bind(p[1], p[2], p[3]).first();
    if (!r) return new Response('not found', { status: 404 });
    const bytes = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data);
    return new Response(bytes, { headers: { 'content-type': r.type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
  }

  // 문제·해설 여러 개를 한 번에 보냅니다. 응답 = [목록 길이 4바이트][목록 JSON][파일을 차례로 이어 붙인 것]
  // 목록: files [순번, 형식, 크기], more = 이번 묶음에 자리가 없어 다음에 받을 순번. 둘 다에 없는 파일은 /api/img 로 하나씩 받습니다.
  if (p[0] === 'imgs' && p.length === 2 && m === 'POST') {
    const b = await body(request);
    const want = (Array.isArray(b.files) ? b.files : []).slice(0, BUNDLE_FILES).map(x => [String(x && x[0]), String(x && x[1])]);
    const from = (t) => `FROM json_each(?2) j CROSS JOIN ${t} f ON f.book_id = ?1 AND f.kind = json_extract(j.value, '$[0]') AND f.item_id = json_extract(j.value, '$[1]')`;
    const q = (sql, list) => db.prepare(sql).bind(p[1], JSON.stringify(list));
    const [r2, d1] = await db.batch([q('SELECT j.key AS n, f.type, f.bytes ' + from('r2_files'), want), q('SELECT j.key AS n, f.type, length(f.data) AS bytes ' + from('images'), want)]);
    const at = new Map(d1.results.map(x => [x.n, x]));
    for (const x of r2.results) at.set(x.n, { ...x, r2: 1 });
    const pick = [], more = [];
    let sum = 0;
    for (let n = 0; n < want.length; n++) {
      const f = at.get(n);
      if (!f || f.bytes > (f.r2 ? BUNDLE_BYTES : BUNDLE_D1_FILE) || (f.r2 && !env.FILES)) continue;
      if (sum + f.bytes > BUNDLE_BYTES) more.push(n); else { sum += f.bytes; pick.push(f); }
    }
    const inDb = pick.filter(f => !f.r2);
    await Promise.all([
      inDb.length ? q('SELECT j.key AS n, hex(f.data) AS h ' + from('images'), inDb.map(f => want[f.n])).all().then(r => r.results.forEach(x => { inDb[x.n].buf = unhex(x.h); })) : null,
      ...pick.filter(f => f.r2).map(async (f) => { const o = await env.FILES.get(r2Key(p[1], ...want[f.n])); if (o) f.buf = new Uint8Array(await o.arrayBuffer()); }),
    ]);
    const got = pick.filter(f => f.buf), head = new TextEncoder().encode(JSON.stringify({ files: got.map(f => [f.n, f.type, f.buf.length]), more }));
    const out = new Uint8Array(4 + head.length + got.reduce((s, f) => s + f.buf.length, 0));
    new DataView(out.buffer).setUint32(0, head.length); out.set(head, 4);
    let o = 4 + head.length;
    for (const f of got) { out.set(f.buf, o); o += f.buf.length; }
    return new Response(out, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }

  // ---- state (own)
  if (p[0] === 'state' && m === 'GET') {
    const r = await db.prepare('SELECT book_id, item_id, data FROM states WHERE user_id = ?').bind(me.id).all();
    return J({ states: r.results.map(x => ({ book_id: x.book_id, item_id: x.item_id, data: JSON.parse(x.data) })) });
  }
  if (p[0] === 'state' && m === 'PUT') {
    const b = await body(request);
    if (!okId(b.book_id) || !okItem(b.item_id) || typeof b.data !== 'object' || !b.data) return ERR(400, '잘못된 요청입니다.');
    const now = Date.now(), at = b.data.updated = Math.min(Number(b.data.updated) || now, now);   // 시계가 앞선 기기의 기록이 계속 이기지 않게 서버 시각까지만
    const s = JSON.stringify(b.data);
    if (s.length > 200000) return ERR(413, '데이터가 너무 큽니다.');
    const saved = await db.prepare('INSERT INTO states (user_id, book_id, item_id, data, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, book_id, item_id) DO UPDATE SET data = excluded.data, updated = excluded.updated WHERE COALESCE(json_extract(states.data, \'$.updated\'), 0) <= ? RETURNING 1 AS ok').bind(me.id, b.book_id, b.item_id, s, now, at).first();
    if (saved) return J({ ok: true });
    // 다른 기기에서 더 나중에 고친 기록이 있으면 덮어쓰지 않고 그 기록을 돌려준다
    const cur = await db.prepare('SELECT data FROM states WHERE user_id = ? AND book_id = ? AND item_id = ?').bind(me.id, b.book_id, b.item_id).first();
    return J({ ok: true, stale: cur ? JSON.parse(cur.data) : null });
  }

  // ---- 채점 기록 (own)
  if (p[0] === 'grades' && !p[1] && m === 'GET') {
    const r = await db.prepare('SELECT id, book_id, title, total, graded, correct, pending, taken FROM grades WHERE user_id = ? ORDER BY taken DESC LIMIT 200').bind(me.id).all();
    return J({ grades: r.results });
  }
  if (p[0] === 'grades' && !p[1] && m === 'POST') {
    const b = await body(request);
    if (!okId(b.book_id) || !Array.isArray(b.items) || !b.items.length || b.items.length > 300) return ERR(400, '잘못된 요청입니다.');
    const items = [];
    for (const x of b.items) {
      if (!x || !okItem(String(x.id || '')) || !['o', 'x', 'p', 'n'].includes(x.r) || !['mc', 'num', 'self'].includes(x.m)) return ERR(400, '잘못된 요청입니다.');
      items.push({ id: String(x.id), m: x.m, r: x.r, a: x.a ? 1 : 0, my: String(x.my == null ? '' : x.my).slice(0, 40), key: String(x.key == null ? '' : x.key).slice(0, 40) });
    }
    const graded = items.filter(x => x.r === 'o' || x.r === 'x').length;
    const correct = items.filter(x => x.r === 'o').length;
    const pending = items.filter(x => x.r === 'p').length;
    const title = String(b.title || '').slice(0, 120);
    const rr = await db.prepare('INSERT INTO grades (user_id, book_id, title, total, graded, correct, pending, taken, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(me.id, b.book_id, title, items.length, graded, correct, pending, (Number.isFinite(Number(b.taken)) && Number(b.taken) > Date.now() - 90 * 864e5 && Number(b.taken) <= Date.now() + 36e5) ? Math.round(Number(b.taken)) : Date.now(), JSON.stringify({ items, range: String(b.range || '').slice(0, 120) })).run();
    return J({ ok: true, id: rr.meta && rr.meta.last_row_id, graded, correct, pending });
  }
  if (p[0] === 'grades' && p[1] && !p[2] && m === 'GET') {
    const g = await db.prepare('SELECT id, book_id, title, total, graded, correct, pending, taken, data FROM grades WHERE id = ? AND user_id = ?').bind(Number(p[1]), me.id).first();
    if (!g) return ERR(404, '기록을 찾을 수 없습니다.');
    return J({ grade: { ...g, data: JSON.parse(g.data) } });
  }
  if (p[0] === 'grades' && p[1] && !p[2] && m === 'PUT') {   // 직접 채점 결과 반영
    const b = await body(request);
    const g = await db.prepare('SELECT data FROM grades WHERE id = ? AND user_id = ?').bind(Number(p[1]), me.id).first();
    if (!g) return ERR(404, '기록을 찾을 수 없습니다.');
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 300) return ERR(400, '잘못된 요청입니다.');
    const old = JSON.parse(g.data), items = [];
    for (const x of b.items) {
      if (!x || !okItem(String(x.id || '')) || !['o', 'x', 'p', 'n'].includes(x.r) || !['mc', 'num', 'self'].includes(x.m)) return ERR(400, '잘못된 요청입니다.');
      items.push({ id: String(x.id), m: x.m, r: x.r, a: x.a ? 1 : 0, my: String(x.my == null ? '' : x.my).slice(0, 40), key: String(x.key == null ? '' : x.key).slice(0, 40) });
    }
    const graded = items.filter(x => x.r === 'o' || x.r === 'x').length, correct = items.filter(x => x.r === 'o').length, pending = items.filter(x => x.r === 'p').length;
    await db.prepare('UPDATE grades SET total = ?, graded = ?, correct = ?, pending = ?, data = ? WHERE id = ? AND user_id = ?').bind(items.length, graded, correct, pending, JSON.stringify({ items, range: old.range || '' }), Number(p[1]), me.id).run();
    return J({ ok: true, graded, correct, pending });
  }
  if (p[0] === 'grades' && p[1] && !p[2] && m === 'DELETE') {
    await db.prepare('DELETE FROM grades WHERE id = ? AND user_id = ?').bind(Number(p[1]), me.id).run();
    return J({ ok: true });
  }

  // ---- questions (student)
  if (p[0] === 'questions' && !p[1] && m === 'GET') {
    const r = await db.prepare('SELECT id, book_id, item_id, memo, created, updated, status, reply, replied, (SELECT COUNT(*) FROM q_files f WHERE f.question_id = questions.id) AS nfiles FROM questions WHERE user_id = ? ORDER BY updated DESC').bind(me.id).all();
    return J({ questions: r.results });
  }
  if (p[0] === 'questions' && !p[1] && m === 'POST') {
    const b = await body(request);
    if (!okId(b.book_id) || !okItem(b.item_id)) return ERR(400, '잘못된 요청입니다.');
    const hl = JSON.stringify(b.hl || {});
    if (hl.length > 100000) return ERR(413, '형광펜 데이터가 너무 큽니다.');
    const now = Date.now();
    await db.prepare("INSERT INTO questions (user_id, book_id, item_id, memo, hl, created, updated, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'open') ON CONFLICT(user_id, book_id, item_id) DO UPDATE SET memo = excluded.memo, hl = excluded.hl, updated = excluded.updated, status = 'open'").bind(me.id, b.book_id, b.item_id, clip(b.memo, 3000), hl, now, now).run();
    const q = await db.prepare('SELECT id, created, updated, status, reply, replied FROM questions WHERE user_id = ? AND book_id = ? AND item_id = ?').bind(me.id, b.book_id, b.item_id).first();
    if (b.replace_files) await db.prepare('DELETE FROM q_files WHERE question_id = ?').bind(q.id).run();
    const nf = await db.prepare('SELECT COUNT(*) AS n FROM q_files WHERE question_id = ?').bind(q.id).first();
    return J({ question: { ...q, nfiles: nf ? nf.n : 0 } });
  }
  // 학생: 질문에 풀이 사진·필기 스냅샷 첨부 (질문을 보내는 순간에만 올라옵니다)
  if (p[0] === 'qfile' && p[1] && !p[2] && m === 'PUT') {
    const qid = Number(p[1]);
    const q = await db.prepare('SELECT id FROM questions WHERE id = ? AND user_id = ?').bind(qid, me.id).first();
    if (!q) return ERR(404, '질문을 찾을 수 없습니다.');
    const kind = url.searchParams.get('kind') || 'photo';
    const type = imgType(request);
    if (!Q_FILE_KINDS.includes(kind) || !type) return ERR(400, '이미지 형식이 올바르지 않습니다.');
    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > Q_FILE_MAX_BYTES) return ERR(413, '이미지가 비었거나 너무 큽니다. (한 장 700KB 이하)');
    const c1 = await db.prepare('SELECT COUNT(*) AS n FROM q_files WHERE question_id = ?').bind(qid).first();
    if (c1.n >= Q_FILE_MAX_PER_Q) return ERR(409, '첨부는 질문 하나에 최대 ' + Q_FILE_MAX_PER_Q + '개입니다.');
    const c2 = await db.prepare('SELECT COUNT(*) AS n FROM q_files WHERE user_id = ?').bind(me.id).first();
    if (c2.n >= Q_FILE_MAX_PER_USER) return ERR(429, '보관 중인 첨부가 너무 많습니다. 선생님이 답변한 뒤 일정 기간이 지나면 자동으로 정리됩니다.');
    const r = await db.prepare('INSERT INTO q_files (question_id, user_id, kind, type, bytes, data, created) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(qid, me.id, kind, type, buf.byteLength, buf, Date.now()).run();
    return J({ ok: true, id: r.meta && r.meta.last_row_id });
  }
  // 첨부 이미지 보기: 올린 학생 본인 또는 관리자만
  if (p[0] === 'qfile' && p[1] && !p[2] && m === 'GET') {
    const f = await db.prepare('SELECT user_id, type, data FROM q_files WHERE id = ?').bind(Number(p[1])).first();
    if (!f || (f.user_id !== me.id && !isAdmin)) return new Response('not found', { status: 404 });
    return new Response(toBytes(f.data), { headers: { 'content-type': f.type, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
  }

  // ---- admin
  if (p[0] === 'admin') {
    if (!isAdmin) return ERR(403, '관리자만 사용할 수 있습니다.');

    if (p[1] === 'users' && !p[2] && m === 'GET') {
      const r = await db.prepare("SELECT id, username, name, role, active, memo, created, last_login FROM users ORDER BY role DESC, name").all();
      // 별: 해결 완료(오답노트 문항을 맞힌) 문항 수. 오답노트에서 지워도 star 값이 남아 유지됩니다. 최대 300.
      const sr = await db.prepare("SELECT user_id, COUNT(*) AS n FROM states WHERE json_extract(data, '$.star') IS NOT NULL OR json_extract(data, '$.wrong.solved') = 1 GROUP BY user_id").all();
      const sm = new Map(sr.results.map(x => [x.user_id, x.n]));
      // 선생님 화면용 통계: 질문 횟수 / 오답노트 진행 / 교재별 정답률(맞은 문항 ÷ 채점한 문항)
      const qs = await db.prepare('SELECT user_id, status, COUNT(*) AS n FROM questions GROUP BY user_id, status').all();
      const qm = new Map();
      for (const x of qs.results) { const o = qm.get(x.user_id) || { total: 0, open: 0, hold: 0, answered: 0 }; o.total += x.n; if (o[x.status] !== undefined) o[x.status] += x.n; qm.set(x.user_id, o); }
      const ws = await db.prepare("SELECT user_id, data FROM states WHERE json_extract(data, '$.wrong') IS NOT NULL OR json_extract(data, '$.wrongDel') IS NOT NULL").all();
      const wm = new Map();
      for (const x of ws.results) {
        let d = {}; try { d = JSON.parse(x.data); } catch (_) {}
        const w = d.wrong;
        if (!w) { if (d.wrongDel) { const o2 = wm.get(x.user_id) || { total: 0, solved: 0, tries: 0, ok: 0, del: 0 }; o2.del = (o2.del || 0) + 1; wm.set(x.user_id, o2); } continue; }
        const tries = Array.isArray(w.tries) ? w.tries : [];
        const o = wm.get(x.user_id) || { total: 0, solved: 0, tries: 0, ok: 0, del: 0 };
        o.total++; if (w.solved) o.solved++; o.tries += tries.length; o.ok += tries.filter(t => t && t.ok).length; wm.set(x.user_id, o);
      }
      const gs = await db.prepare('SELECT user_id, book_id, MAX(title) AS title, COUNT(*) AS sessions, SUM(graded) AS graded, SUM(correct) AS correct, MAX(taken) AS last FROM grades GROUP BY user_id, book_id').all();
      const gm = new Map();
      for (const x of gs.results) { const a = gm.get(x.user_id) || []; a.push({ book_id: x.book_id, title: x.title, sessions: x.sessions, graded: x.graded || 0, correct: x.correct || 0, last: x.last }); gm.set(x.user_id, a); }
      return J({ users: r.results.map(u => ({ ...u, stars: Math.min(300, sm.get(u.id) || 0), qstat: qm.get(u.id) || { total: 0, open: 0, hold: 0, answered: 0 }, wstat: wm.get(u.id) || { total: 0, solved: 0, tries: 0, ok: 0 }, gstat: gm.get(u.id) || [] })) });
    }
    // 학생의 채점 기록 (관리자 열람용)
    if (p[1] === 'users' && p[2] && p[3] === 'grades' && m === 'GET') {
      const r = await db.prepare('SELECT id, book_id, title, total, graded, correct, pending, taken, data FROM grades WHERE user_id = ? ORDER BY taken DESC LIMIT 100').bind(Number(p[2])).all();
      return J({ grades: r.results.map(g => ({ ...g, data: JSON.parse(g.data) })) });
    }
    // 학생이 오답노트에 담은 문항 목록 (관리자 열람용)
    if (p[1] === 'users' && p[2] && p[3] === 'wrong' && m === 'GET') {
      const r = await db.prepare("SELECT book_id, item_id, data, updated FROM states WHERE user_id = ? AND (json_extract(data, '$.wrong') IS NOT NULL OR json_extract(data, '$.wrongDel') IS NOT NULL) ORDER BY updated DESC LIMIT 2000").bind(Number(p[2])).all();
      const items = [];
      for (const x of r.results) {
        let d = {}; try { d = JSON.parse(x.data); } catch (_) {}
        const w = d.wrong || d.wrongDel; if (!w) continue;
        const deleted = !d.wrong;
        const cats = Array.isArray(w.cats) ? w.cats : (w.cat ? [w.cat] : []);
        const tries = Array.isArray(w.tries) ? w.tries : [];
        items.push({ book_id: x.book_id, item_id: x.item_id, cats, added: w.added || 0, solved: !!w.solved, deleted, deletedAt: deleted ? (w.deleted || 0) : 0, hl: d.hl && typeof d.hl === 'object' ? { prob: (d.hl.prob || []).slice(0, 60), expl: (d.hl.expl || []).slice(0, 60) } : { prob: [], expl: [] }, tries: tries.length, ok: tries.filter(t => t && t.ok).length, updated: x.updated });
      }
      return J({ items });
    }
    // 학생들이 공통으로 오답노트에 담은 문항 (학생 수 기준 집계)
    if (p[1] === 'common-wrong' && m === 'GET') {
      const us = await db.prepare("SELECT id, name FROM users WHERE role = 'student' ORDER BY name").all();
      const ok = new Set(us.results.map(u => u.id));
      const r = await db.prepare("SELECT user_id, book_id, item_id, data FROM states WHERE json_extract(data, '$.wrong') IS NOT NULL OR json_extract(data, '$.wrongDel') IS NOT NULL").all();
      const mp = new Map();
      for (const x of r.results) {
        if (!ok.has(x.user_id)) continue;
        let d = {}; try { d = JSON.parse(x.data); } catch (_) {}
        const w = d.wrong || d.wrongDel; if (!w) continue;
        const k = x.book_id + '\u0001' + x.item_id;
        const o = mp.get(k) || { book_id: x.book_id, item_id: x.item_id, users: [], solved: [], deleted: [], cats: {} };
        o.users.push(x.user_id); if (w.solved) o.solved.push(x.user_id); if (!d.wrong) o.deleted.push(x.user_id);
        for (const c of (Array.isArray(w.cats) ? w.cats : (w.cat ? [w.cat] : []))) o.cats[c] = (o.cats[c] || 0) + 1;
        mp.set(k, o);
      }
      const items = [...mp.values()].sort((a, b) => b.users.length - a.users.length).slice(0, 3000);
      return J({ students: us.results, items });
    }
    if (p[1] === 'users' && !p[2] && m === 'POST') {
      const b = await body(request);
      const list = Array.isArray(b.users) ? b.users.slice(0, 200) : [];
      const made = [], skipped = [];
      for (const x of list) {
        const username = clip(x.username, 40).trim().toLowerCase();
        const name = clip(x.name, 40).trim();
        const password = String(x.password || '');
        if (!/^[a-z0-9_.-]{2,40}$/.test(username) || !name || password.length < 4) { skipped.push({ username, reason: '형식 오류' }); continue; }
        const salt = newSalt();
        try {
          await db.prepare("INSERT INTO users (username, name, role, salt, hash, active, memo, created) VALUES (?, ?, 'student', ?, ?, 1, ?, ?)").bind(username, name, salt, await hashPw(env, password, salt), clip(x.memo, 200), Date.now()).run();
          made.push({ username, name });
        } catch (e) {
          if (!/UNIQUE/i.test(String(e && e.message))) throw e;
          skipped.push({ username, reason: '이미 있는 아이디' });
        }
      }
      return J({ made, skipped });
    }
    if (p[1] === 'users' && p[2] && m === 'PATCH') {
      const id = Number(p[2]);
      const b = await body(request);
      const u = await db.prepare('SELECT id, role FROM users WHERE id = ?').bind(id).first();
      if (!u) return ERR(404, '계정이 없습니다.');
      if (b.name !== undefined) await db.prepare('UPDATE users SET name = ? WHERE id = ?').bind(clip(b.name, 40).trim() || '학생', id).run();
      if (b.memo !== undefined) await db.prepare('UPDATE users SET memo = ? WHERE id = ?').bind(clip(b.memo, 200), id).run();
      if (b.active !== undefined && id !== me.id) {
        await db.prepare('UPDATE users SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, id).run();
        if (!b.active) await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
      }
      if (b.password !== undefined) {
        const pw = String(b.password);
        if (pw.length < 4) return ERR(400, '비밀번호는 4자 이상이어야 합니다.');
        const salt = newSalt();
        await db.batch([db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').bind(salt, await hashPw(env, pw, salt), id), db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id)]);
      }
      return J({ ok: true });
    }
    if (p[1] === 'users' && p[2] && m === 'DELETE') {
      const id = Number(p[2]);
      if (id === me.id) return ERR(400, '본인 계정은 삭제할 수 없습니다.');
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), db.prepare('DELETE FROM states WHERE user_id = ?').bind(id), db.prepare('DELETE FROM grades WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM shares WHERE question_id IN (SELECT id FROM questions WHERE user_id = ?)').bind(id), db.prepare('DELETE FROM q_files WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM questions WHERE user_id = ?').bind(id), db.prepare("DELETE FROM users WHERE id = ? AND role = 'student'").bind(id),
      ]);
      return J({ ok: true });
    }

    if (p[1] === 'usage' && m === 'GET') {
      let r2 = null;
      if (env.FILES) {
        // 합계를 목록에서 다시 계산해, 중간에 끊긴 업로드로 생긴 오차를 바로잡습니다.
        await db.prepare("INSERT INTO settings (k, v) VALUES ('r2_bytes', (SELECT CAST(COALESCE(SUM(bytes), 0) AS TEXT) FROM r2_files)) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run();
        const u = await db.prepare("SELECT v FROM settings WHERE k = 'r2_bytes'").first();
        r2 = { bytes: Number(u && u.v) || 0, limit: r2Limit(env) };
      }
      const r = await db.prepare('SELECT 1').all();
      return J({ bytes: Number(r.meta && r.meta.size_after) || 0, limit: (Number(env.DB_LIMIT_MB) || DB_LIMIT_MB) * 1e6, bookLimit: env.FILES ? d1BookLimit(env) : null, r2, fileMax: fileMax(env) });
    }
    if (p[1] === 'books' && !p[2] && m === 'POST') {
      const b = await body(request);
      if (!okId(b.id) || !clip(b.title, 100).trim()) return ERR(400, '교재 코드/이름이 올바르지 않습니다.');
      const exist = await db.prepare('SELECT id FROM books WHERE id = ?').bind(b.id).first();
      if (exist) return ERR(409, '이미 있는 교재 코드입니다.');
      await db.prepare('INSERT INTO books (id, title, scheme, units, cnt, created) VALUES (?, ?, ?, ?, 0, ?)').bind(b.id, clip(b.title, 100), clip(b.scheme, 20) || 'kind', JSON.stringify(b.units || []), Date.now()).run();
      return J({ ok: true });
    }
    if (p[1] === 'books' && p[2] && p[3] === 'items' && m === 'POST') {
      const b = await body(request);
      const items = Array.isArray(b.items) ? b.items.slice(0, 50) : [];
      const bk = await db.prepare('SELECT id FROM books WHERE id = ?').bind(p[2]).first();
      if (!bk) return ERR(404, '교재가 없습니다.');
      const st = items.map(it => db.prepare('INSERT OR REPLACE INTO book_items (book_id, item_id, ord, data) VALUES (?, ?, ?, ?)').bind(p[2], String(it.id), Number(it.ord) || 0, JSON.stringify(it)));
      if (st.length) await db.batch(st);
      await db.prepare('UPDATE books SET cnt = (SELECT COUNT(*) FROM book_items WHERE book_id = ?) WHERE id = ?').bind(p[2], p[2]).run();
      return J({ ok: true, n: st.length });
    }
    // 이미 등록된 교재의 정답만 바꿉니다 (이미지·학생 기록은 그대로). 빈 정답은 무시해 기존 정답을 지우지 않습니다.
    if (p[1] === 'books' && p[2] && p[3] === 'answers' && m === 'POST') {
      const b = await body(request);
      const list = (Array.isArray(b.items) ? b.items.slice(0, 50) : []).map(x => ({ id: String((x && x.id) || ''), a: String((x && x.answer) == null ? '' : x.answer).trim(), c: x && x.is_choice })).filter(x => x.id && x.a);
      if (list.some(x => x.a.length > 500)) return ERR(400, '정답이 너무 깁니다. (500자까지)');
      if (!(await db.prepare('SELECT id FROM books WHERE id = ?').bind(p[2]).first())) return ERR(404, '교재가 없습니다.');
      if (!list.length) return J({ ok: true, n: 0 });
      const rs = await db.batch(list.map(x => typeof x.c === 'boolean'
        ? db.prepare("UPDATE book_items SET data = json_set(data, '$.answer', ?, '$.is_choice', json(?)) WHERE book_id = ? AND item_id = ?").bind(x.a, x.c ? 'true' : 'false', p[2], x.id)
        : db.prepare("UPDATE book_items SET data = json_set(data, '$.answer', ?) WHERE book_id = ? AND item_id = ?").bind(x.a, p[2], x.id)));
      return J({ ok: true, n: rs.reduce((s, r) => s + (Number(r.meta && r.meta.changes) || 0), 0) });
    }
    if (p[1] === 'img' && p.length === 5 && m === 'PUT') {
      const [, , bookId, kind, itemId] = p;
      if (!okId(bookId) || !['prob', 'expl'].includes(kind) || !okItem(itemId)) return ERR(400, '잘못된 요청입니다.');
      const ct = (request.headers.get('content-type') || '').split(';')[0].trim();
      const buf = await request.arrayBuffer();
      const pdf = ct === 'application/pdf';
      if (!buf.byteLength) return ERR(400, '파일이 비어 있습니다.');
      if (buf.byteLength > fileMax(env)) return ERR(413, pdf ? 'PDF가 ' + fileMax(env) / 1e6 + 'MB보다 큽니다. 문항별로 나누거나 용량을 줄여 다시 올려 주세요.' : '이미지가 너무 큽니다.');
      if (pdf && !isPdf(buf)) return ERR(400, 'PDF 파일이 아닙니다.');
      const type = pdf ? 'application/pdf' : (IMG_TYPES.includes(ct) ? ct : 'image/jpeg');
      const fmt = pdf ? 'pdf' : 'img';
      const ver = Date.now();   // 같은 문항 파일을 다시 올리면 주소(?v=)가 바뀌어 오프라인 저장본도 새것으로 받습니다.
      const bk = await db.prepare('SELECT id FROM books WHERE id = ?').bind(bookId).first();
      if (!bk && kind === 'expl' && !okJsonKey(itemId)) return ERR(400, '문항 ID에 쓸 수 없는 글자가 있습니다.');
      const oq = await db.prepare("SELECT (SELECT bytes FROM r2_files WHERE book_id = ? AND kind = ? AND item_id = ?) AS bytes, (SELECT v FROM settings WHERE k = 'r2_bytes') AS used").bind(bookId, kind, itemId).all();
      const old = oq.results[0], dbSize = Number(oq.meta && oq.meta.size_after) || 0;
      const inR2 = !!(old && old.bytes != null), key = r2Key(bookId, kind, itemId);
      if (inR2 && !env.FILES) return R2_OFF();
      // 저장 위치(?store=): d1 · r2 는 관리자가 고른 곳, 그 밖에는 자동 — 이미 R2 에 있으면 R2 에서 교체, 새 파일은 D1 기준(300MB)을 넘기게 될 때 R2.
      // d1 을 골라도 한 줄 한도(1.8MB)를 넘는 파일은 R2 로 보냅니다.
      const store = url.searchParams.get('store');
      if (store === 'r2' && !env.FILES) return R2_OFF();
      const toR2 = !!env.FILES && (store === 'r2' || buf.byteLength > BOOK_FILE_MAX_BYTES || (store !== 'd1' && (inR2 || dbSize + buf.byteLength > d1BookLimit(env))));
      let st;
      if (toR2) {
        if ((Number(old && old.used) || 0) - (inR2 ? old.bytes : 0) + buf.byteLength > r2Limit(env)) return J({ error: `교재 파일 저장 공간이 한도(${r2Limit(env) / 1e9}GB)에 닿았습니다. 요금이 나오지 않도록 업로드를 막았습니다.`, code: 'r2_full' }, 507);
        try { await env.FILES.put(key, buf, { httpMetadata: { contentType: type } }); }
        catch (e) { console.error('R2 put', key, e); return J({ error: '파일 저장소(R2)에 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', code: 'r2' }, 502); }
        st = [
          db.prepare("INSERT INTO settings (k, v) VALUES ('r2_bytes', CAST(? - COALESCE((SELECT bytes FROM r2_files WHERE book_id = ? AND kind = ? AND item_id = ?), 0) AS TEXT)) ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(settings.v AS INTEGER) + CAST(excluded.v AS INTEGER) AS TEXT)").bind(buf.byteLength, bookId, kind, itemId),
          db.prepare('INSERT OR REPLACE INTO r2_files (book_id, kind, item_id, type, bytes) VALUES (?, ?, ?, ?, ?)').bind(bookId, kind, itemId, type, buf.byteLength),
          db.prepare('DELETE FROM images WHERE book_id = ? AND kind = ? AND item_id = ?').bind(bookId, kind, itemId),   // 예전에 D1 에 있던 같은 파일은 비웁니다.
        ];
      } else st = [db.prepare('INSERT OR REPLACE INTO images (book_id, kind, item_id, type, data) VALUES (?, ?, ?, ?, ?)').bind(bookId, kind, itemId, type, buf)];
      if (inR2 && !toR2) st.push(   // R2 → D1 로 옮김: 목록과 합계에서 빼고, 기록이 끝난 뒤 R2 파일을 지웁니다.
        db.prepare("UPDATE settings SET v = CAST(CAST(v AS INTEGER) - COALESCE((SELECT bytes FROM r2_files WHERE book_id = ? AND kind = ? AND item_id = ?), 0) AS TEXT) WHERE k = 'r2_bytes'").bind(bookId, kind, itemId),
        db.prepare('DELETE FROM r2_files WHERE book_id = ? AND kind = ? AND item_id = ?').bind(bookId, kind, itemId));
      if (bk) {
        // 업로드 교재: 문항 정보에 "문제·해설 있음 / 형식"을 바로 반영 (같은 교재에 이미지와 PDF가 섞여도 됨)
        st.push(kind === 'expl'
          ? db.prepare("UPDATE book_items SET data = json_set(data, '$.he', 1, '$.ef', ?, '$.ev', ?) WHERE book_id = ? AND item_id = ?").bind(fmt, ver, bookId, itemId)
          : db.prepare("UPDATE book_items SET data = json_set(data, '$.hp', 1, '$.pf', ?, '$.pv', ?) WHERE book_id = ? AND item_id = ?").bind(fmt, ver, bookId, itemId));
      } else if (kind === 'expl') {
        st.push(db.prepare("INSERT INTO settings (k, v) VALUES (?, json_object(?, json_object('f', ?, 'v', ?))) ON CONFLICT(k) DO UPDATE SET v = json_set(v, ?, json_object('f', ?, 'v', ?))").bind('xov:' + bookId, itemId, fmt, ver, '$."' + itemId + '"', fmt, ver));
      }
      try { await db.batch(st); }
      catch (e) { if (toR2 && !inR2) { try { await env.FILES.delete(key); } catch (_) {} } throw e; }   // 기록하지 못한 파일은 R2 에 남기지 않습니다.
      if (inR2 && !toR2) { try { await env.FILES.delete(key); } catch (e) { console.error('R2 delete', key, e); } }
      return J({ ok: true, fmt, store: toR2 ? 'r2' : 'd1' });
    }
    if (p[1] === 'books' && p[2] && !p[3] && m === 'DELETE') {
      // R2 파일을 먼저 지웁니다. 중간에 실패해도 목록(r2_files)이 남아 있어 다시 누르면 이어서 지웁니다.
      const rf = (await db.prepare('SELECT kind, item_id FROM r2_files WHERE book_id = ?').bind(p[2]).all()).results;
      if (rf.length && !env.FILES) return R2_OFF();
      for (let i = 0; i < rf.length; i += 1000) await env.FILES.delete(rf.slice(i, i + 1000).map(x => r2Key(p[2], x.kind, x.item_id)));
      await db.batch([
        db.prepare("UPDATE settings SET v = CAST(CAST(v AS INTEGER) - COALESCE((SELECT SUM(bytes) FROM r2_files WHERE book_id = ?), 0) AS TEXT) WHERE k = 'r2_bytes'").bind(p[2]),
        db.prepare('DELETE FROM r2_files WHERE book_id = ?').bind(p[2]),
        db.prepare('DELETE FROM images WHERE book_id = ?').bind(p[2]), db.prepare('DELETE FROM book_items WHERE book_id = ?').bind(p[2]),
        db.prepare('DELETE FROM states WHERE book_id = ?').bind(p[2]),
        db.prepare('DELETE FROM shares WHERE question_id IN (SELECT id FROM questions WHERE book_id = ?)').bind(p[2]), db.prepare('DELETE FROM q_files WHERE question_id IN (SELECT id FROM questions WHERE book_id = ?)').bind(p[2]),
        db.prepare('DELETE FROM questions WHERE book_id = ?').bind(p[2]),
        db.prepare('DELETE FROM books WHERE id = ?').bind(p[2]),
        db.prepare('DELETE FROM settings WHERE k = ?').bind('xov:' + p[2]),
      ]);
      // 사이트 파일에 들어 있는 "기본 포함" 교재는 파일 자체를 서버에서 지울 수 없으므로, 삭제 목록에 올려 모든 화면에서 치웁니다.
      if (url.searchParams.get('hosted') === '1' && okId(p[2])) {
        const rs = await db.prepare("SELECT v FROM settings WHERE k = 'removed'").first();
        const cur = new Set(rs ? JSON.parse(rs.v) : []); cur.add(p[2]);
        await db.prepare("INSERT INTO settings (k, v) VALUES ('removed', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify([...cur].slice(0, 100))).run();
      }
      return J({ ok: true });
    }
    if (p[1] === 'removed' && m === 'PUT') {
      const b = await body(request);
      const h = (Array.isArray(b.removed) ? b.removed : []).filter(okId).slice(0, 100);
      await db.prepare("INSERT INTO settings (k, v) VALUES ('removed', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(h)).run();
      return J({ ok: true });
    }
    if (p[1] === 'hidden' && m === 'PUT') {
      const b = await body(request);
      const h = (Array.isArray(b.hidden) ? b.hidden : []).filter(okId).slice(0, 100);
      await db.prepare("INSERT INTO settings (k, v) VALUES ('hidden', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(h)).run();
      return J({ ok: true });
    }

    if (p[1] === 'questions' && !p[2] && m === 'GET') {
      const now = Date.now();
      // 오래된 첨부·만료된 공유 링크 자동 정리 (저장 공간 절약)
      await db.batch([
        db.prepare("DELETE FROM q_files WHERE question_id IN (SELECT id FROM questions WHERE status = 'answered' AND replied > 0 AND replied < ?)").bind(now - Q_FILE_KEEP_DAYS * 86400000),
        db.prepare('DELETE FROM shares WHERE expires < ?').bind(now),
      ]);
      const r = await db.prepare("SELECT q.id, q.user_id, u.name AS user_name, u.username, q.book_id, q.item_id, q.memo, q.hl, q.created, q.updated, q.status, q.reply, q.replied, (SELECT COUNT(*) FROM q_files f WHERE f.question_id = q.id) AS nfiles, (SELECT COUNT(*) FROM shares s WHERE s.question_id = q.id) AS nshare FROM questions q JOIN users u ON u.id = q.user_id ORDER BY (q.status = 'open') DESC, q.updated DESC LIMIT 500").all();
      const us = await db.prepare('SELECT (SELECT COUNT(*) FROM q_files) AS files, (SELECT COALESCE(SUM(bytes), 0) FROM q_files) AS fbytes, (SELECT COALESCE(SUM(bytes), 0) FROM shares) AS sbytes').first();
      return J({ questions: r.results.map(x => ({ ...x, hl: JSON.parse(x.hl || '{}') })), usage: { files: us.files, bytes: (us.fbytes || 0) + (us.sbytes || 0), keepDays: Q_FILE_KEEP_DAYS } });
    }
    if (p[1] === 'questions' && p[2] && p[3] === 'files' && m === 'GET') {
      const r = await db.prepare('SELECT id, kind, bytes FROM q_files WHERE question_id = ? ORDER BY id').bind(Number(p[2])).all();
      return J({ files: r.results });
    }
    if (p[1] === 'questions' && p[2] && p[3] === 'files' && m === 'DELETE') {
      await db.prepare('DELETE FROM q_files WHERE question_id = ?').bind(Number(p[2])).run();
      return J({ ok: true });
    }
    // 현장 설명 필요(보류) 표시 / 해제
    if (p[1] === 'questions' && p[2] && p[3] === 'hold' && m === 'POST') {
      const b = await body(request);
      const q = await db.prepare('SELECT id, status FROM questions WHERE id = ?').bind(Number(p[2])).first();
      if (!q) return ERR(404, '질문이 없습니다.');
      const next = b.on ? 'hold' : (q.status === 'hold' ? 'open' : q.status);
      await db.prepare('UPDATE questions SET status = ? WHERE id = ?').bind(next, q.id).run();
      return J({ ok: true, status: next });
    }
    // 학생 정보가 없는 공유 카드 (브라우저가 만든 이미지 1장) → 추측할 수 없는 주소로 공개
    if (p[1] === 'questions' && p[2] && p[3] === 'share' && m === 'POST') {
      const qid = Number(p[2]);
      const q = await db.prepare('SELECT book_id, item_id FROM questions WHERE id = ?').bind(qid).first();
      if (!q) return ERR(404, '질문이 없습니다.');
      const type = imgType(request);
      const buf = await request.arrayBuffer();
      if (!type || !buf.byteLength || buf.byteLength > SHARE_MAX_BYTES) return ERR(413, '공유 이미지가 비었거나 너무 큽니다.');
      const title = clip(url.searchParams.get('title') || (q.book_id + ' ' + q.item_id), 80);
      const nsh = await db.prepare('SELECT COUNT(*) AS n FROM shares WHERE question_id = ?').bind(qid).first();
      if (nsh.n >= 10) return ERR(409, '이 질문의 공유 링크가 너무 많습니다. 기존 링크를 폐기한 뒤 다시 만드세요.');
      const token = hex(crypto.getRandomValues(new Uint8Array(24)));
      const now = Date.now();
      await db.prepare('INSERT INTO shares (token, question_id, title, type, bytes, data, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(token, qid, title, type, buf.byteLength, buf, now, now + SHARE_DAYS * 86400000).run();
      return J({ ok: true, token, path: '/s/' + token, expires: now + SHARE_DAYS * 86400000 });
    }
    if (p[1] === 'questions' && p[2] && p[3] === 'share' && m === 'DELETE') {
      await db.prepare('DELETE FROM shares WHERE question_id = ?').bind(Number(p[2])).run();
      return J({ ok: true });
    }
    if (p[1] === 'questions' && p[2] && p[3] === 'reply' && m === 'POST') {
      const b = await body(request);
      const text = clip(b.text, 3000).trim();
      if (!text) return ERR(400, '답변 내용을 입력하세요.');
      await db.prepare("UPDATE questions SET reply = ?, replied = ?, status = 'answered' WHERE id = ?").bind(text, Date.now(), Number(p[2])).run();
      return J({ ok: true });
    }
    if (p[1] === 'questions' && p[2] && !p[3] && m === 'DELETE') {
      await db.batch([db.prepare('DELETE FROM shares WHERE question_id = ?').bind(Number(p[2])), db.prepare('DELETE FROM q_files WHERE question_id = ?').bind(Number(p[2])), db.prepare('DELETE FROM questions WHERE id = ?').bind(Number(p[2]))]);
      return J({ ok: true });
    }
  }
  return ERR(404, '없는 요청입니다.');
}
