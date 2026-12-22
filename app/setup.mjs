// 핀셋질문 설치 프로그램: 내 컴퓨터에서 설치 창(브라우저)을 띄워 Cloudflare 로그인 → 관리자 계정 → 배포를 진행합니다.
// 서버는 127.0.0.1(내 컴퓨터)에서만 열리며, 설치가 끝나면 닫힙니다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
process.chdir(HERE);
const DRY = process.env.SETUP_DRY === '1';
const MARK = join(HERE, 'pinset-install-info.json');
const TOKEN = randomBytes(12).toString('hex');
const WR = 'npx --yes wrangler';
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

if (Number(process.versions.node.split('.')[0]) < 18) { console.log('Node.js 18 이상이 필요합니다. nodejs.org 에서 LTS 버전을 설치하세요.'); process.exit(1); }
for (const f of ['wrangler.toml', 'schema.sql', 'public/index.html']) if (!existsSync(join(HERE, f))) { console.log(`${f} 파일이 없습니다. 압축을 푼 폴더를 그대로 사용하세요. (app 폴더 안 파일을 지우거나 옮기면 안 됩니다)`); process.exit(1); }

/* ---------- 명령 실행 ---------- */
let accountId = '';
function sh(cmd, onLine) {
  return new Promise((resolve) => {
    if (DRY) {
      const out = dryOut(cmd);
      if (onLine) onLine('$ ' + cmd);
      return setTimeout(() => resolve(out && out.fail ? { code: 1, out: out.fail } : { code: out === null ? 1 : 0, out: out || '' }), 150);
    }
    const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '' };
    if (accountId) env.CLOUDFLARE_ACCOUNT_ID = accountId;
    const p = spawn(cmd, { shell: true, cwd: HERE, env });
    let out = '';
    const feed = (d) => { const t = stripAnsi(d.toString()); out += t; if (onLine) t.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l) => onLine(l)); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('close', (code) => resolve({ code, out }));
    p.on('error', (e) => resolve({ code: 1, out: String(e) }));
  });
}
const DRY_STATE = { loggedIn: process.env.SETUP_DRY_LOGGED === '1', db: process.env.SETUP_DRY_DB === '1' };
function dryOut(cmd) {
  if (/whoami/.test(cmd)) return DRY_STATE.loggedIn ? '│ 테스트계정 │ aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa │' : 'You are not authenticated';
  if (/ login/.test(cmd)) { DRY_STATE.loggedIn = true; return 'Successfully logged in'; }
  if (/d1 list/.test(cmd)) return DRY_STATE.db ? '[{"name":"pinset","uuid":"99999999-2222-3333-4444-555555555555"}]' : '[]';
  if (/d1 create/.test(cmd)) { DRY_STATE.db = true; return 'database_id = "11111111-2222-3333-4444-555555555555"'; }
  if (/r2 bucket list/.test(cmd)) { const s = DRY_STATE.r2 || process.env.SETUP_DRY_R2 || 'off'; return s === 'on' ? 'name:           pinset-books' : s === 'ready' ? 'Listing buckets...' : { fail: 'Please enable R2 through the Cloudflare Dashboard. [code: 10042]' }; }
  if (/r2 bucket create/.test(cmd)) { DRY_STATE.r2 = 'on'; return 'ok'; }
  if (/FROM r2_files/.test(cmd)) return '"n": ' + (process.env.SETUP_DRY_R2N || 0);
  if (/deployment list/.test(cmd)) return '[{"Branch":"production"}]';
  if (/project create/.test(cmd)) return process.env.SETUP_DRY_EXISTS === '1' ? null : 'ok';
  if (/project list/.test(cmd)) return '[{"Project Name":"' + (readToml('name') || 'question') + '","Project Domains":"' + (readToml('name') || 'question') + '.pages.dev"}]';
  return 'ok';
}
const readToml = (k) => { try { const m = readFileSync(join(HERE, 'wrangler.toml'), 'utf8').match(new RegExp('^' + k + '\\s*=\\s*"([^"]*)"', 'm')); return m ? m[1] : ''; } catch (_) { return ''; } };
const placeholder = (v) => !v || /[가-힣]/.test(v);

