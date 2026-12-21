'use strict';
// 최초 실행 시 기본 채널/관리자 계정 생성 (서버와 CLI 스크립트 공용)
const db = require('./db');
const config = require('./config');
const auth = require('./auth');
const M = require('./model');

function ensureDefaults() {
  const now = Date.now();
  if (!db.get('SELECT 1 FROM conversations WHERE is_default = 1')) {
    for (const ch of config.defaultChannels) {
      if (db.get("SELECT 1 FROM conversations WHERE type != 'dm' AND name = ?", ch.name)) continue;
      db.run("INSERT INTO conversations (type, name, topic, created_at, is_default) VALUES ('channel',?,?,?,1)", ch.name, ch.topic || '', now);
    }
    // 기존 사용자도 기본 채널에 가입
    for (const u of db.all('SELECT id FROM users')) M.joinDefaultChannels(u.id);
  }
  if (!db.get('SELECT 1 FROM users WHERE username = ?', 'admin') && !db.get('SELECT 1 FROM users WHERE is_admin = 1')) {
    const pw = process.env.ADMIN_PASSWORD || auth.randomPassword();
    const r = db.run(`INSERT INTO users (username, name, title, pw_hash, must_change, is_admin, color, created_at)
                      VALUES ('admin', '관리자', '시스템 관리자', ?, 1, 1, ?, ?)`, auth.hashPassword(pw), M.colorFor('admin'), now);
    M.joinDefaultChannels(Number(r.lastInsertRowid));
    console.log('==================================================');
    console.log(' 최초 관리자 계정이 생성되었습니다.');
    console.log(`   아이디: admin   비밀번호: ${pw}`);
    console.log(' 첫 로그인 시 비밀번호를 변경해야 합니다.');
    console.log('==================================================');
  }
  db.run('DELETE FROM sessions WHERE expires_at < ?', now);
}

module.exports = { ensureDefaults };
