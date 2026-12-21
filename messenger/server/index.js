'use strict';
// 사내 메신저 서버 진입점: HTTP(S) + REST API + WebSocket + 정적 파일
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const M = require('./model');
const hub = require('./hub');
const org = require('./org');
const { acceptUpgrade } = require('./ws');
const { ensureDefaults } = require('./init');
const ldap = require('./ldap');
const kerberos = require('./kerberos');
// AD 그룹이 많은 사용자의 Kerberos 티켓(PAC)은 16KB를 넘을 수 있어 헤더 한도를 늘림
const MAX_HEADER = 64 * 1024;

const PUBLIC = path.join(config.root, 'public');
const COOKIE = 'msid';

// ---------------- 유틸 ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const httpFail = (status, msg) => { throw new HttpError(status, msg); };

function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > limit) { reject(new HttpError(413, '요청이 너무 큽니다.')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const b = await readBody(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
}

function clientIp(req) {
  if (config.trustProxy && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function isSecure(req) {
  return !!req.socket.encrypted || (config.trustProxy && req.headers['x-forwarded-proto'] === 'https');
}

function sessionCookie(req, token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isSecure(req) ? '; Secure' : ''}`;
}

function currentUser(req) {
  const token = auth.parseCookies(req.headers.cookie)[COOKIE];
  return { user: auth.sessionUser(token), token };
}

function contentDisposition(type, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// ---------------- AD/LDAP 로그인 ----------------
const LDAP_STATUS = { notfound: 403, invalid: 401, ambiguous: 401, disabled: 403, expired: 403, mustReset: 403, locked: 403, group: 403 };

// AD 인증 성공 시 메신저 사용자 생성/갱신
function upsertLdapUser(profile, admin) {
  let row = db.get('SELECT * FROM users WHERE lower(username) = lower(?)', profile.username);
  const L = config.ldap;
  const isNew = !row;
  if (isNew) {
    if (!L.autoCreate) httpFail(403, '메신저에 등록되지 않은 계정입니다. 관리자에게 문의하세요.');
    if (!/^[A-Za-z0-9._-]{2,64}$/.test(profile.username)) httpFail(403, '메신저에서 사용할 수 없는 형식의 아이디입니다. 관리자에게 문의하세요.');
    const deptId = profile.department ? org.ensureDeptPath(profile.department) : null;
    const r = db.run(`INSERT INTO users (username, name, dept_id, title, email, phone, ext, emp_no, pw_hash, must_change, is_admin, color, created_at, auth_source)
                      VALUES (?,?,?,?,?,?,?,?,NULL,0,?,?,?,'ldap')`,
      profile.username, profile.name, deptId, profile.title || '', profile.email || '', profile.phone || '', profile.ext || '', profile.empNo || '',
      admin ? 1 : 0, M.colorFor(profile.username), Date.now());
    M.joinDefaultChannels(Number(r.lastInsertRowid));
    row = M.getUser(Number(r.lastInsertRowid));
    hub.onOrgChanged();
    return row;
  }
  if (!row.active) httpFail(403, '비활성화된 계정입니다. 관리자에게 문의하세요.');
  db.run("UPDATE users SET auth_source = 'ldap', must_change = 0 WHERE id = ?", row.id);
  if (L.syncProfile) {
    const keep = (v, old) => (v ? v : old);
    db.run('UPDATE users SET name = ?, title = ?, email = ?, phone = ?, ext = ?, emp_no = ? WHERE id = ?',
      keep(profile.name, row.name), keep(profile.title, row.title), keep(profile.email, row.email),
      keep(profile.phone, row.phone), keep(profile.ext, row.ext), keep(profile.empNo, row.emp_no), row.id);
    if (!row.dept_id && profile.department) db.run('UPDATE users SET dept_id = ? WHERE id = ?', org.ensureDeptPath(profile.department), row.id);
  }
  if (admin !== null && L.adminGroup) db.run('UPDATE users SET is_admin = ? WHERE id = ?', admin ? 1 : 0, row.id);
  const updated = M.getUser(row.id);
  if (JSON.stringify(M.publicUser(updated)) !== JSON.stringify(M.publicUser(row))) hub.onUserChanged(row.id);
  return updated;
}

async function loginUser(username, password) {
  const name = String(username || '').trim();
  const localOnly = !config.ldap.enabled || org.isLocalOnly(name) || org.isLocalOnly(ldap.normalizeUsername(name));
  if (localOnly) {
    const u = db.get('SELECT * FROM users WHERE lower(username) = lower(?)', name);
    if (!u || !auth.verifyPassword(String(password || ''), u.pw_hash)) return { fail: 'invalid' };
    if (!u.active) httpFail(403, '비활성화된 계정입니다. 관리자에게 문의하세요.');
    return { user: u };
  }
  let r;
  try {
    r = await ldap.authenticate(name, String(password ?? ''));
  } catch (e) {
    console.error('[ldap] 로그인 처리 오류:', e.message);
    httpFail(503, e.unreachable ? '사내 인증 서버(AD)에 연결할 수 없습니다. 잠시 후 다시 시도하거나 관리자에게 문의하세요.' : '사내 인증 서버 설정 오류입니다. 관리자에게 문의하세요.');
  }
  if (!r.ok) return { fail: r.reason };
  return { user: upsertLdapUser(r.profile, r.admin) };
}

// Kerberos로 확인된 Windows 사용자 → 메신저 계정
async function ssoUser(username) {
  if (org.isLocalOnly(username)) httpFail(403, '이 계정은 Windows 자동 로그인을 사용할 수 없습니다. 아이디/비밀번호로 로그인하세요.');
  if (config.ldap.enabled) {
    let r;
    try {
      r = await ldap.lookup(username);
    } catch (e) {
      console.error('[sso] AD 조회 오류:', e.message);
      httpFail(503, e.unreachable ? '사내 인증 서버(AD)에 연결할 수 없습니다. 잠시 후 다시 시도하거나 관리자에게 문의하세요.' : '사내 인증 서버 설정 오류입니다. 관리자에게 문의하세요.');
    }
    if (!r.ok) httpFail(LDAP_STATUS[r.reason] || 403, ldap.REASON_TEXT[r.reason] || ldap.REASON_TEXT.notfound);
    return upsertLdapUser(r.profile, r.admin);
  }
  const u = db.get('SELECT * FROM users WHERE lower(username) = lower(?)', username);
  if (!u) httpFail(403, '메신저에 등록되지 않은 계정입니다. 관리자에게 문의하세요.');
  if (!u.active) httpFail(403, '비활성화된 계정입니다. 관리자에게 문의하세요.');
  // 초기(기본) 비밀번호를 한 번도 바꾸지 않은 계정은 Windows 로그인 전용으로 전환하고 초기 비밀번호는 폐기
  if (u.must_change) {
    db.run("UPDATE users SET pw_hash = NULL, must_change = 0, auth_source = 'sso' WHERE id = ?", u.id);
    return M.getUser(u.id);
  }
  return u;
}

// ---------------- API ----------------
function bootstrap(user) {
  const convs = db.all('SELECT c.* FROM conversations c JOIN members m ON m.conv_id = c.id WHERE m.user_id = ?', user.id)
    .map((c) => M.convView(c, user.id));
  return {
    me: { ...M.publicUser(user), mustChange: !!user.must_change, presencePref: user.presence_pref || 'auto' },
    config: { workspaceName: config.workspaceName, iceServers: config.iceServers, maxUploadMB: config.maxUploadMB },
    users: db.all('SELECT * FROM users ORDER BY sort, name').map(M.publicUser),
    departments: M.departments(),
    conversations: convs,
    presence: hub.presenceMap(),
    calls: hub.activeCallsFor(user.id),
  };
}

function messagesQuery(conv, q) {
  const limit = Math.min(Math.max(Number(q.get('limit')) || 50, 1), 100);
  const before = Number(q.get('before')) || 0;
  const after = Number(q.get('after')) || 0;
  const around = Number(q.get('around')) || 0;
  const base = 'SELECT * FROM messages WHERE conv_id = ? AND parent_id IS NULL';
  let rows;
  if (around) {
    const older = db.all(`${base} AND id <= ? ORDER BY id DESC LIMIT ?`, conv.id, around, Math.ceil(limit / 2)).reverse();
    const newer = db.all(`${base} AND id > ? ORDER BY id ASC LIMIT ?`, conv.id, around, Math.floor(limit / 2));
    rows = [...older, ...newer];
    const hasOlder = older.length && !!db.get(`${base} AND id < ? LIMIT 1`, conv.id, older[0].id);
    const hasNewer = newer.length === Math.floor(limit / 2);
    return { messages: M.serializeMessages(rows), hasOlder, hasNewer };
  }
  if (after) {
    rows = db.all(`${base} AND id > ? ORDER BY id ASC LIMIT ?`, conv.id, after, limit + 1);
    const hasNewer = rows.length > limit;
    return { messages: M.serializeMessages(rows.slice(0, limit)), hasOlder: true, hasNewer };
  }
  rows = before
    ? db.all(`${base} AND id < ? ORDER BY id DESC LIMIT ?`, conv.id, before, limit + 1)
    : db.all(`${base} ORDER BY id DESC LIMIT ?`, conv.id, limit + 1);
  const hasOlder = rows.length > limit;
  return { messages: M.serializeMessages(rows.slice(0, limit).reverse()), hasOlder, hasNewer: false };
}

function readableConvIds(uid) {
  return db.all(`SELECT id FROM conversations WHERE type = 'channel'
                 UNION SELECT conv_id FROM members WHERE user_id = ?`, uid).map((r) => r.id);
}

function likeEscape(s) { return s.replace(/[\\%_]/g, (c) => '\\' + c); }

async function handleUpload(req, res, user, url) {
  const name = (url.searchParams.get('name') || 'file').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 200) || 'file';
  const max = config.maxUploadMB * 1024 * 1024;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > max) httpFail(413, `파일은 최대 ${config.maxUploadMB}MB까지 업로드할 수 있습니다.`);
  const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase().slice(0, 100);
  const month = new Date().toISOString().slice(0, 7);
  const dir = path.join(config.uploadDir, month);
  fs.mkdirSync(dir, { recursive: true });
  const stored = path.join(month, crypto.randomBytes(16).toString('hex'));
  const full = path.join(config.uploadDir, stored);
  const out = fs.createWriteStream(full, { flags: 'wx' });
  let size = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (d) => {
      size += d.length;
      if (size > max) { reject(new HttpError(413, `파일은 최대 ${config.maxUploadMB}MB까지 업로드할 수 있습니다.`)); req.destroy(); }
    });
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    req.on('error', reject);
  }).catch((e) => { out.destroy(); fs.rm(full, { force: true }, () => {}); throw e; });
  const w = Number(url.searchParams.get('w')) || null;
  const h = Number(url.searchParams.get('h')) || null;
  const r = db.run('INSERT INTO files (uploader_id, name, mime, size, stored, width, height, created_at) VALUES (?,?,?,?,?,?,?,?)',
    user.id, name, mime, size, stored, w, h, Date.now());
  json(res, 200, { file: M.fileView(db.get('SELECT * FROM files WHERE id = ?', Number(r.lastInsertRowid))) });
}

const INLINE = /^(image\/(png|jpeg|gif|webp|bmp)|video\/(mp4|webm|ogg)|audio\/(mpeg|ogg|wav|webm|mp4|x-wav)|application\/pdf|text\/plain)$/;

function serveFile(req, res, user, id) {
  const f = db.get('SELECT * FROM files WHERE id = ?', id);
  if (!f) httpFail(404, '파일을 찾을 수 없습니다.');
  if (f.uploader_id !== user.id) {
    const msg = f.message_id && db.get('SELECT conv_id, deleted FROM messages WHERE id = ?', f.message_id);
    if (!msg || msg.deleted || !M.canRead(M.getConv(msg.conv_id), user.id)) httpFail(404, '파일을 찾을 수 없습니다.');
  }
  const full = path.join(config.uploadDir, f.stored);
  if (!fs.existsSync(full)) httpFail(404, '파일이 서버에 없습니다.');
  const stat = fs.statSync(full);
  const url = new URL(req.url, 'http://x');
  const inline = INLINE.test(f.mime) && !url.searchParams.has('dl');
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': inline ? (f.mime === 'text/plain' ? 'text/plain; charset=utf-8' : f.mime) : 'application/octet-stream',
    'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', f.name),
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  };
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
    if (!range[1]) end = stat.size - 1;
    if (start < 0) start = 0;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(full).pipe(res);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const full = path.normalize(path.join(PUBLIC, rel));
  if (!full.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, SECURITY_HEADERS); return res.end('Not found'); }
    const type = MIME[path.extname(full)] || 'application/octet-stream';
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  });
}

// ---------------- 라우터 ----------------
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const method = req.method;

  if (!p.startsWith('/api/') && !p.startsWith('/files/')) {
    if (method !== 'GET' && method !== 'HEAD') httpFail(405, 'Method not allowed');
    return serveStatic(req, res, p);
  }

  // CSRF 방지: 변경 요청에는 커스텀 헤더 필수 (교차 출처 요청은 사전 검사 없이 보낼 수 없음)
  if (method !== 'GET' && method !== 'HEAD' && req.headers['x-requested-with'] !== 'messenger') httpFail(403, '잘못된 요청입니다.');

  if (p === '/api/login' && method === 'POST') {
    const { username, password } = await readJson(req);
    const key = `${clientIp(req)}|${ldap.normalizeUsername(username).toLowerCase()}`;
    if (auth.loginBlocked(key)) httpFail(429, '로그인 시도가 너무 많습니다. 5분 후 다시 시도하세요.');
    const { user: u, fail } = await loginUser(username, password);
    if (fail) {
      if (fail === 'invalid' || fail === 'ambiguous') auth.loginFailed(key);
      httpFail(LDAP_STATUS[fail] || 401, ldap.REASON_TEXT[fail] || ldap.REASON_TEXT.invalid);
    }
    auth.loginOk(key);
    const token = auth.createSession(u.id);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, config.sessionDays * 86400) });
  }

  // Windows 자동 로그인: 브라우저가 Kerberos 티켓을 Authorization: Negotiate 헤더로 보냄
  if (p === '/api/sso' && method === 'POST') {
    if (!config.sso.enabled) httpFail(404, 'Windows 자동 로그인이 설정되지 않았습니다.');
    const m = /^Negotiate\s+([A-Za-z0-9+/=]+)\s*$/i.exec(req.headers.authorization || '');
    if (!m) return json(res, 401, { error: 'Windows 자동 로그인을 사용할 수 없는 환경입니다.', code: 'challenge' }, { 'WWW-Authenticate': 'Negotiate' });
    let r;
    try {
      r = kerberos.accept(Buffer.from(m[1], 'base64'));
    } catch (e) {
      // 다시 Negotiate를 요구하지 않음 → 브라우저가 NTLM/비밀번호 창으로 넘어가지 않고 끝남
      kerberos.record(false, `${clientIp(req)} — ${e.message}`);
      console.warn(`[sso] 인증 실패 (${clientIp(req)}): ${e.message}`);
      httpFail(e.code === 'config' ? 503 : 401, e.code === 'config' ? 'Windows 자동 로그인 서버 설정 오류입니다. 관리자에게 문의하세요.'
        : e.code === 'time' ? 'PC와 서버의 시간이 맞지 않아 Windows 자동 로그인에 실패했습니다. 아이디/비밀번호로 로그인하세요.'
          : 'Windows 자동 로그인에 실패했습니다. 아이디/비밀번호로 로그인하세요.');
    }
    let u;
    try {
      u = await ssoUser(r.username);
    } catch (e) {
      kerberos.record(false, `${r.principal} — ${e.message}`);
      throw e;
    }
    kerberos.record(true, `${r.principal} → @${u.username}`);
    const token = auth.createSession(u.id);
    const headers = { 'Set-Cookie': sessionCookie(req, token, config.sessionDays * 86400) };
    if (r.response) headers['WWW-Authenticate'] = `Negotiate ${r.response.toString('base64')}`;
    return json(res, 200, { ok: true }, headers);
  }

  if (p === '/api/login-info' && method === 'GET') {
    return json(res, 200, {
      sso: !!config.sso.enabled,
      ssoAuto: !!config.sso.enabled && config.sso.autoLogin !== false,
      workspaceName: config.workspaceName,
      ldap: !!config.ldap.enabled,
      hint: config.ldap.enabled ? (config.ldap.loginHint || 'Windows 로그인 계정(AD)과 같은 아이디/비밀번호로 로그인하세요.') : '',
    });
  }

  if (p === '/api/logout' && method === 'POST') {
    const { token } = currentUser(req);
    auth.destroySession(token);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  const { user, token } = currentUser(req);
  if (!user) httpFail(401, '로그인이 필요합니다.');

  if (p.startsWith('/files/')) {
    const id = Number(p.split('/')[2]);
    if (!id) httpFail(404, '파일을 찾을 수 없습니다.');
    return serveFile(req, res, user, id);
  }

  if (p === '/api/bootstrap' && method === 'GET') return json(res, 200, bootstrap(user));

  if (p === '/api/directory' && method === 'GET') {
    return json(res, 200, { users: db.all('SELECT * FROM users ORDER BY sort, name').map(M.publicUser), departments: M.departments() });
  }

  if (p === '/api/me/password' && method === 'POST') {
    const { current, next } = await readJson(req);
    if (user.auth_source === 'ldap') httpFail(400, '사내 계정(AD) 비밀번호는 Windows에서 변경하세요.');
    if (user.auth_source === 'sso') httpFail(400, 'Windows 자동 로그인 전용 계정입니다. 비밀번호가 필요하면 관리자에게 초기화를 요청하세요.');
    if (!auth.verifyPassword(String(current || ''), user.pw_hash)) httpFail(400, '현재 비밀번호가 올바르지 않습니다.');
    const err = auth.validatePassword(next);
    if (err) httpFail(400, err);
    if (current === next) httpFail(400, '새 비밀번호가 현재 비밀번호와 같습니다.');
    db.run('UPDATE users SET pw_hash = ?, must_change = 0 WHERE id = ?', auth.hashPassword(next), user.id);
    auth.destroyUserSessions(user.id, token);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/upload' && method === 'POST') return handleUpload(req, res, user, url);

  let m;
  if ((m = /^\/api\/conversations\/(\d+)$/.exec(p)) && method === 'GET') {
    const conv = M.getConv(Number(m[1]));
    if (!M.canRead(conv, user.id)) httpFail(404, '대화방을 찾을 수 없습니다.');
    return json(res, 200, { conv: M.convView(conv, user.id) });
  }

  if ((m = /^\/api\/conversations\/(\d+)\/messages$/.exec(p)) && method === 'GET') {
    const conv = M.getConv(Number(m[1]));
    if (!M.canRead(conv, user.id)) httpFail(404, '대화방을 찾을 수 없습니다.');
    return json(res, 200, messagesQuery(conv, url.searchParams));
  }

  if ((m = /^\/api\/conversations\/(\d+)\/files$/.exec(p)) && method === 'GET') {
    const conv = M.getConv(Number(m[1]));
    if (!M.canRead(conv, user.id)) httpFail(404, '대화방을 찾을 수 없습니다.');
    const files = db.all(`SELECT f.* FROM files f JOIN messages msg ON msg.id = f.message_id
                          WHERE msg.conv_id = ? AND msg.deleted = 0 ORDER BY f.id DESC LIMIT 200`, conv.id);
    return json(res, 200, { files: files.map(M.fileView) });
  }

  if ((m = /^\/api\/messages\/(\d+)\/thread$/.exec(p)) && method === 'GET') {
    const parent = db.get('SELECT * FROM messages WHERE id = ?', Number(m[1]));
    if (!parent || !M.canRead(M.getConv(parent.conv_id), user.id)) httpFail(404, '메시지를 찾을 수 없습니다.');
    const replies = db.all('SELECT * FROM messages WHERE parent_id = ? ORDER BY id', parent.id);
    return json(res, 200, { parent: M.serializeMessages([parent])[0], replies: M.serializeMessages(replies) });
  }

  if (p === '/api/channels' && method === 'GET') {
    const rows = db.all(`SELECT c.*, (SELECT COUNT(*) FROM members WHERE conv_id = c.id) AS cnt,
                           EXISTS(SELECT 1 FROM members WHERE conv_id = c.id AND user_id = ?) AS joined
                         FROM conversations c WHERE c.type = 'channel' OR (c.type = 'private' AND EXISTS(SELECT 1 FROM members WHERE conv_id = c.id AND user_id = ?))
                         ORDER BY c.name`, user.id, user.id);
    return json(res, 200, { channels: rows.map((c) => ({ id: c.id, name: c.name, topic: c.topic, type: c.type, memberCount: c.cnt, joined: !!c.joined, isDefault: !!c.is_default })) });
  }

  if (p === '/api/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
    if (!q) return json(res, 200, { messages: [], files: [] });
    const convIds = readableConvIds(user.id);
    if (!convIds.length) return json(res, 200, { messages: [], files: [] });
    let sql = `SELECT * FROM messages WHERE deleted = 0 AND kind = 'text' AND conv_id IN (${db.marks(convIds.length)})`;
    const params = [...convIds];
    const fromUser = url.searchParams.get('from');
    const inConv = url.searchParams.get('cid');
    if (fromUser) { sql += ' AND user_id = ?'; params.push(Number(fromUser)); }
    if (inConv) { sql += ' AND conv_id = ?'; params.push(Number(inConv)); }
    for (const term of q.split(/\s+/).slice(0, 5)) { sql += " AND text LIKE ? ESCAPE '\\'"; params.push(`%${likeEscape(term)}%`); }
    sql += ' ORDER BY id DESC LIMIT 50';
    const messages = M.serializeMessages(db.all(sql, ...params));
    const files = db.all(`SELECT f.* FROM files f JOIN messages msg ON msg.id = f.message_id
                          WHERE msg.deleted = 0 AND msg.conv_id IN (${db.marks(convIds.length)}) AND f.name LIKE ? ESCAPE '\\'
                          ORDER BY f.id DESC LIMIT 30`, ...convIds, `%${likeEscape(q)}%`);
    return json(res, 200, { messages, files: files.map((f) => ({ ...M.fileView(f), cid: db.get('SELECT conv_id FROM messages WHERE id = ?', f.message_id).conv_id })) });
  }

  // ----- 관리자 -----
  if (p.startsWith('/api/admin/')) {
    if (!user.is_admin) httpFail(403, '관리자 권한이 필요합니다.');

    if (p === '/api/admin/import' && method === 'POST') {
      const body = await readJson(req);
      try {
        const summary = org.importOrg(String(body.text || ''), { deactivateMissing: !!body.deactivateMissing });
        return json(res, 200, { summary });
      } catch (e) {
        httpFail(400, `가져오기 실패: ${e.message}`);
      }
    }

    if (p === '/api/admin/ldap' && method === 'GET') {
      const L = config.ldap;
      return json(res, 200, {
        enabled: !!L.enabled, url: [].concat(L.url).join(', '), startTLS: !!L.startTLS, searchBase: L.searchBase,
        bindDN: L.bindDN, requiredGroup: L.requiredGroup, adminGroup: L.adminGroup, syncOrg: !!L.syncOrg,
        localUsers: L.localUsers, sync: { ...org.ldapSyncState }, sso: kerberos.status(),
        ldapUsers: db.get("SELECT COUNT(*) AS c FROM users WHERE auth_source = 'ldap'").c,
      });
    }

    if (p === '/api/admin/ldap/test' && method === 'POST') {
      const body = await readJson(req);
      return json(res, 200, { steps: await ldap.diagnose(String(body.username || '').trim(), body.password ? String(body.password) : '') });
    }

    if (p === '/api/admin/ldap/sync' && method === 'POST') {
      try {
        return json(res, 200, { summary: await org.syncFromLdap() });
      } catch (e) {
        httpFail(400, `동기화 실패: ${e.message}`);
      }
    }

    if (p === '/api/admin/stats' && method === 'GET') {
      return json(res, 200, {
        ...hub.stats(),
        users: db.get('SELECT COUNT(*) AS c FROM users WHERE active = 1').c,
        messages: db.get('SELECT COUNT(*) AS c FROM messages').c,
        files: db.get('SELECT COUNT(*) AS c, COALESCE(SUM(size),0) AS s FROM files'),
        channels: db.get("SELECT COUNT(*) AS c FROM conversations WHERE type != 'dm'").c,
      });
    }

    if ((m = /^\/api\/admin\/users\/(\d+)$/.exec(p)) && method === 'POST') {
      const target = M.getUser(Number(m[1]));
      if (!target) httpFail(404, '사용자를 찾을 수 없습니다.');
      const body = await readJson(req);
      const out = { ok: true };
      if (body.resetPassword && target.auth_source === 'ldap') httpFail(400, 'AD 계정의 비밀번호는 AD에서 초기화해야 합니다.');
      if (body.resetPassword) {
        const pw = auth.randomPassword();
        db.run("UPDATE users SET pw_hash = ?, must_change = 1, auth_source = 'local' WHERE id = ?", auth.hashPassword(pw), target.id);
        auth.destroyUserSessions(target.id);
        hub.disconnectUser(target.id);
        out.password = pw;
      }
      if (body.isAdmin !== undefined) {
        if (target.id === user.id && !body.isAdmin) httpFail(400, '자기 자신의 관리자 권한은 해제할 수 없습니다.');
        db.run('UPDATE users SET is_admin = ? WHERE id = ?', body.isAdmin ? 1 : 0, target.id);
      }
      if (body.active !== undefined) {
        if (target.id === user.id) httpFail(400, '자기 자신은 비활성화할 수 없습니다.');
        db.run('UPDATE users SET active = ? WHERE id = ?', body.active ? 1 : 0, target.id);
        if (!body.active) { auth.destroyUserSessions(target.id); hub.disconnectUser(target.id); }
      }
      hub.onUserChanged(target.id);
      return json(res, 200, out);
    }
  }

  httpFail(404, '요청한 기능을 찾을 수 없습니다.');
}

async function onRequest(req, res) {
  try {
    await route(req, res);
  } catch (e) {
    if (res.headersSent) { res.destroy(); return; }
    if (e instanceof HttpError) return json(res, e.status, { error: e.message });
    if (e instanceof M.UserError) return json(res, 400, { error: e.message });
    console.error('[http]', req.method, req.url, e);
    json(res, 500, { error: '서버 오류가 발생했습니다.' });
  }
}

function onUpgrade(req, socket) {
  socket.on('error', () => {});
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') return socket.destroy();
  // 다른 출처의 웹소켓 연결 차단
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    } catch { socket.destroy(); return; }
  }
  const { user } = currentUser(req);
  if (!user) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  const ws = acceptUpgrade(req, socket);
  if (ws) hub.attach(ws, user);
}

// ---------------- 시작 ----------------
ensureDefaults();
org.setChangeListener(() => hub.onOrgChanged());

let server;
if (config.https.enabled) {
  server = https.createServer({ key: fs.readFileSync(config.https.key), cert: fs.readFileSync(config.https.cert), maxHeaderSize: MAX_HEADER }, onRequest);
  if (config.https.redirectHttpPort) {
    http.createServer((req, res) => {
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      res.writeHead(301, { Location: `https://${host}${config.port === 443 ? '' : ':' + config.port}${req.url}` });
      res.end();
    }).listen(config.https.redirectHttpPort, config.host);
  }
} else {
  server = http.createServer({ maxHeaderSize: MAX_HEADER }, onRequest);
}
server.on('upgrade', onUpgrade);
server.requestTimeout = 0; // 대용량 업로드 허용
server.listen(config.port, config.host, () => {
  const proto = config.https.enabled ? 'https' : 'http';
  console.log(`[${config.workspaceName}] ${proto}://${config.host}:${config.port} 에서 실행 중`);
  if (!config.https.enabled) {
    console.log('※ 음성/화상 통화와 화면 캡처는 HTTPS(또는 localhost)에서만 동작합니다. README의 HTTPS 설정을 참고하세요.');
  }
  org.startSync();
});

module.exports = server;