/* ---------- 작업(job) ---------- */
let job = { id: 0, lines: [], done: true, ok: false, error: '', result: null };
function newJob() { job = { id: job.id + 1, lines: [], done: false, ok: false, error: '', result: null }; return job; }
const log = (j, s) => { j.lines.push(s); if (j.lines.length > 400) j.lines.shift(); };
async function stepRun(j, label, cmd, opts = {}) {
  log(j, '▶ ' + label);
  const r = await sh(cmd, (l) => { if (!opts.quiet) log(j, '   ' + l); });
  if (r.code !== 0 && !opts.allowFail) throw Object.assign(new Error(label + ' 단계에서 실패했습니다.'), { out: r.out });
  return r;
}
function validPw(pw, id) {
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const common = ['12345678', '123456789', '1234567890', 'password', 'password1', 'admin1234', 'qwer1234', 'teacher123', 'teacher1234', 'aaaa1111', 'abcd1234', '11111111'];
  if (pw.length < 10) return '비밀번호는 10자 이상이어야 합니다.';
  if (classes < 2 || common.includes(pw.toLowerCase()) || (id && pw.toLowerCase().includes(id))) return '너무 쉬운 비밀번호입니다. 영문과 숫자를 섞고 아이디가 들어가지 않게 하세요.';
  return '';
}
function seedSql(id, name, pw) {
  const iter = Math.min(100000, Math.max(1000, Number(process.env.PBKDF2_ITER) || 25000));
  const salt = randomBytes(16).toString('hex');
  const hash = iter + '$' + pbkdf2Sync(pw, Buffer.from(salt, 'hex'), iter, 32, 'sha256').toString('hex');
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  return `INSERT INTO users (username, name, role, salt, hash, active, memo, created) VALUES (${q(id)}, ${q(name)}, 'admin', '${salt}', '${hash}', 1, '', ${Date.now()})
ON CONFLICT(username) DO UPDATE SET name = excluded.name, role = 'admin', salt = excluded.salt, hash = excluded.hash, active = 1;
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ${q(id)});
`;
}
async function ensureDb(j) {
  const cur = readToml('database_id');
  const list = await stepRun(j, '데이터베이스 확인', `${WR} d1 list --json`, { allowFail: true, quiet: true });
  let id = '';
  try { const arr = JSON.parse(list.out.slice(list.out.indexOf('['))); const hit = arr.find((d) => d.name === 'pinset'); if (hit) id = hit.uuid || hit.id || ''; } catch (_) {}
  if (id) log(j, '   이미 만들어진 데이터베이스(pinset)를 사용합니다.');
  else {
    const c = await stepRun(j, '데이터베이스 만들기', `${WR} d1 create pinset`);
    const m = c.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (!m) throw Object.assign(new Error('데이터베이스 ID를 찾지 못했습니다.'), { out: c.out });
    id = m[0];
  }
  if (cur !== id) { setToml({ database_id: id }); log(j, '   wrangler.toml 에 데이터베이스 ID를 기록했습니다.'); }
  return id;
}
function setToml(kv) {
  let t = readFileSync(join(HERE, 'wrangler.toml'), 'utf8');
  for (const [k, v] of Object.entries(kv)) t = t.replace(new RegExp('^' + k + '\\s*=.*$', 'm'), `${k} = "${v}"`);
  writeFileSync(join(HERE, 'wrangler.toml'), t);
}
/* ---------- R2 (교재 파일 저장소, 선택) ----------
   버킷이 있으면 자동으로 연결하고, 없으면 사용자가 고른 경우에만 만듭니다. R2 를 켜지 않은 계정은 예전처럼 D1 만 씁니다. */
