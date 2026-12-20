'use strict';
// AD/LDAP 연동 — 외부 패키지 없이 LDAPv3 프로토콜(BER)을 직접 구현
// 지원: ldap:// / ldaps:// / StartTLS, Simple Bind, 검색(필터 전체 문법, 페이지 검색), 그룹 확인(AD 중첩 그룹 포함)
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const config = require('./config');

// ====================================================================
// BER 인코딩/디코딩
// ====================================================================
function berLen(n) {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag, content) {
  const c = Buffer.isBuffer(content) ? content : Buffer.concat(content.filter(Boolean));
  return Buffer.concat([Buffer.from([tag]), berLen(c.length), c]);
}
const seq = (...items) => tlv(0x30, items);
function int(n, tag = 0x02) {
  const bytes = [];
  do { bytes.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(tag, Buffer.from(bytes));
}
const octets = (v, tag = 0x04) => tlv(tag, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8'));
const bool = (b, tag = 0x01) => tlv(tag, Buffer.from([b ? 0xff : 0x00]));
const enumerated = (n) => int(n, 0x0a);

function readTLV(buf, off) {
  if (off + 2 > buf.length) return null;
  const tag = buf[off];
  let len = buf[off + 1];
  let p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error('지원하지 않는 BER 길이 형식');
    if (p + n > buf.length) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p + i];
    p += n;
  }
  if (p + len > buf.length) return null;
  return { tag, value: buf.subarray(p, p + len), next: p + len };
}
function children(value) {
  const out = [];
  let off = 0;
  while (off < value.length) {
    const t = readTLV(value, off);
    if (!t) throw new Error('손상된 LDAP 응답');
    out.push(t);
    off = t.next;
  }
  return out;
}
const toInt = (b) => { let n = 0; for (const x of b) n = n * 256 + x; return n; };

