// 관리자 계정 만들기(또는 비밀번호 재설정)용 SQL을 출력합니다.
// 사용법:  node make-admin.mjs 아이디 "표시이름" 비밀번호 > seed.sql
// (서버에 PBKDF2_ITER 환경변수를 설정했다면 같은 값을 줘서 실행: PBKDF2_ITER=100000 node make-admin.mjs ...)
import { pbkdf2Sync, randomBytes } from 'node:crypto';
const [, , rawUser, name, password] = process.argv;
if (!rawUser || !name || !password || password.length < 8) {
  console.error('사용법: node make-admin.mjs 아이디 "표시이름" 비밀번호(8자 이상) > seed.sql');
  process.exit(1);
}
const username = rawUser.trim().toLowerCase();
if (!/^[a-z0-9_.-]{2,40}$/.test(username)) { console.error('아이디는 영문 소문자·숫자·._- 2~40자만 쓸 수 있습니다.'); process.exit(1); }
const iter = Math.min(100000, Math.max(1000, Number(process.env.PBKDF2_ITER) || 25000));
const salt = randomBytes(16).toString('hex');
const hash = iter + '$' + pbkdf2Sync(password, Buffer.from(salt, 'hex'), iter, 32, 'sha256').toString('hex');
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
console.log(`INSERT INTO users (username, name, role, salt, hash, active, memo, created) VALUES (${q(username)}, ${q(name)}, 'admin', '${salt}', '${hash}', 1, '', ${Date.now()})
ON CONFLICT(username) DO UPDATE SET name = excluded.name, role = 'admin', salt = excluded.salt, hash = excluded.hash, active = 1;
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ${q(username)});`);