const BUCKET = 'pinset-books';
const R2_BLOCK = /\n*(?:# 교재 파일 저장소[^\n]*\n)?\[\[r2_buckets\]\][^\[]*/g;
function setR2Toml(on) {
  const f = join(HERE, 'wrangler.toml');
  let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace(R2_BLOCK, '\n').trimEnd() + '\n';
  if (on) t += '\n# 교재 파일 저장소 (R2). 설치 프로그램이 적습니다.\n[[r2_buckets]]\nbinding = "FILES"\nbucket_name = "' + BUCKET + '"\n';
  writeFileSync(f, t);
}
async function r2State() {
  const r = await sh(`${WR} r2 bucket list`);
  if (r.code === 0) return { s: new RegExp('^\\s*name:\\s*' + BUCKET + '\\s*$', 'm').test(r.out) ? 'on' : 'ready', out: r.out };
  return { s: /10042|enable R2/i.test(r.out) ? 'off' : 'unknown', out: r.out };
}
async function ensureR2(j, want) {
  log(j, '▶ 교재 파일 저장소(R2) 확인');
  const st = await r2State();
  if (st.s === 'on') { setR2Toml(true); log(j, '   R2 저장소(' + BUCKET + ')를 사용합니다.'); return true; }
  if (st.s === 'ready' && want) {
    await stepRun(j, 'R2 저장소 만들기', `${WR} r2 bucket create ${BUCKET}`, { quiet: true });
    if (!DRY && (await r2State()).s !== 'on') throw new Error('R2 저장소를 만들었지만 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.');
    setR2Toml(true); log(j, '   R2 저장소(' + BUCKET + ')를 만들었습니다.'); return true;
  }
  if (st.s === 'off' && want) throw new Error('이 Cloudflare 계정에서 R2가 켜져 있지 않습니다. 대시보드 → R2에서 먼저 켜거나, R2 선택을 끄고 다시 진행하세요.');
  // R2 를 쓰던 사이트인데 저장소를 확인하지 못한 채 올리면 교재 이미지가 열리지 않으므로 멈춥니다.
  const c = await sh(`${WR} d1 execute pinset --remote --json --command "SELECT COUNT(*) AS n FROM r2_files"`);
  const used = Number((c.out.match(/"n":\s*(\d+)/) || [])[1]) || 0;
  if (used || want) throw Object.assign(new Error(used ? '이 사이트는 교재 파일을 R2에 저장하고 있는데 저장소(' + BUCKET + ')를 확인하지 못했습니다. 그대로 올리면 교재가 열리지 않아 중단했습니다.' : 'R2 상태를 확인하지 못했습니다.'), { out: st.out });
  setR2Toml(false); log(j, '   R2를 쓰지 않습니다. 교재 파일은 데이터베이스(D1)에 저장합니다.');
  return false;
}
async function putAdmin(j, id, name, pw) {
  await stepRun(j, '데이터베이스 표 준비', `${WR} d1 execute pinset --remote --yes --file=schema.sql`, { quiet: true });
  let r;
  try {
    writeFileSync(join(HERE, 'seed.sql'), seedSql(id, name, pw), 'utf8');
    r = await stepRun(j, '관리자 계정 저장', `${WR} d1 execute pinset --remote --yes --file=seed.sql`, { allowFail: true, quiet: true });
  } finally { try { unlinkSync(join(HERE, 'seed.sql')); } catch (_) {} }
  if (r.code !== 0) throw Object.assign(new Error('관리자 계정을 저장하지 못했습니다.'), { out: r.out });
  log(j, '   완료 (임시 파일은 삭제했습니다)');
}
async function deploy(j, project, knownBranch) {
  let branch = knownBranch || 'main';
  const c = await stepRun(j, '사이트 프로젝트 준비', `${WR} pages project create ${project} --production-branch main`, { allowFail: true, quiet: true });
  if (c.code !== 0 && !knownBranch) {
    // 이미 있는 프로젝트: 정식(production) 배포에 쓰인 브랜치 이름을 찾는다
    const dl = await stepRun(j, '기존 사이트 설정 확인', `${WR} pages deployment list --project-name ${project} --environment production --json`, { allowFail: true, quiet: true });
    try { const arr = JSON.parse(dl.out.slice(dl.out.indexOf('['))); const b = arr[0] && (arr[0].Branch || arr[0].branch); if (b && /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/.test(b)) branch = b; } catch (_) {}
    log(j, '   기존 사이트를 사용합니다 (브랜치: ' + branch + ')');
  }
  j.branch = branch;
  const d = await stepRun(j, '사이트 올리기 (몇 분 걸립니다)', `${WR} pages deploy public --project-name ${project} --branch ${branch}`);
  let url = '';
  const pl = await stepRun(j, '주소 확인', `${WR} pages project list --json`, { allowFail: true, quiet: true });
  try {
    const arr = JSON.parse(pl.out.slice(pl.out.indexOf('[')));
    const hit = arr.find((p) => (p['Project Name'] || p.name) === project);
    const doms = JSON.stringify(hit || {}).match(/[a-z0-9-]+\.pages\.dev/gi) || [];
    const prod = doms.find((x) => x.split('.').length === 3);
    if (prod) url = 'https://' + prod;
  } catch (_) {}
  if (!url) { const m = d.out.match(/https:\/\/[a-z0-9-]+\.pages\.dev/gi); url = m ? m[m.length - 1] : ''; }
  return url;
}
const saveMark = (o) => writeFileSync(MARK, JSON.stringify({ ...o, installedAt: new Date().toISOString() }, null, 2), 'utf8');
const loadMark = () => { try { return JSON.parse(readFileSync(MARK, 'utf8')); } catch (_) { return null; } };

async function runJob(fn) {
  const j = newJob();
  (async () => {
    try { j.result = await fn(j); j.ok = true; }
    catch (e) { j.error = e.message || String(e); if (e.out) String(e.out).split('\n').slice(-12).forEach((l) => l.trim() && log(j, '   ' + l.trim())); }
    j.done = true;
  })();
  return j;
}

/* ---------- API ---------- */
const NAME_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const ID_RE = /^[a-z0-9_.-]{2,40}$/;
async function whoami() {
  const r = await sh(`${WR} whoami`);
  const out = r.out;
  const loggedIn = r.code === 0 && !/not authenticated|not logged in/i.test(out);
  const accounts = [];
  if (loggedIn) for (const line of out.split('\n')) { const m = line.match(/([0-9a-f]{32})/i); if (m) { const nm = line.replace(/[│|]/g, ' ').replace(m[1], '').trim().replace(/\s+/g, ' '); accounts.push({ id: m[1], name: nm || m[1] }); } }
  return { loggedIn, accounts };
}
async function api(path, body) {
  if (path === '/s/whoami') return await whoami();
  if (path === '/s/account') { accountId = String(body.id || '').replace(/[^0-9a-f]/gi, '').slice(0, 32); return { ok: true }; }
  if (path === '/s/login') { const j = await runJob(async (jj) => { log(jj, '브라우저에서 Cloudflare 로그인 창이 열리면 "Allow(허용)"을 누르세요.'); await stepRun(jj, 'Cloudflare 로그인', `${WR} login`); }); return { id: j.id }; }
  if (path === '/s/info') {
    const mark = loadMark();
    let projects = [];
    const pl = await sh(`${WR} pages project list --json`);
    try { projects = JSON.parse(pl.out.slice(pl.out.indexOf('['))).map((p) => p['Project Name'] || p.name).filter(Boolean); } catch (_) {}
    const dl = await sh(`${WR} d1 list --json`);
    let dbExists = false;
    try { dbExists = JSON.parse(dl.out.slice(dl.out.indexOf('['))).some((d) => d.name === 'pinset'); } catch (_) {}
    const r2 = (await r2State()).s;
    return { mark, projects, dbExists, r2, defaultProject: (mark && mark.project) || (placeholder(readToml('database_id')) ? (projects[0] || 'question') : readToml('name')) || 'question' };
  }
  if (path === '/s/r2') return { r2: (await r2State()).s };
  if (path === '/s/job') return { id: job.id, lines: job.lines, done: job.done, ok: job.ok, error: job.error, result: job.result };
  if (path === '/s/install') {
    const { project, adminId, adminName, password } = body;
    const id = String(adminId || '').toLowerCase().trim();
    if (!NAME_RE.test(project || '')) return { error: '사이트 이름은 영문 소문자·숫자·하이픈 2자 이상으로 입력하세요.' };
    if (!ID_RE.test(id)) return { error: '아이디는 영문 소문자·숫자·._- 2~40자로 입력하세요.' };
    const e = validPw(String(password || ''), id); if (e) return { error: e };
    if (!job.done) return { error: '이미 다른 작업이 진행 중입니다.' };
    const name = String(adminName || '선생님').slice(0, 20);
    const j = await runJob(async (jj) => {
      setToml({ name: project });
      await ensureDb(jj);
      await putAdmin(jj, id, name, password);
      const r2 = await ensureR2(jj, !!body.r2);
      const url = await deploy(jj, project);
      saveMark({ project, r2, adminId: id, adminName: name, url, branch: jj.branch, databaseId: readToml('database_id') });
      return { url };
    });
    return { id: j.id };
  }
  if (path === '/s/reset') {
    const mark = loadMark(); const id = String(body.adminId || (mark && mark.adminId) || '').toLowerCase().trim();
    if (!ID_RE.test(id)) return { error: '관리자 아이디를 확인하세요.' };
    const e = validPw(String(body.password || ''), id); if (e) return { error: e };
    if (!job.done) return { error: '이미 다른 작업이 진행 중입니다.' };
    const j = await runJob(async (jj) => { await ensureDb(jj); await putAdmin(jj, id, (mark && mark.adminName) || '선생님', body.password); return { url: mark && mark.url }; });
    return { id: j.id };
  }
  if (path === '/s/redeploy') {
    const mark = loadMark(); if (!mark) return { error: '설치 기록이 없습니다.' };
    if (!job.done) return { error: '이미 다른 작업이 진행 중입니다.' };
    const j = await runJob(async (jj) => { setToml({ name: mark.project }); await ensureDb(jj); const r2 = await ensureR2(jj, !!body.r2); const url = await deploy(jj, mark.project, mark.branch); saveMark({ ...mark, r2, url: url || mark.url, branch: jj.branch }); return { url: url || mark.url }; });
    return { id: j.id };
  }
  if (path === '/s/update') {
    const project = String(body.project || '').trim().toLowerCase();
    if (!NAME_RE.test(project)) return { error: '사이트 이름을 확인하세요. (영문 소문자·숫자·하이픈)' };
    if (!job.done) return { error: '이미 다른 작업이 진행 중입니다.' };
    const j = await runJob(async (jj) => {
      const pl = await stepRun(jj, '사이트 목록 확인', `${WR} pages project list --json`, { allowFail: true, quiet: true });
      let names = []; try { names = JSON.parse(pl.out.slice(pl.out.indexOf('['))).map((p) => p['Project Name'] || p.name).filter(Boolean); } catch (_) {}
      if (!names.includes(project)) throw new Error('"' + project + '" 이름의 사이트를 이 Cloudflare 계정에서 찾지 못했습니다.' + (names.length ? ' (이 계정의 사이트: ' + names.join(', ') + ')' : ''));
      const dl = await stepRun(jj, '데이터베이스 확인', `${WR} d1 list --json`, { allowFail: true, quiet: true });
      let dbId = ''; try { const hit = JSON.parse(dl.out.slice(dl.out.indexOf('['))).find((d) => d.name === 'pinset'); if (hit) dbId = hit.uuid || hit.id || ''; } catch (_) {}
      if (!dbId) throw new Error('기존 데이터베이스(pinset)를 찾지 못했습니다. 처음 설치라면 "관리자 계정 만들기"로 진행하세요.');
      setToml({ name: project, database_id: dbId });
      await stepRun(jj, '데이터베이스 표 확인', `${WR} d1 execute pinset --remote --yes --file=schema.sql`, { allowFail: true, quiet: true });
      const r2 = await ensureR2(jj, !!body.r2);
      const url = await deploy(jj, project);
      saveMark({ project, r2, adminId: String(body.adminId || 'admin'), adminName: '선생님', url, branch: jj.branch, databaseId: dbId });
      return { url };
    });
    return { id: j.id };
  }
  if (path === '/s/quit') { setTimeout(() => process.exit(0), 300); return { ok: true }; }
  return { error: 'not found' };
}

/* ---------- 화면 ---------- */
const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>핀셋질문 설치</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;color:#111827}
.wrap{max-width:640px;margin:0 auto;padding:24px 16px 60px}h1{font-size:22px;margin:8px 0 4px}.sub{color:#6b7280;font-size:13px;margin-bottom:18px}
.steps{display:flex;gap:6px;margin:14px 0 18px}.st{flex:1;text-align:center;font-size:12px;padding:8px 4px;border-radius:10px;background:#e5e7eb;color:#6b7280;font-weight:700}.st.on{background:#2563eb;color:#fff}.st.ok{background:#dcfce7;color:#166534}
.card{background:#fff;border-radius:16px;padding:20px;box-shadow:0 2px 10px rgba(15,23,42,.06);margin-bottom:14px}
label{display:block;font-size:12px;font-weight:700;margin:12px 0 4px;color:#374151}input,select{width:100%;padding:12px;border:1px solid #d1d5db;border-radius:10px;font-size:15px;background:#fff;color:#111}
button{border:0;border-radius:10px;padding:13px 18px;font-size:15px;font-weight:700;cursor:pointer;background:#2563eb;color:#fff;width:100%;margin-top:16px}button.sec{background:#f3f4f6;color:#111}button:disabled{opacity:.5;cursor:default}
.note{font-size:12px;color:#6b7280;line-height:1.6;margin-top:8px}.warn{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.6;margin-top:10px}
.err{color:#b91c1c;font-size:13px;margin-top:10px;min-height:16px;white-space:pre-line}pre{background:#0b1020;color:#cbd5e1;border-radius:10px;padding:12px;font-size:12px;max-height:260px;overflow:auto;white-space:pre-wrap;margin:12px 0 0}
ol.g{margin:6px 0 6px;padding-left:18px}ol.g li{margin:3px 0}.note a{color:#2563eb;font-weight:700}button.mini{width:auto;margin-top:4px;padding:8px 12px;font-size:12px}
a.big{display:block;text-align:center;background:#16a34a;color:#fff;border-radius:10px;padding:14px;font-weight:700;text-decoration:none;margin-top:12px;word-break:break-all}.hide{display:none}
</style></head><body><div class="wrap">
<h1>📌 핀셋질문 설치</h1><div class="sub">이 창은 내 컴퓨터에서만 열립니다. 설치 중에는 검은 창(터미널)을 닫지 마세요.</div>
<div class="steps"><div class="st" id="s1">1 Cloudflare 로그인</div><div class="st" id="s2">2 관리자 계정</div><div class="st" id="s3">3 설치·배포</div></div>
<div id="v-boot" class="card">확인하는 중…</div>

<div id="v-login" class="card hide"><b>1단계. Cloudflare 로그인</b>
<p class="note">Cloudflare 계정이 없다면 먼저 dash.cloudflare.com 에서 무료로 가입하세요. 아래 버튼을 누르면 브라우저 창이 새로 열립니다. 로그인한 뒤 <b>Allow(허용)</b>를 누르세요.</p>
<button id="b-login">Cloudflare 로그인</button><div class="err" id="e-login"></div><pre id="p-login" class="hide"></pre></div>

<div id="v-acct" class="card hide"><b>Cloudflare 계정 선택</b><label>여러 계정이 있습니다. 사용할 계정을 고르세요.</label><select id="sel-acct"></select><button id="b-acct">선택</button></div>

<div id="v-found" class="card hide"><b>기존 사이트를 찾았습니다</b>
<p class="note">이 Cloudflare 계정에 이미 만들어진 핀셋질문 사이트와 데이터베이스가 있습니다. 학생 계정, 질문 기록, 업로드한 교재, 관리자 비밀번호는 그대로 유지됩니다.</p>
<label>사이트 이름</label><input id="u-project" list="u-list" autocomplete="off"><datalist id="u-list"></datalist>
<div class="note">Cloudflare 대시보드(Workers &amp; Pages)에 보이는 프로젝트 이름입니다.</div>
<div class="r2box"></div>
<button id="b-update" style="background:#16a34a">⬆️ 사이트 업데이트하기</button>
<div class="note">새로 받은 파일(업데이트 zip)을 app 폴더에 덮어쓴 뒤 누르세요. 비밀번호는 바뀌지 않습니다.</div>
<div class="err" id="e-found"></div>
<hr style="border:0;border-top:1px solid #e5e7eb;margin:18px 0">
<button class="sec" id="b-go-fresh">🔑 비밀번호를 바꾸거나 관리자 계정을 새로 입력하기</button></div>

<div id="v-fresh" class="card hide"><b>2단계. 관리자(선생님) 계정 만들기</b>
<div id="n-exist" class="warn hide"></div>
<label>사이트 이름 (주소에 쓰입니다)</label><input id="f-project" autocomplete="off"><div class="note">영문 소문자·숫자·하이픈. 예: myschool → myschool.pages.dev (이미 쓰는 이름이면 뒤에 글자가 붙을 수 있습니다)</div>
<label>관리자 아이디</label><input id="f-id" value="admin" autocomplete="off" autocapitalize="none">
<label>화면에 보일 이름</label><input id="f-name" value="선생님" autocomplete="off">
<label>비밀번호 (10자 이상, 영문+숫자 섞기)</label><input id="f-pw" type="password" autocomplete="new-password">
<label>비밀번호 한 번 더</label><input id="f-pw2" type="password" autocomplete="new-password">
<div class="note">이 비밀번호는 내 컴퓨터에서 암호화되어 서버에 저장됩니다. 잊으면 이 설치 프로그램을 다시 실행해 바꿀 수 있습니다.</div>
<div class="r2box"></div>
<div class="err" id="e-fresh"></div><button id="b-install">설치 시작</button><button class="sec hide" id="b-back3">← 사이트 업데이트 화면으로</button></div>

<div id="v-inst" class="card hide"><b>이미 설치되어 있습니다</b>
<p class="note" id="t-inst"></p><a class="big" id="a-inst" target="_blank"></a>
<hr style="border:0;border-top:1px solid #e5e7eb;margin:18px 0">
<b>무엇을 하시겠어요?</b>
<button id="b-go-reset">🔑 비밀번호 바꾸기</button>
<div class="note">비밀번호를 잊어버렸을 때도 여기서 새로 정할 수 있습니다.</div>
<button id="b-go-upd" style="background:#16a34a">⬆️ 사이트 업데이트하기</button>
<div class="note">수정된 파일(업데이트 zip)을 app 폴더에 덮어쓴 뒤 누르세요.</div>
<button class="sec" id="b-quit0">아무것도 하지 않고 닫기</button></div>

<div id="v-reset" class="card hide"><b>비밀번호 바꾸기</b>
<label>관리자 아이디</label><input id="r-id" autocomplete="off" autocapitalize="none">
<label>새 비밀번호 (10자 이상, 영문+숫자 섞기)</label><input id="r-pw" type="password" autocomplete="new-password">
<label>새 비밀번호 한 번 더</label><input id="r-pw2" type="password" autocomplete="new-password">
<div class="note">학생 계정, 질문 기록, 업로드한 교재는 그대로 유지됩니다. 기존 관리자 로그인은 모두 풀립니다.</div>
<div class="err" id="e-reset"></div><button id="b-reset">비밀번호 변경</button><button class="sec" id="b-back1">← 뒤로</button></div>

<div id="v-upd" class="card hide"><b>사이트 업데이트하기</b>
<p class="note">업데이트 zip 안의 <b>app 폴더를 지금 이 app 폴더에 덮어쓴(병합한)</b> 뒤 아래 버튼을 누르세요. 이미 덮어썼다면 바로 시작하면 됩니다.</p>
<div class="warn">학생 계정, 질문 기록, 업로드한 교재, 비밀번호는 그대로 유지됩니다. 업로드에 몇 분 걸리며, 끝나면 학생 기기에서는 사이트를 껐다 켜거나 새로고침을 두 번 하면 새 버전이 보입니다.</div>
<div class="r2box"></div>
<div class="err" id="e-upd"></div><button id="b-redeploy" style="background:#16a34a">업데이트 시작</button><button class="sec" id="b-back2">← 뒤로</button></div>

<div id="v-run" class="card hide"><b id="t-run">진행 중…</b><p class="note">완료될 때까지 이 창과 검은 창을 닫지 마세요. 배포는 몇 분 걸립니다.</p><pre id="p-run"></pre><div class="err" id="e-run"></div></div>

<div id="v-done" class="card hide"><b id="t-done">완료</b><div id="d-body"></div><button class="sec" id="b-quit">설치 창 닫기</button></div>
</div>
<script>
const T=new URLSearchParams(location.search).get('t');
const $=(i)=>document.getElementById(i);
const call=async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'x-t':T,'content-type':'application/json'},body:JSON.stringify(b||{})});return r.json();};
const show=(...ids)=>{['v-boot','v-login','v-acct','v-found','v-fresh','v-inst','v-reset','v-upd','v-run','v-done'].forEach(x=>$(x).classList.toggle('hide',!ids.includes(x)));};
const mark=(n)=>[1,2,3].forEach(i=>{$('s'+i).className='st '+(i<n?'ok':i==n?'on':'');});
let INFO=null;
function r2Boxes(){
  const H={on:'<div class="note">교재 파일 저장소: <b>R2 사용 중</b>. 새 교재 파일은 D1이 300MB가 될 때까지 D1에, 그 뒤에는 R2에 저장됩니다.</div>',
  ready:'<div class="warn"><label style="margin:0;display:flex;gap:8px;align-items:flex-start;font-size:13px"><input type="checkbox" class="r2ck" style="width:auto;margin-top:2px"><span><b>R2 사용하기</b> (무료 10GB). D1이 300MB를 넘으면 새 교재 파일을 R2에 저장</span></label>지금은 R2가 연결되어 있지 않습니다. <b>체크하지 않으면 D1만 사용합니다.</b> 이미 올린 교재는 그대로 둡니다. 요금이 나오지 않도록 9GB에서 업로드를 막습니다. 한 번 켜면 다음 업데이트부터는 자동으로 이어집니다.</div>',
  off:'<div class="note"><b>R2 꺼짐</b> · 교재 파일은 데이터베이스(D1, 무료 500MB)에만 저장됩니다. 이대로 진행해도 됩니다.<details style="margin-top:6px"><summary style="cursor:pointer;font-weight:700;color:#2563eb">교재를 더 많이 올리려면: R2 켜는 방법 (무료 10GB)</summary>'
  +'<ol class="g"><li><a href="https://dash.cloudflare.com/?to=/:account/r2/overview" target="_blank" rel="noopener">Cloudflare R2 화면 열기</a> (여기서 로그인한 계정과 같은 계정으로)</li><li>결제 수단(카드 등)을 입력하고 R2 구독을 마칩니다. 무료 범위 안에서는 요금이 없습니다.</li><li>버킷(저장소)은 만들지 마세요. 설치 프로그램이 만듭니다.</li><li>이 창으로 돌아와 아래 버튼을 누르고, 나타나는 <b>R2 사용하기</b>를 체크합니다.</li></ol>'
  +'<button type="button" class="sec mini r2re">R2를 켰습니다. 다시 확인</button> <span class="r2msg"></span><br>요금 보호: 이 앱은 9GB에서 업로드를 막습니다. Cloudflare에는 R2 요금을 자동으로 막는 설정이 없으니 <a href="https://dash.cloudflare.com/?to=/:account/billing" target="_blank" rel="noopener">Billing</a> → Billable Usage → Create budget alert에서 알림 메일도 켜 두세요.</details></div>',
  unknown:'<div class="note">R2 상태를 확인하지 못했습니다. 진행하면서 다시 확인합니다.</div>'};
  document.querySelectorAll('.r2box').forEach(e=>{e.innerHTML=H[INFO.r2]||'';});
  document.querySelectorAll('.r2re').forEach(b=>{b.onclick=async()=>{const m=b.parentElement.querySelector('.r2msg');b.disabled=true;m.textContent='확인하는 중…';let s='unknown';try{s=(await call('/s/r2')).r2;}catch(_){}b.disabled=false;
    if(s==='ready'||s==='on'){INFO.r2=s;r2Boxes();}else m.textContent=s==='off'?'아직 꺼져 있습니다. 같은 계정인지 확인하고 잠시 뒤 다시 눌러 주세요.':'확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요.';};});
  document.querySelectorAll('.r2ck').forEach(c=>{c.onchange=()=>document.querySelectorAll('.r2ck').forEach(x=>{x.checked=c.checked;});});
}
const r2=()=>[...document.querySelectorAll('.r2ck')].some(c=>c.checked);
async function poll(onLine){for(;;){const j=await call('/s/job');onLine(j);if(j.done)return j;await new Promise(r=>setTimeout(r,1000));}}
async function start(){
  mark(1);show('v-boot');
  const w=await call('/s/whoami');
  if(!w.loggedIn){show('v-login');return;}
  if(w.accounts.length>1){const s=$('sel-acct');s.replaceChildren(...w.accounts.map(a=>new Option(a.name,a.id)));show('v-acct');return;}
  if(w.accounts.length===1) await call('/s/account',{id:w.accounts[0].id});
  await afterLogin();
}
async function afterLogin(){
  show('v-boot');$('v-boot').textContent='설치 상태를 확인하는 중…';
  INFO=await call('/s/info');r2Boxes();
  if(INFO.mark){mark(4);$('t-inst').textContent='사이트 주소: '+(INFO.mark.url||'(기록 없음)')+'   ·   관리자 아이디: '+INFO.mark.adminId;const a=$('a-inst');a.textContent='사이트 열기 '+(INFO.mark.url||'');a.href=INFO.mark.url||'#';$('r-id').value=INFO.mark.adminId;show('v-inst');return;}
  $('f-project').value=INFO.defaultProject;
  if(INFO.dbExists){$('u-project').value=INFO.defaultProject;$('u-list').innerHTML=(INFO.projects||[]).map(x=>'<option value="'+x+'">').join('');$('b-back3').classList.remove('hide');const n=$('n-exist');n.classList.remove('hide');n.textContent='이미 만들어진 데이터베이스가 발견되었습니다. 이전과 같은 사이트 이름과 관리자 아이디로 입력하면 비밀번호만 바뀌고, 학생 계정과 질문 기록은 그대로 유지됩니다.'+(INFO.projects.length?' (기존 사이트: '+INFO.projects.join(', ')+')':'');mark(2);show('v-found');return;}
  mark(2);
  if(false){const n=$('n-exist');n.classList.remove('hide');n.textContent='이미 만들어진 데이터베이스가 발견되었습니다. 이전과 같은 사이트 이름과 관리자 아이디로 입력하면 비밀번호만 바뀌고, 학생 계정과 질문 기록은 그대로 유지됩니다.'+(INFO.projects.length?' (기존 사이트: '+INFO.projects.join(', ')+')':'');}
  show('v-fresh');
}
$('b-login').onclick=async()=>{$('b-login').disabled=true;$('e-login').textContent='';const p=$('p-login');p.classList.remove('hide');await call('/s/login');
  const j=await poll(j=>{p.textContent=j.lines.join('\\n');});
  if(!j.ok){$('e-login').textContent='로그인에 실패했습니다. 다시 눌러 보세요.';$('b-login').disabled=false;return;}$('b-login').disabled=false;start();};
$('b-acct').onclick=async()=>{await call('/s/account',{id:$('sel-acct').value});afterLogin();};
function runView(title,n){mark(n);$('t-run').textContent=title;$('e-run').textContent='';$('p-run').textContent='';show('v-run');}
async function watch(title,n,doneTitle,after){
  runView(title,n);
  const j=await poll(j=>{const p=$('p-run');p.textContent=j.lines.join('\\n');p.scrollTop=p.scrollHeight;});
  if(!j.ok){$('e-run').textContent='✖ '+j.error+'\\n위 로그를 복사해 도움을 요청하세요. (비밀번호는 기록에 나오지 않습니다)';const b=document.createElement('button');b.className='sec';b.textContent='처음으로';b.onclick=()=>location.reload();$('v-run').appendChild(b);return;}
  mark(4);$('t-done').textContent=doneTitle;$('d-body').innerHTML=after(j.result||{});show('v-done');
}
$('b-install').onclick=async()=>{
  const pw=$('f-pw').value;if(pw!==$('f-pw2').value){$('e-fresh').textContent='비밀번호 두 칸이 다릅니다.';return;}
  const r=await call('/s/install',{project:$('f-project').value.trim().toLowerCase(),adminId:$('f-id').value,adminName:$('f-name').value,password:pw,r2:r2()});
  if(r.error){$('e-fresh').textContent=r.error;return;}
  watch('설치 중…',3,'설치 완료',(res)=>'<p class="note">사이트 주소</p><a class="big" target="_blank" href="'+(res.url||'#')+'">'+(res.url||'(Cloudflare 대시보드에서 확인)')+'</a><div class="warn">① 위 주소로 접속해 관리자 아이디/비밀번호로 로그인<br>② 홈 화면 아래 “관리자 화면” → “학생 계정”에서 학생 계정 만들기<br>③ Cloudflare 계정에 2단계 인증 켜기<br>④ 이 폴더(특히 app 폴더)는 지우지 마세요. 나중에 수정·비밀번호 변경에 필요합니다.<br>처음 만든 사이트는 보안 인증서 준비에 몇 분~십수 분 걸려 접속 오류가 날 수 있습니다.</div>');
};
$('b-reset').onclick=async()=>{
  const pw=$('r-pw').value;if(pw!==$('r-pw2').value){$('e-reset').textContent='비밀번호 두 칸이 다릅니다.';return;}
  const r=await call('/s/reset',{adminId:$('r-id').value,password:pw});if(r.error){$('e-reset').textContent=r.error;return;}
  watch('비밀번호 변경 중…',3,'비밀번호를 변경했습니다',()=>'<p class="note">새 비밀번호로 로그인하세요. 기존 로그인은 모두 해제되었습니다.</p>');
};
$('b-go-fresh').onclick=()=>{show('v-fresh');};
$('b-back3').onclick=()=>show('v-found');
$('b-update').onclick=async()=>{const r=await call('/s/update',{project:$('u-project').value.trim().toLowerCase(),r2:r2()});if(r.error){$('e-found').textContent=r.error;return;}
  watch('사이트 올리는 중…',3,'업데이트했습니다',(res)=>'<p class="note">학생 기기에서는 사이트를 껐다 켜거나 새로고침을 두 번 하면 새 버전이 보입니다.</p><a class="big" target="_blank" href="'+(res.url||'#')+'">'+(res.url||'')+'</a>');};
$('b-go-reset').onclick=()=>{$('e-reset').textContent='';show('v-reset');};
$('b-go-upd').onclick=()=>{$('e-upd').textContent='';show('v-upd');};
$('b-back1').onclick=()=>show('v-inst');
$('b-back2').onclick=()=>show('v-inst');
$('b-quit0').onclick=()=>$('b-quit').onclick();
$('b-redeploy').onclick=async()=>{const r=await call('/s/redeploy',{r2:r2()});if(r.error){$('e-upd').textContent=r.error;return;}
  watch('사이트 올리는 중…',3,'다시 올렸습니다',(res)=>'<a class="big" target="_blank" href="'+(res.url||'#')+'">'+(res.url||'')+'</a>');};
$('b-quit').onclick=async()=>{await call('/s/quit');document.body.innerHTML='<div class="wrap"><div class="card">설치 창을 닫았습니다. 이 브라우저 탭은 닫아도 됩니다.</div></div>';};
start();
</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/' && req.method === 'GET') {
    if (u.searchParams.get('t') !== TOKEN) { res.writeHead(403); return res.end('forbidden'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PAGE);
  }
  if (u.pathname.startsWith('/s/') && req.method === 'POST' && req.headers['x-t'] === TOKEN && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) {
    let raw = ''; req.on('data', (d) => { raw += d; if (raw.length > 20000) req.destroy(); });
    req.on('end', async () => {
      let body = {}; try { body = JSON.parse(raw || '{}'); } catch (_) {}
      let out; try { out = await api(u.pathname, body); } catch (e) { out = { error: String(e.message || e) }; }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404); res.end('not found');
});
server.listen(Number(process.env.SETUP_PORT) || 0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/?t=${TOKEN}`;
  console.log('==============================================');
  console.log('  핀셋질문 설치 프로그램');
  console.log('==============================================');
  console.log('브라우저에 설치 창이 열립니다. 열리지 않으면 아래 주소를 브라우저에 붙여 넣으세요.');
  console.log('  ' + url);
  console.log('\n※ 설치가 끝날 때까지 이 검은 창을 닫지 마세요.');
  if (process.env.SETUP_NO_OPEN !== '1') {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    spawn(cmd, { shell: true, stdio: 'ignore' }).on('error', () => {});
  }
});