// ====================================================================
// 필터: RFC 4515 문자열 → BER
// ====================================================================
// 사용자 입력을 필터 값에 넣을 때 반드시 사용 (LDAP 인젝션 방지)
function escapeFilter(v) {
  return String(v).replace(/[*()\\\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
// DN 값 이스케이프 (RFC 4514)
function escapeDN(v) {
  return String(v).replace(/[,+"\\<>;=]/g, (c) => `\\${c}`).replace(/^[ #]/, (c) => `\\${c}`).replace(/ $/, '\\ ');
}

function unescapeValue(s) {
  const parts = [];
  let last = 0;
  const re = /\\([0-9a-fA-F]{2})/g;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push(Buffer.from(s.slice(last, m.index), 'utf8'));
    parts.push(Buffer.from([parseInt(m[1], 16)]));
    last = re.lastIndex;
  }
  if (last < s.length) parts.push(Buffer.from(s.slice(last), 'utf8'));
  return Buffer.concat(parts);
}

function parseFilter(input) {
  let s = String(input).trim();
  if (!s.startsWith('(')) s = `(${s})`;
  let i = 0;
  const bad = () => new Error(`잘못된 LDAP 필터: ${input}`);
  const parse = () => {
    if (s[i] !== '(') throw bad();
    i++;
    let out;
    const c = s[i];
    if (c === '&' || c === '|') {
      i++;
      const items = [];
      while (s[i] === '(') items.push(parse());
      out = tlv(c === '&' ? 0xa0 : 0xa1, items.length ? items : [Buffer.alloc(0)]);
    } else if (c === '!') {
      i++;
      out = tlv(0xa2, [parse()]);
    } else {
      const end = s.indexOf(')', i);
      if (end < 0) throw bad();
      out = filterItem(s.slice(i, end), bad);
      i = end;
    }
    if (s[i] !== ')') throw bad();
    i++;
    return out;
  };
  const r = parse();
  if (i !== s.length) throw bad();
  return r;
}

function filterItem(x, bad) {
  // 확장 일치: attr[:dn][:rule]:=value  (예: memberOf:1.2.840.113556.1.4.1941:=CN=...)
  let m = /^([\w.;-]*)(:dn)?(?::([\w.-]+))?:=(.*)$/s.exec(x);
  if (m && (m[1] || m[3])) {
    return tlv(0xa9, [
      m[3] ? octets(m[3], 0x81) : null,
      m[1] ? octets(m[1], 0x82) : null,
      octets(unescapeValue(m[4]), 0x83),
      m[2] ? bool(true, 0x84) : null,
    ]);
  }
  m = /^([\w.;-]+)(~=|>=|<=|=)(.*)$/s.exec(x);
  if (!m) throw bad();
  const [, attr, op, value] = m;
  if (op === '=' && value === '*') return tlv(0x87, Buffer.from(attr, 'utf8'));
  if (op === '=' && value.includes('*')) {
    const parts = value.split('*');
    const subs = [];
    if (parts[0]) subs.push(octets(unescapeValue(parts[0]), 0x80));
    for (const p of parts.slice(1, -1)) if (p) subs.push(octets(unescapeValue(p), 0x81));
    if (parts[parts.length - 1]) subs.push(octets(unescapeValue(parts[parts.length - 1]), 0x82));
    return tlv(0xa4, [octets(attr), seq(...subs)]);
  }
  const tag = { '=': 0xa3, '>=': 0xa5, '<=': 0xa6, '~=': 0xa8 }[op];
  return tlv(tag, [octets(attr), octets(unescapeValue(value))]);
}

// ====================================================================
// 클라이언트
// ====================================================================
const RESULT = {
  0: 'success', 4: 'sizeLimitExceeded', 7: 'authMethodNotSupported', 8: 'strongerAuthRequired', 10: 'referral',
  13: 'confidentialityRequired', 32: 'noSuchObject', 34: 'invalidDNSyntax', 48: 'inappropriateAuthentication',
  49: 'invalidCredentials', 50: 'insufficientAccessRights', 51: 'busy', 52: 'unavailable', 53: 'unwillingToPerform',
};

class LdapError extends Error {
  constructor(result) {
    super(`LDAP ${result.code} ${RESULT[result.code] || ''} ${result.message || ''}`.trim());
    this.code = result.code;
    this.diagnostic = result.message;
  }
}

const PAGED_OID = '1.2.840.113556.1.4.319';

function parseResult(op) {
  const c = children(op.value);
  return { code: toInt(c[0].value), matchedDN: c[1]?.value.toString('utf8') || '', message: c[2]?.value.toString('utf8') || '' };
}

class Entry {
  constructor(dn, attrs) { this.dn = dn; this.attrs = attrs; }
  all(name) { return name ? this.attrs.get(String(name).toLowerCase()) || [] : []; }
  get(name) { const v = this.all(name)[0]; return v === undefined ? '' : v.toString('utf8'); }
  strings(name) { return this.all(name).map((b) => b.toString('utf8')); }
}

class LdapClient {
  constructor(socket, timeoutMs) {
    this.timeoutMs = timeoutMs;
    this.msgId = 0;
    this.pending = new Map();
    this.attach(socket);
  }

  attach(socket) {
    this.sock = socket;
    this.buf = Buffer.alloc(0);
    socket.on('data', (d) => this.onData(d));
    socket.on('error', (e) => this.failAll(e));
    socket.on('close', () => this.failAll(new Error('LDAP 연결이 끊어졌습니다.')));
  }

  static connect(url, { timeoutMs = 8000, tlsOptions = {} } = {}) {
    const u = new URL(url);
    const secure = u.protocol === 'ldaps:';
    if (!secure && u.protocol !== 'ldap:') throw new Error(`지원하지 않는 주소 형식: ${url}`);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const port = Number(u.port) || (secure ? 636 : 389);
    return new Promise((resolve, reject) => {
      const opts = { host, port, ...tlsOptions };
      if (secure && !net.isIP(host)) opts.servername = host;
      const sock = secure ? tls.connect(opts) : net.connect({ host, port });
      const timer = setTimeout(() => { sock.destroy(); reject(new Error(`${host}:${port} 연결 시간 초과`)); }, timeoutMs);
      sock.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(new LdapClient(sock, timeoutMs)); });
      sock.once('error', (e) => { clearTimeout(timer); reject(e); });
    });
  }

  failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      let t;
      try { t = readTLV(this.buf, 0); } catch (e) { this.failAll(e); this.sock.destroy(); return; }
      if (!t) return;
      this.buf = this.buf.subarray(t.next);
      try {
        const c = children(t.value);
        const id = toInt(c[0].value);
        const p = this.pending.get(id);
        if (p) p.onOp(c[1], c[2] && c[2].tag === 0xa0 ? c[2] : null);
      } catch (e) { this.failAll(e); }
    }
  }

  request(op, controls, onOp) {
    const id = ++this.msgId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('LDAP 응답 시간 초과')); }, this.timeoutMs);
      const done = (fn) => (v) => { clearTimeout(timer); this.pending.delete(id); fn(v); };
      this.pending.set(id, {
        timer, reject: done(reject),
        onOp: (o, ctrls) => {
          try { onOp(o, ctrls, done(resolve), done(reject)); } catch (e) { done(reject)(e); }
        },
      });
      this.sock.write(seq(int(id), op, controls));
    });
  }

  // 결과 코드를 그대로 돌려줌 (인증 실패 판별용)
  bindRaw(dn, password) {
    const op = tlv(0x60, [int(3), octets(dn), octets(Buffer.from(String(password), 'utf8'), 0x80)]);
    return this.request(op, null, (o, c, resolve) => { if (o.tag === 0x61) resolve(parseResult(o)); });
  }

  async bind(dn, password) {
    const r = await this.bindRaw(dn, password);
    if (r.code !== 0) throw new LdapError(r);
    return r;
  }

  async startTLS(tlsOptions = {}, host) {
    const op = tlv(0x77, [octets('1.3.6.1.4.1.1466.20037', 0x80)]);
    const r = await this.request(op, null, (o, c, resolve) => { if (o.tag === 0x78) resolve(parseResult(o)); });
    if (r.code !== 0) throw new LdapError(r);
    const plain = this.sock;
    plain.removeAllListeners('data');
    plain.removeAllListeners('close');
    plain.removeAllListeners('error');
    await new Promise((resolve, reject) => {
      const opts = { socket: plain, ...tlsOptions };
      if (host && !net.isIP(host)) opts.servername = host;
      const s = tls.connect(opts, () => resolve());
      s.once('error', reject);
      this.attach(s);
    });
  }

  // scope: 0=base, 1=one, 2=sub. pageSize를 주면 페이지 단위로 전부 가져옴(AD 1000건 제한 대응)
  async search({ base, scope = 2, filter = '(objectClass=*)', attributes = [], sizeLimit = 0, pageSize = 0 }) {
    const filterBer = parseFilter(filter);
    const all = [];
    let cookie = Buffer.alloc(0);
    do {
      const op = tlv(0x63, [
        octets(base), enumerated(scope), enumerated(0), int(sizeLimit), int(0), bool(false), filterBer,
        seq(...attributes.map((a) => octets(a))),
      ]);
      const controls = pageSize ? tlv(0xa0, [seq(octets(PAGED_OID), bool(false), octets(seq(int(pageSize), octets(cookie))))]) : null;
      const page = await this.request(op, controls, (o, ctrls, resolve, reject) => {
        if (o.tag === 0x64) {
          const [dn, attrsSeq] = children(o.value);
          const attrs = new Map();
          for (const a of children(attrsSeq.value)) {
            const [type, vals] = children(a.value);
            attrs.set(type.value.toString('utf8').toLowerCase(), children(vals.value).map((v) => Buffer.from(v.value)));
          }
          all.push(new Entry(dn.value.toString('utf8'), attrs));
        } else if (o.tag === 0x65) {
          const r = parseResult(o);
          if (r.code !== 0 && r.code !== 4) return reject(new LdapError(r));
          let next = Buffer.alloc(0);
          if (ctrls) {
            for (const ctl of children(ctrls.value)) {
              const parts = children(ctl.value);
              if (parts[0].value.toString() !== PAGED_OID) continue;
              const val = parts.find((x, i) => i > 0 && x.tag === 0x04);
              if (val) next = Buffer.from(children(children(val.value)[0].value)[1].value);
            }
          }
          resolve({ next });
        }
        // 0x73 (참조/referral)는 무시
      });
      cookie = page.next;
    } while (pageSize && cookie.length);
    return all;
  }

  close() {
    try {
      if (!this.sock.destroyed) {
        this.sock.write(seq(int(++this.msgId), tlv(0x42, Buffer.alloc(0))));
        this.sock.end();
      }
    } catch { /* ignore */ }
    setTimeout(() => this.sock.destroy(), 500).unref();
  }
}

