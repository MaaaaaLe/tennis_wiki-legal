'use strict';
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');

const SCRYPT = { N: 16384, r: 8, p: 1 };

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 64, SCRYPT);
  return `s1$${salt.toString('base64')}$${h.toString('base64')}`;
}

function verifyPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const [v, s, h] = stored.split('$');
  if (v !== 's1' || !s || !h) return false;
  const expected = Buffer.from(h, 'base64');
  const actual = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64, SCRYPT);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)',
    sha(token), userId, now, now + config.sessionDays * 86400e3);
  return token;
}

function sessionUser(token) {
  if (!token) return null;
  const s = db.get('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
  if (!s) return null;
  if (s.expires_at < Date.now()) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', s.token_hash);
    return null;
  }
  const u = db.get('SELECT * FROM users WHERE id = ? AND active = 1', s.user_id);
  return u || null;
}

function destroySession(token) {
  if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
}

function destroyUserSessions(userId, exceptToken) {
  if (exceptToken) db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, sha(exceptToken));
  else db.run('DELETE FROM sessions WHERE user_id = ?', userId);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
  }
  return out;
}

// 로그인 실패 제한 (IP+아이디 기준 10회 실패 시 5분 잠금)
const failures = new Map();
function loginBlocked(key) {
  const f = failures.get(key);
  return f && f.count >= 10 && Date.now() - f.at < 5 * 60e3;
}
function loginFailed(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.at > 5 * 60e3) failures.set(key, { count: 1, at: Date.now() });
  else { f.count++; f.at = Date.now(); }
}
function loginOk(key) { failures.delete(key); }

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return '비밀번호는 8자 이상이어야 합니다.';
  if (pw.length > 200) return '비밀번호가 너무 깁니다.';
  const kinds = [/[a-zA-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(pw)).length;
  if (kinds < 2) return '영문, 숫자, 특수문자 중 2종류 이상을 조합해 주세요.';
  return null;
}

function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(10)) s += chars[b % chars.length];
  return s + '!' + (crypto.randomInt(90) + 10);
}

module.exports = {
  hashPassword, verifyPassword, createSession, sessionUser, destroySession, destroyUserSessions,
  parseCookies, loginBlocked, loginFailed, loginOk, validatePassword, randomPassword,
};
