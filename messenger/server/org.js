'use strict';
// 조직도(인사 시스템) 연동: JSON/CSV 가져오기 + 파일/URL 주기 동기화
const fs = require('node:fs');
const db = require('./db');
const config = require('./config');
const { hashPassword } = require('./auth');
const { colorFor, joinDefaultChannels } = require('./model');

let onChange = () => {};
function setChangeListener(fn) { onChange = fn; }

// ---------- CSV ----------
function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const ALIASES = {
  username: ['username', 'id', 'login', 'account', '아이디', '계정'],
  name: ['name', '이름', '성명'],
  department: ['department', 'dept', 'dept_path', '부서', '부서경로', '소속'],
  deptId: ['dept_id', 'deptid', '부서코드'],
  title: ['title', 'position', 'rank', '직급', '직책', '직위'],
  email: ['email', 'mail', '이메일'],
  phone: ['phone', 'mobile', '휴대폰', '전화', '연락처'],
  ext: ['ext', 'extension', 'tel', '내선', '내선번호'],
  empNo: ['emp_no', 'empno', 'employee_no', '사번'],
  sort: ['sort', 'order', '정렬', '순서'],
  password: ['password', '비밀번호', '초기비밀번호'],
  isAdmin: ['is_admin', 'admin', '관리자'],
  active: ['active', '재직', '사용'],
};

function csvToUsers(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const idx = {};
  for (const [k, names] of Object.entries(ALIASES)) {
    const i = head.findIndex((h) => names.includes(h));
    if (i >= 0) idx[k] = i;
  }
  if (idx.username === undefined || idx.name === undefined) {
    throw new Error('CSV 헤더에 username(아이디)과 name(이름) 열이 필요합니다.');
  }
  return rows.slice(1).map((r) => {
    const u = {};
    for (const [k, i] of Object.entries(idx)) u[k] = (r[i] || '').trim();
    return u;
  });
}

function parseInput(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    if (Array.isArray(j)) return { departments: [], users: j };
    return { departments: j.departments || [], users: j.users || [] };
  }
  return { departments: [], users: csvToUsers(text) };
}

const truthy = (v) => v === true || v === 1 || /^(1|y|yes|true|o|예|관리자)$/i.test(String(v ?? '').trim());

// "본부/팀/파트" 경로 → 부서 자동 생성 후 마지막 부서 ID 반환
function ensureDeptPath(p, onCreate = () => {}) {
  const parts = String(p || '').split(/[/>]/).map((s) => s.trim()).filter(Boolean);
  let parent = null, acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    const id = `path:${acc}`;
    if (!db.get('SELECT id FROM departments WHERE id = ?', id)) {
      const sort = db.get('SELECT COUNT(*) AS c FROM departments WHERE parent_id IS ?', parent).c;
      db.run('INSERT INTO departments (id, name, parent_id, sort) VALUES (?,?,?,?)', id, part, parent, sort);
      onCreate();
    }
    parent = id;
  }
  return parent;
}