// ====================================================================
// 메신저 연동 로직
// ====================================================================
const cfg = () => config.ldap;

function tlsOptions() {
  const t = cfg().tls || {};
  const o = { rejectUnauthorized: t.rejectUnauthorized !== false };
  const files = [].concat(t.caFile || []).filter(Boolean);
  if (files.length) o.ca = files.map((f) => fs.readFileSync(f));
  return o;
}

async function withClient(fn) {
  const urls = [].concat(cfg().url || []).filter(Boolean);
  if (!urls.length) throw new Error('LDAP 서버 주소(ldap.url)가 설정되지 않았습니다.');
  let client, lastErr;
  for (const url of urls) {
    try {
      client = await LdapClient.connect(url, { timeoutMs: cfg().timeoutMs, tlsOptions: tlsOptions() });
      if (cfg().startTLS) await client.startTLS(tlsOptions(), new URL(url).hostname);
      break;
    } catch (e) {
      lastErr = e;
      client?.close();
      client = null;
    }
  }
  if (!client) {
    const e = new Error(`인증 서버에 연결할 수 없습니다: ${lastErr?.message}`);
    e.unreachable = true;
    throw e;
  }
  try { return await fn(client); } finally { client.close(); }
}

function normalizeUsername(u) {
  u = String(u || '').trim();
  if (u.includes('\\')) u = u.slice(u.lastIndexOf('\\') + 1); // CORP\kim.cs
  if (u.includes('@')) u = u.slice(0, u.indexOf('@'));        // kim.cs@corp.local
  return u;
}

