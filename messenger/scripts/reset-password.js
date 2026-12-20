'use strict';
// 사용법: npm run reset-password -- <아이디>   (관리자 비밀번호 분실 시 서버에서 직접 실행)
const username = process.argv[2];
if (!username) {
  console.error('사용법: npm run reset-password -- <아이디>');
  process.exit(1);
}
const db = require('../server/db');
const auth = require('../server/auth');
const u = db.get('SELECT * FROM users WHERE username = ?', username);
if (!u) {
  console.error(`사용자를 찾을 수 없습니다: ${username}`);
  process.exit(1);
}
const pw = auth.randomPassword();
db.run('UPDATE users SET pw_hash = ?, must_change = 1, active = 1 WHERE id = ?', auth.hashPassword(pw), u.id);
auth.destroyUserSessions(u.id);
console.log(`${u.name}(${u.username}) 임시 비밀번호: ${pw}`);