// ---------- 가져오기 ----------
// opts.authSource: 'ldap'이면 비밀번호 없이 AD 인증 사용자로 등록
function importOrg(text, opts = {}) {
  const data = typeof text === 'string' ? parseInput(text) : { departments: text.departments || [], users: text.users || [] };
  const deactivateMissing = opts.deactivateMissing ?? config.org.deactivateMissing;
  const summary = { departments: 0, created: 0, updated: 0, deactivated: 0, skipped: 0, errors: [] };
  const pwCache = new Map();
  const hashFor = (pw) => {
    if (!pwCache.has(pw)) pwCache.set(pw, hashPassword(pw));
    return pwCache.get(pw);
  };
  const now = Date.now();

  db.tx(() => {
    for (const [i, d] of data.departments.entries()) {
      if (!d.id || !d.name) { summary.errors.push(`부서 ${i + 1}: id/name 누락`); continue; }
      db.run(`INSERT INTO departments (id, name, parent_id, sort) VALUES (?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id, sort = excluded.sort`,
        String(d.id), String(d.name), d.parentId ?? d.parent ?? null, Number(d.sort ?? i) || 0);
      summary.departments++;
    }

    const ensurePath = (p) => ensureDeptPath(p, () => summary.departments++);
    const ldapSource = opts.authSource === 'ldap';

    const seen = new Set();
    for (const [i, u] of data.users.entries()) {
      const username = String(u.username || '').trim();
      const name = String(u.name || '').trim();
      if (!username || !name) { summary.skipped++; summary.errors.push(`사용자 ${i + 1}: username/name 누락`); continue; }
      if (!/^[A-Za-z0-9._-]{2,64}$/.test(username)) { summary.skipped++; summary.errors.push(`사용자 ${username}: 아이디는 영문/숫자/._- 만 가능`); continue; }
      seen.add(username.toLowerCase());
      let deptId = u.deptId ?? u.dept_id ?? null;
      if (!deptId && (u.department || u.dept)) deptId = ensurePath(u.department || u.dept);
      const fields = {
        name, dept_id: deptId ? String(deptId) : null, title: String(u.title ?? ''), email: String(u.email ?? ''),
        phone: String(u.phone ?? ''), ext: String(u.ext ?? ''), emp_no: String(u.empNo ?? u.emp_no ?? ''),
        sort: Number(u.sort ?? i) || 0,
      };
      const active = u.active === undefined || u.active === '' ? 1 : (truthy(u.active) ? 1 : 0);
      const existing = db.get('SELECT id, active FROM users WHERE lower(username) = lower(?)', username);
      if (existing) {
        db.run(`UPDATE users SET name=?, dept_id=?, title=?, email=?, phone=?, ext=?, emp_no=?, sort=?, active=? WHERE id=?`,
          fields.name, fields.dept_id, fields.title, fields.email, fields.phone, fields.ext, fields.emp_no, fields.sort, active, existing.id);
        if (u.isAdmin !== undefined && u.isAdmin !== '') db.run('UPDATE users SET is_admin = ? WHERE id = ?', truthy(u.isAdmin) ? 1 : 0, existing.id);
        if (ldapSource && !isLocalOnly(username)) db.run("UPDATE users SET auth_source = 'ldap', must_change = 0 WHERE id = ?", existing.id);
        if (!active && existing.active) {
          db.run('DELETE FROM sessions WHERE user_id = ?', existing.id);
          summary.deactivated++;
        }
        summary.updated++;
      } else {
        const pw = u.password ? String(u.password) : config.org.defaultPassword;
        const r = db.run(`INSERT INTO users (username, name, dept_id, title, email, phone, ext, emp_no, sort, active, pw_hash, must_change, is_admin, color, created_at, auth_source)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          username, fields.name, fields.dept_id, fields.title, fields.email, fields.phone, fields.ext, fields.emp_no,
          fields.sort, active, ldapSource ? null : hashFor(pw), ldapSource ? 0 : 1, truthy(u.isAdmin) ? 1 : 0, colorFor(username), now,
          ldapSource ? 'ldap' : 'local');
        joinDefaultChannels(Number(r.lastInsertRowid));
        summary.created++;
      }
    }

    if (deactivateMissing && seen.size) {
      const all = db.all("SELECT id, username FROM users WHERE active = 1 AND is_admin = 0");
      for (const u of all) {
        if (!seen.has(u.username.toLowerCase()) && !isLocalOnly(u.username)) {
          db.run('UPDATE users SET active = 0 WHERE id = ?', u.id);
          db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
          summary.deactivated++;
        }
      }
    }
  });

  onChange(summary);
  return summary;
}

function isLocalOnly(username) {
  return (config.ldap.localUsers || []).some((x) => x.toLowerCase() === String(username).toLowerCase());
}

// ---------- AD/LDAP 조직도 동기화 ----------
const ldapSyncState = { at: null, summary: null, error: null, running: false };
async function syncFromLdap() {
  const ldap = require('./ldap');
  if (ldapSyncState.running) throw new Error('이미 동기화가 진행 중입니다.');
  ldapSyncState.running = true;
  try {
    const users = await ldap.fetchDirectory();
    if (!users.length) throw new Error('AD에서 가져온 사용자가 없습니다. syncBase/syncFilter 설정을 확인하세요.');
    const summary = importOrg({ users }, { authSource: 'ldap', deactivateMissing: config.ldap.deactivateMissing });
    Object.assign(ldapSyncState, { at: Date.now(), summary, error: null });
    console.log(`[ldap] 조직도 동기화 완료: ${users.length}명 조회, 신규 ${summary.created}, 갱신 ${summary.updated}, 비활성 ${summary.deactivated}`);
    return summary;
  } catch (e) {
    Object.assign(ldapSyncState, { at: Date.now(), error: e.message });
    console.error('[ldap] 조직도 동기화 실패:', e.message);
    throw e;
  } finally {
    ldapSyncState.running = false;
  }
}

// ---------- 주기 동기화 ----------
function startSync() {
  if (config.ldap.enabled && config.ldap.syncOrg) {
    syncFromLdap().catch(() => {});
    setInterval(() => syncFromLdap().catch(() => {}), Math.max(5, config.ldap.syncIntervalMinutes) * 60e3).unref();
    console.log(`[ldap] AD 조직도 동기화 사용 (${config.ldap.syncIntervalMinutes}분 주기)`);
  }
  const { syncFile, syncUrl, syncIntervalMinutes } = config.org;
  const run = async (src) => {
    try {
      const text = src === 'file' ? fs.readFileSync(syncFile, 'utf8') : await (await fetch(syncUrl)).text();
      const s = importOrg(text);
      console.log(`[org] ${src} 동기화 완료: 신규 ${s.created}, 갱신 ${s.updated}, 비활성 ${s.deactivated}, 부서 ${s.departments}`);
    } catch (e) {
      console.error(`[org] ${src} 동기화 실패:`, e.message);
    }
  };
  if (syncFile) {
    if (fs.existsSync(syncFile)) run('file');
    fs.watchFile(syncFile, { interval: 5000 }, (cur, prev) => {
      if (cur.mtimeMs !== prev.mtimeMs && cur.size > 0) run('file');
    });
    console.log(`[org] 조직도 파일 감시 중: ${syncFile}`);
  }
  if (syncUrl) {
    run('url');
    setInterval(() => run('url'), Math.max(1, syncIntervalMinutes) * 60e3).unref();
    console.log(`[org] 조직도 URL 동기화: ${syncUrl} (${syncIntervalMinutes}분 주기)`);
  }
}

module.exports = { importOrg, parseInput, parseCSV, startSync, setChangeListener, ensureDeptPath, syncFromLdap, ldapSyncState, isLocalOnly };