function attrNames() {
  const a = cfg().attributes || {};
  return [...new Set([...Object.values(a), 'memberOf', 'userAccountControl'].filter(Boolean))];
}

function deptFromEntry(entry) {
  if (cfg().deptSource === 'ou') {
    const ignore = new Set((cfg().ignoreOUs || []).map((x) => x.toLowerCase()));
    const ous = [];
    for (const rdn of entry.dn.split(/(?<!\\),/)) {
      const m = /^\s*ou=(.*)$/i.exec(rdn);
      if (m) {
        const name = m[1].replace(/\\(.)/g, '$1').trim();
        if (!ignore.has(name.toLowerCase())) ous.push(name);
      }
    }
    return ous.reverse().join('/');
  }
  return entry.get(cfg().attributes?.department);
}

function profileFrom(entry, fallbackName) {
  const A = cfg().attributes || {};
  const username = entry.get(A.username) || fallbackName;
  const uac = Number(entry.get('userAccountControl')) || 0;
  return {
    dn: entry.dn,
    username,
    name: entry.get(A.name) || entry.get('cn') || username,
    title: entry.get(A.title), email: entry.get(A.email), phone: entry.get(A.phone), ext: entry.get(A.ext),
    empNo: entry.get(A.empNo), department: deptFromEntry(entry),
    active: !(uac & 2), // AD: ACCOUNTDISABLE 비트
    memberOf: entry.strings('memberOf'),
  };
}

const sameDN = (a, b) => a.replace(/\s*,\s*/g, ',').toLowerCase() === b.replace(/\s*,\s*/g, ',').toLowerCase();

async function isMember(client, groupDN, profile) {
  if (profile.memberOf.some((g) => sameDN(g, groupDN))) return true;
  const attr = cfg().groupMemberAttribute || 'member';
  const filter = cfg().nestedGroups
    ? `(${attr}:1.2.840.113556.1.4.1941:=${escapeFilter(profile.dn)})`
    : `(${attr}=${escapeFilter(profile.dn)})`;
  try {
    const r = await client.search({ base: groupDN, scope: 0, filter, attributes: ['1.1'] });
    return r.length > 0;
  } catch (e) {
    if (e.code === 32) throw new Error(`그룹을 찾을 수 없습니다: ${groupDN}`);
    throw e;
  }
}

// AD 오류 메시지의 "data 52e" 코드 해석
function classify(result) {
  const m = /data ([0-9a-f]{3,4})/i.exec(result.message || '');
  const sub = m ? m[1].toLowerCase() : '';
  if (sub === '533') return 'disabled';
  if (sub === '532' || sub === '701') return 'expired';
  if (sub === '773') return 'mustReset';
  if (sub === '775') return 'locked';
  return 'invalid';
}

function userFilter(username) {
  return cfg().searchFilter.replace(/\{\{username\}\}/g, escapeFilter(username));
}

async function serviceBind(client) {
  try {
    await client.bind(cfg().bindDN, process.env.LDAP_BIND_PASSWORD || cfg().bindPassword || '');
  } catch (e) {
    const err = new Error(`서비스 계정 바인드 실패: ${e.message}`);
    err.serviceBind = true;
    throw err;
  }
}

// 반환: { ok: true, profile, admin } | { ok: false, reason }
async function authenticate(username, password) {
  const name = normalizeUsername(username);
  // 빈 비밀번호는 AD에서 '익명 바인드 성공'으로 처리되므로 반드시 차단
  if (!name || typeof password !== 'string' || password.length === 0) return { ok: false, reason: 'invalid' };
  return withClient(async (c) => {
    let profile;
    if (cfg().bindDN) {
      await serviceBind(c);
      const found = await c.search({ base: cfg().searchBase, filter: userFilter(name), attributes: attrNames(), sizeLimit: 2 });
      if (found.length !== 1) return { ok: false, reason: found.length ? 'ambiguous' : 'invalid' };
      profile = profileFrom(found[0], name);
      const r = await c.bindRaw(profile.dn, password);
      if (r.code !== 0) return { ok: false, reason: r.code === 49 ? classify(r) : 'invalid', detail: r.message };
      await serviceBind(c); // 그룹 확인은 서비스 계정 권한으로
    } else {
      const tpl = cfg().userDNTemplate;
      if (!tpl) throw new Error('ldap.bindDN 또는 ldap.userDNTemplate 중 하나를 설정해야 합니다.');
      const dn = tpl.includes('=') ? tpl.replace(/\{\{username\}\}/g, escapeDN(name)) : tpl.replace(/\{\{username\}\}/g, name);
      const r = await c.bindRaw(dn, password);
      if (r.code !== 0) return { ok: false, reason: r.code === 49 ? classify(r) : 'invalid', detail: r.message };
      const found = cfg().searchBase
        ? await c.search({ base: cfg().searchBase, filter: userFilter(name), attributes: attrNames(), sizeLimit: 2 }).catch(() => [])
        : [];
      profile = found.length === 1 ? profileFrom(found[0], name) : { dn, username: name, name, memberOf: [], active: true };
    }
    return checkAccess(c, profile);
  });
}

async function checkAccess(c, profile) {
  if (!profile.active) return { ok: false, reason: 'disabled' };
  if (cfg().requiredGroup && !(await isMember(c, cfg().requiredGroup, profile))) return { ok: false, reason: 'group' };
  const admin = cfg().adminGroup ? await isMember(c, cfg().adminGroup, profile) : null;
  return { ok: true, profile, admin };
}

// Windows 자동 로그인(Kerberos)으로 이미 인증된 사용자의 정보·권한 조회 (비밀번호 없이 서비스 계정으로)
async function lookup(username) {
  const name = normalizeUsername(username);
  if (!cfg().bindDN) throw new Error('Windows 자동 로그인과 AD 연동을 함께 쓰려면 서비스 계정(ldap.bindDN)이 필요합니다.');
  return withClient(async (c) => {
    await serviceBind(c);
    const found = await c.search({ base: cfg().searchBase, filter: userFilter(name), attributes: attrNames(), sizeLimit: 2 });
    if (found.length !== 1) return { ok: false, reason: found.length ? 'ambiguous' : 'notfound' };
    return checkAccess(c, profileFrom(found[0], name));
  });
}

// 조직도 동기화용 전체 사용자 조회
async function fetchDirectory() {
  if (!cfg().bindDN) throw new Error('조직도 동기화에는 서비스 계정(ldap.bindDN)이 필요합니다.');
  return withClient(async (c) => {
    await serviceBind(c);
    const base = cfg().syncBase || cfg().searchBase;
    const entries = await c.search({ base, filter: cfg().syncFilter, attributes: attrNames(), pageSize: 500 });
    let members = null;
    if (cfg().requiredGroup) {
      const attr = cfg().groupMemberAttribute || 'member';
      const filter = cfg().nestedGroups
        ? `(&${cfg().syncFilter.startsWith('(') ? cfg().syncFilter : `(${cfg().syncFilter})`}(memberOf:1.2.840.113556.1.4.1941:=${escapeFilter(cfg().requiredGroup)}))`
        : null;
      if (filter) {
        members = new Set((await c.search({ base, filter, attributes: ['1.1'], pageSize: 500 })).map((e) => e.dn.toLowerCase()));
      } else {
        const g = await c.search({ base: cfg().requiredGroup, scope: 0, filter: '(objectClass=*)', attributes: [attr] });
        members = new Set((g[0]?.strings(attr) || []).map((d) => d.toLowerCase()));
      }
    }
    return entries
      .map((e) => profileFrom(e, ''))
      .filter((p) => p.username && (!members || members.has(p.dn.toLowerCase())))
      .map((p) => ({
        username: p.username, name: p.name, department: p.department, title: p.title, email: p.email,
        phone: p.phone, ext: p.ext, empNo: p.empNo, active: p.active ? 1 : 0,
      }));
  });
}

// 관리자 화면의 연결 진단
async function diagnose(username, password) {
  const steps = [];
  const add = (ok, text) => steps.push({ ok, text });
  try {
    await withClient(async (c) => {
      add(true, `서버 연결 성공 (${[].concat(cfg().url).join(', ')}${cfg().startTLS ? ', StartTLS' : ''})`);
      if (cfg().bindDN) {
        await serviceBind(c);
        add(true, `서비스 계정 바인드 성공: ${cfg().bindDN}`);
      }
      if (!username) return;
      const name = normalizeUsername(username);
      if (cfg().bindDN) {
        const found = await c.search({ base: cfg().searchBase, filter: userFilter(name), attributes: attrNames(), sizeLimit: 5 });
        if (found.length !== 1) { add(false, `사용자 검색 결과 ${found.length}건 (1건이어야 함) — 필터: ${userFilter(name)}`); return; }
        const p = profileFrom(found[0], name);
        add(true, `사용자 찾음: ${p.dn}`);
        add(true, `가져온 정보: 아이디=${p.username}, 이름=${p.name}, 부서=${p.department || '-'}, 직급=${p.title || '-'}, 이메일=${p.email || '-'}, 내선=${p.ext || '-'}${p.active ? '' : ' (비활성 계정)'}`);
        if (cfg().requiredGroup) add(await isMember(c, cfg().requiredGroup, p), `사용 허용 그룹 포함 여부: ${cfg().requiredGroup}`);
        if (cfg().adminGroup) add(true, `관리자 그룹 포함: ${(await isMember(c, cfg().adminGroup, p)) ? '예' : '아니오'}`);
      }
    });
    if (username && password) {
      const r = await authenticate(username, password);
      add(r.ok, r.ok ? '비밀번호 인증 성공 — 이 계정으로 로그인할 수 있습니다.' : `인증 실패: ${REASON_TEXT[r.reason] || r.reason}`);
    }
  } catch (e) {
    add(false, e.message);
  }
  return steps;
}

const REASON_TEXT = {
  invalid: '아이디 또는 비밀번호가 올바르지 않습니다.',
  ambiguous: '같은 아이디의 계정이 여러 개 검색되었습니다. 관리자에게 문의하세요.',
  disabled: '비활성화된 사내 계정입니다. 관리자에게 문의하세요.',
  expired: '비밀번호가 만료되었습니다. Windows에서 비밀번호를 변경한 뒤 다시 로그인하세요.',
  mustReset: '비밀번호를 변경해야 합니다. Windows에서 비밀번호를 변경한 뒤 다시 로그인하세요.',
  locked: '로그인 실패가 많아 사내 계정이 잠겼습니다. 잠시 후 다시 시도하거나 관리자에게 문의하세요.',
  group: '메신저 사용 권한이 없는 계정입니다. 관리자에게 문의하세요.',
  notfound: 'AD에서 사용자 정보를 찾을 수 없습니다. 관리자에게 문의하세요.',
};

module.exports = {
  LdapClient, LdapError, parseFilter, escapeFilter, escapeDN, normalizeUsername,
  authenticate, lookup, fetchDirectory, diagnose, REASON_TEXT,
};
