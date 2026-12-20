'use strict';
// Windows 통합 인증(SPNEGO/Kerberos) 수락자 — 외부 라이브러리 없이 직접 구현
// 브라우저가 보내는 "Authorization: Negotiate <토큰>"의 Kerberos AP-REQ를 keytab의 서비스 키로 검증한다.
// 지원 암호화: aes256/aes128-cts-hmac-sha1-96(AD 기본), aes256/aes128-cts-hmac-sha2(RFC 8009), rc4-hmac
const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');

const cfg = () => config.sso || {};

class KrbError extends Error {
  constructor(message, code = 'invalid') { super(message); this.code = code; }
}

// ---------------------------------------------------------------- DER
function readTLV(buf, pos = 0) {
  if (pos + 2 > buf.length) throw new KrbError('DER 형식 오류(길이 부족)');
  const start = pos;
  const first = buf[pos++];
  let num = first & 0x1f;
  if (num === 0x1f) {
    num = 0;
    let b;
    do {
      if (pos >= buf.length) throw new KrbError('DER 형식 오류(태그)');
      b = buf[pos++]; num = num * 128 + (b & 0x7f);
    } while (b & 0x80);
  }
  if (pos >= buf.length) throw new KrbError('DER 형식 오류(길이 부족)');
  let len = buf[pos++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || pos + n > buf.length) throw new KrbError('DER 형식 오류(길이)');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[pos++];
  }
  if (pos + len > buf.length) throw new KrbError('DER 형식 오류(범위 초과)');
  return { cls: first >> 6, constructed: !!(first & 0x20), num, value: buf.subarray(pos, pos + len), end: pos + len, raw: buf.subarray(start, pos + len) };
}
function children(v) {
  const out = [];
  for (let p = 0; p < v.length;) { const t = readTLV(v, p); out.push(t); p = t.end; }
  return out;
}
// [n] EXPLICIT 태그 필드를 모아 { n: 내부 TLV } 형태로
function fields(seqTlv) {
  if (seqTlv.cls !== 0 || seqTlv.num !== 16) throw new KrbError('DER 형식 오류(SEQUENCE 아님)');
  const out = {};
  for (const c of children(seqTlv.value)) if (c.cls === 2) out[c.num] = readTLV(c.value);
  return out;
}
function app(tlv, n) {
  if (tlv.cls !== 1 || tlv.num !== n) throw new KrbError(`예상하지 못한 Kerberos 메시지(APPLICATION ${tlv.num}, 기대값 ${n})`);
  return fields(readTLV(tlv.value));
}
function intOf(t) {
  if (!t) return undefined;
  let v = t.value[0] & 0x80 ? -1 : 0;
  for (const b of t.value) v = v * 256 + b;
  return v;
}
const strOf = (t) => (t ? t.value.toString('utf8') : undefined);
function timeOf(t) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.\d+)?Z$/.exec(strOf(t) || '');
  if (!m) throw new KrbError('Kerberos 시간 형식 오류');
  return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}
function principalOf(t) {
  const f = fields(t);
  return children(f[1].value).map((c) => c.value.toString('utf8'));
}
function encDataOf(t) {
  const f = fields(t);
  return { etype: intOf(f[0]), kvno: intOf(f[1]), cipher: f[2].value };
}

function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const b = [];
  while (n > 0) { b.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag, content) => Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const ctx = (n, inner) => tlv(0xa0 | n, inner);
function derInt(n) {
  const b = [];
  do { b.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  if (b[0] & 0x80) b.unshift(0);
  return tlv(0x02, Buffer.from(b));
}

const OID = {
  spnego: Buffer.from('2b0601050502', 'hex'),
  krb5: Buffer.from('2a864886f712010202', 'hex'),
  msKrb5: Buffer.from('2a864882f712010202', 'hex'),
  ntlm: Buffer.from('2b06010401823702020a', 'hex'),
};

// ---------------------------------------------------------------- 암호 (RFC 3961/3962/8009/4757)
const ETYPES = {
  17: { name: 'aes128-cts-hmac-sha1-96', kind: 'sha1', keyLen: 16 },
  18: { name: 'aes256-cts-hmac-sha1-96', kind: 'sha1', keyLen: 32 },
  19: { name: 'aes128-cts-hmac-sha256-128', kind: 'sha2', keyLen: 16, hash: 'sha256', kiLen: 16, hLen: 16 },
  20: { name: 'aes256-cts-hmac-sha384-192', kind: 'sha2', keyLen: 32, hash: 'sha384', kiLen: 24, hLen: 24 },
  23: { name: 'rc4-hmac', kind: 'rc4', keyLen: 16 },
};
const etypeName = (e) => ETYPES[e]?.name || `etype ${e}`;

const mod = (a, n) => ((a % n) + n) % n;
function nfold(input, nbytes) {
  const rotr = (ba, nbits) => {
    const n = ba.length; const nb = Math.floor(nbits / 8) % n; const r = nbits % 8;
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) out[i] = ((ba[mod(i - nb, n)] >> r) | (ba[mod(i - nb - 1, n)] << (8 - r))) & 0xff;
    return out;
  };
  const add = (a, b) => {
    const n = a.length;
    let v = Array.from(a, (x, i) => x + b[i]);
    while (v.some((x) => x > 0xff)) v = v.map((_, i) => (v[(i + 1) % n] >> 8) + (v[i] & 0xff));
    return Buffer.from(v);
  };
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const lcm = (nbytes * input.length) / gcd(nbytes, input.length);
  const big = Buffer.concat(Array.from({ length: lcm / input.length }, (_, i) => rotr(input, 13 * i)));
  let acc = big.subarray(0, nbytes);
  for (let p = nbytes; p < lcm; p += nbytes) acc = add(acc, big.subarray(p, p + nbytes));
  return Buffer.from(acc);
}

const ZERO_IV = Buffer.alloc(16);
const aesName = (key, mode) => `aes-${key.length * 8}-${mode}`;
function aesRaw(key, mode, decrypt, data, iv = null) {
  const c = decrypt ? crypto.createDecipheriv(aesName(key, mode), key, iv) : crypto.createCipheriv(aesName(key, mode), key, iv);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}
const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i]));

// AES-CTS (CBC + 마지막 두 블록 교환, Kerberos 방식)
function ctsEncrypt(key, plain) {
  const n = plain.length;
  if (n < 16) throw new KrbError('CTS 입력이 너무 짧습니다.');
  if (n === 16) return aesRaw(key, 'cbc', false, plain, ZERO_IV);
  const padded = Buffer.concat([plain, Buffer.alloc((16 - (n % 16)) % 16)]);
  const c = aesRaw(key, 'cbc', false, padded, ZERO_IV);
  const m = padded.length / 16;
  const lastLen = n - 16 * (m - 1);
  return Buffer.concat([c.subarray(0, 16 * (m - 2)), c.subarray(16 * (m - 1)), c.subarray(16 * (m - 2), 16 * (m - 2) + lastLen)]);
}
function ctsDecrypt(key, c) {
  const n = c.length;
  if (n < 16) throw new KrbError('암호문 길이 오류');
  if (n === 16) return aesRaw(key, 'cbc', true, c, ZERO_IV);
  const m = Math.ceil(n / 16);
  const lastLen = n - 16 * (m - 1);
  const head = c.subarray(0, 16 * (m - 2));
  const prev = head.length ? head.subarray(head.length - 16) : ZERO_IV;
  const pHead = head.length ? aesRaw(key, 'cbc', true, head, ZERO_IV) : Buffer.alloc(0);
  const cn = c.subarray(16 * (m - 2), 16 * (m - 1));
  const part = c.subarray(16 * (m - 1));
  const d = aesRaw(key, 'ecb', true, cn);
  const full = Buffer.concat([part, d.subarray(lastLen)]);
  const pm = xor(d.subarray(0, lastLen), part);
  const pm1 = xor(aesRaw(key, 'ecb', true, full), prev);
  return Buffer.concat([pHead, pm1, pm]);
}

const usageConst = (usage, b) => { const x = Buffer.alloc(5); x.writeUInt32BE(usage); x[4] = b; return x; };
function dkSha1(key, constant) {
  let k = nfold(constant, 16);
  const out = [];
  for (let len = 0; len < key.length; len += 16) { k = aesRaw(key, 'ecb', false, k); out.push(k); }
  return Buffer.concat(out).subarray(0, key.length);
}
function kdfSha2(et, key, label, bits) {
  const k = Buffer.alloc(4); k.writeUInt32BE(bits);
  return crypto.createHmac(et.hash, key).update(Buffer.concat([Buffer.from([0, 0, 0, 1]), label, Buffer.from([0]), k])).digest().subarray(0, bits / 8);
}
function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}
const rc4Usage = (u) => ({ 3: 8, 9: 8, 23: 13 }[u] || u);
const hmac = (alg, key, data) => crypto.createHmac(alg, key).update(data).digest();
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

function encrypt(etype, key, usage, plain, confounder) {
  const et = ETYPES[etype];
  if (!et) throw new KrbError(`지원하지 않는 암호화 방식: ${etypeName(etype)}`, 'etype');
  if (et.kind === 'rc4') {
    const k1 = hmac('md5', key, Buffer.from(Uint32Array.of(rc4Usage(usage)).buffer));
    const data = Buffer.concat([confounder || crypto.randomBytes(8), plain]);
    const chk = hmac('md5', k1, data);
    return Buffer.concat([chk, rc4(hmac('md5', k1, chk), data)]);
  }
  const data = Buffer.concat([confounder || crypto.randomBytes(16), plain]);
  if (et.kind === 'sha1') {
    const c = ctsEncrypt(dkSha1(key, usageConst(usage, 0xaa)), data);
    return Buffer.concat([c, hmac('sha1', dkSha1(key, usageConst(usage, 0x55)), data).subarray(0, 12)]);
  }
  const c = ctsEncrypt(kdfSha2(et, key, usageConst(usage, 0xaa), et.keyLen * 8), data);
  const h = hmac(et.hash, kdfSha2(et, key, usageConst(usage, 0x55), et.kiLen * 8), Buffer.concat([ZERO_IV, c])).subarray(0, et.hLen);
  return Buffer.concat([c, h]);
}

function decrypt(etype, key, usage, cipher) {
  const et = ETYPES[etype];
  if (!et) throw new KrbError(`지원하지 않는 암호화 방식: ${etypeName(etype)}`, 'etype');
  const bad = () => new KrbError('복호화 실패 — keytab의 키가 AD 계정의 현재 키와 다릅니다(비밀번호 변경 후 keytab 재발급 필요).', 'key');
  if (et.kind === 'rc4') {
    if (cipher.length < 24) throw bad();
    const k1 = hmac('md5', key, Buffer.from(Uint32Array.of(rc4Usage(usage)).buffer));
    const chk = cipher.subarray(0, 16);
    const data = rc4(hmac('md5', k1, chk), cipher.subarray(16));
    if (!safeEq(hmac('md5', k1, data), chk)) throw bad();
    return data.subarray(8);
  }
  if (et.kind === 'sha1') {
    if (cipher.length < 16 + 12) throw bad();
    const c = cipher.subarray(0, cipher.length - 12);
    const data = ctsDecrypt(dkSha1(key, usageConst(usage, 0xaa)), c);
    if (!safeEq(hmac('sha1', dkSha1(key, usageConst(usage, 0x55)), data).subarray(0, 12), cipher.subarray(cipher.length - 12))) throw bad();
    return data.subarray(16);
  }
  if (cipher.length < 16 + et.hLen) throw bad();
  const c = cipher.subarray(0, cipher.length - et.hLen);
  const h = hmac(et.hash, kdfSha2(et, key, usageConst(usage, 0x55), et.kiLen * 8), Buffer.concat([ZERO_IV, c])).subarray(0, et.hLen);
  if (!safeEq(h, cipher.subarray(cipher.length - et.hLen))) throw bad();
  return ctsDecrypt(kdfSha2(et, key, usageConst(usage, 0xaa), et.keyLen * 8), c).subarray(16);
}

// ---------------------------------------------------------------- keytab
function parseKeytab(buf) {
  if (buf.length < 2 || buf[0] !== 5 || buf[1] !== 2) throw new KrbError('keytab 형식이 올바르지 않습니다(버전 0x0502만 지원).', 'config');
  const keys = [];
  let p = 2;
  while (p + 4 <= buf.length) {
    const size = buf.readInt32BE(p); p += 4;
    if (size === 0) break;
    if (size < 0) { p += -size; continue; }
    const end = p + size;
    let q = p;
    const str = () => { const l = buf.readUInt16BE(q); q += 2; const s = buf.toString('utf8', q, q + l); q += l; return s; };
    const ncomp = buf.readUInt16BE(q); q += 2;
    const realm = str();
    const comps = Array.from({ length: ncomp }, str);
    q += 4; // name type
    const timestamp = buf.readUInt32BE(q); q += 4;
    let kvno = buf[q]; q += 1;
    const etype = buf.readUInt16BE(q); q += 2;
    const klen = buf.readUInt16BE(q); q += 2;
    const key = Buffer.from(buf.subarray(q, q + klen)); q += klen;
    if (end - q >= 4) { const k32 = buf.readUInt32BE(q); if (k32) kvno = k32; }
    keys.push({ principal: comps.join('/'), realm, kvno, etype, key, timestamp });
    p = end;
  }
  return keys;
}

let ktCache = { path: null, mtime: 0, keys: [] };
function keytab() {
  const file = cfg().keytab;
  if (!file) throw new KrbError('sso.keytab(서비스 keytab 파일 경로)이 설정되지 않았습니다.', 'config');
  let st;
  try { st = fs.statSync(file); } catch { throw new KrbError(`keytab 파일을 찾을 수 없습니다: ${file}`, 'config'); }
  if (ktCache.path !== file || ktCache.mtime !== st.mtimeMs) ktCache = { path: file, mtime: st.mtimeMs, keys: parseKeytab(fs.readFileSync(file)) };
  return ktCache.keys;
}

// ---------------------------------------------------------------- SPNEGO / AP-REQ
// 반환: { apReq, mech: 응답에 쓸 OID, spnego: boolean } 또는 { ntlm: true }
function unwrapToken(buf) {
  if (buf.subarray(0, 8).toString('latin1') === 'NTLMSSP\0') return { ntlm: true };
  const top = readTLV(buf);
  if (top.cls === 2 && top.num === 1) throw new KrbError('추가 협상 메시지는 지원하지 않습니다.');
  if (top.cls !== 1 || top.num !== 0) throw new KrbError('Negotiate 토큰 형식 오류');
  const oid = readTLV(top.value);
  const rest = top.value.subarray(oid.end);
  if (oid.value.equals(OID.spnego)) {
    const init = readTLV(rest);
    if (init.cls !== 2 || init.num !== 0) throw new KrbError('SPNEGO NegTokenInit 아님');
    const f = fields(readTLV(init.value));
    const mechs = f[0] ? children(f[0].value).map((c) => c.value) : [];
    const token = f[2]?.value;
    if (!token) throw new KrbError('브라우저가 Kerberos 토큰을 보내지 않았습니다.', 'nokrb');
    if (token.subarray(0, 8).toString('latin1') === 'NTLMSSP\0' || (mechs[0] && mechs[0].equals(OID.ntlm))) return { ntlm: true };
    const inner = unwrapKrb5(token);
    return { ...inner, spnego: true, mech: mechs[0] && (mechs[0].equals(OID.msKrb5) || mechs[0].equals(OID.krb5)) ? mechs[0] : OID.krb5 };
  }
  return { ...unwrapKrb5(buf), spnego: false, mech: OID.krb5 };
}
function unwrapKrb5(buf) {
  const top = readTLV(buf);
  if (top.cls !== 1 || top.num !== 0) throw new KrbError('Kerberos GSS 토큰 형식 오류');
  const oid = readTLV(top.value);
  if (!oid.value.equals(OID.krb5) && !oid.value.equals(OID.msKrb5)) throw new KrbError('Kerberos 이외의 인증 방식은 지원하지 않습니다.', 'nokrb');
  const rest = top.value.subarray(oid.end);
  if (rest[0] !== 0x01 || rest[1] !== 0x00) throw new KrbError('Kerberos AP-REQ 토큰이 아닙니다.');
  return { apReq: rest.subarray(2) };
}

const replay = new Map(); // "cname|ctime|cusec" → 만료 시각
function checkReplay(key, now, skew) {
  for (const [k, exp] of replay) if (exp < now) replay.delete(k); else break;
  if (replay.has(key)) throw new KrbError('재전송된 Kerberos 인증 요청입니다.', 'replay');
  replay.set(key, now + 2 * skew);
}

const samePrincipal = (a, b) => a.toLowerCase() === b.toLowerCase();

// 토큰 검증 → { username, realm, principal, response?: Buffer }
function accept(tokenBuf, now = Date.now()) {
  const tok = unwrapToken(tokenBuf);
  if (tok.ntlm) throw new KrbError('브라우저가 Kerberos 대신 NTLM을 보냈습니다. 접속 주소(SPN 등록 여부)와 브라우저 신뢰 사이트 설정을 확인하세요.', 'ntlm');
  const skew = (cfg().clockSkewSeconds ?? 300) * 1000;

  const ap = app(readTLV(tok.apReq), 14);
  if (intOf(ap[0]) !== 5 || intOf(ap[1]) !== 14) throw new KrbError('Kerberos AP-REQ 버전 오류');
  const apOptions = ap[2]?.value || Buffer.alloc(2);
  const mutual = !!(apOptions[1] & 0x20);
  const tkt = app(ap[3], 1);
  const srvRealm = strOf(tkt[1]);
  const sname = principalOf(tkt[2]).join('/');
  const tEnc = encDataOf(tkt[3]);

  const want = cfg().servicePrincipal;
  if (want && !samePrincipal(want.split('@')[0], sname)) throw new KrbError(`다른 서비스용 티켓입니다: ${sname} (설정: ${want})`, 'sname');
  const all = keytab();
  const keys = all.filter((k) => samePrincipal(k.principal, sname) && samePrincipal(k.realm, srvRealm));
  if (!keys.length) throw new KrbError(`keytab에 ${sname}@${srvRealm} 키가 없습니다. 브라우저가 요청한 SPN과 keytab의 서비스 주체 이름이 같아야 합니다.`, 'sname');
  const sameEtype = keys.filter((k) => k.etype === tEnc.etype).sort((a, b) => (b.kvno === tEnc.kvno) - (a.kvno === tEnc.kvno));
  if (!sameEtype.length) {
    throw new KrbError(`티켓 암호화 방식(${etypeName(tEnc.etype)}, kvno ${tEnc.kvno})의 키가 keytab에 없습니다. keytab: ${keys.map((k) => `${etypeName(k.etype)}/kvno ${k.kvno}`).join(', ')}`, 'etype');
  }
  let plain;
  let lastErr;
  for (const k of sameEtype) {
    try { plain = decrypt(tEnc.etype, k.key, 2, tEnc.cipher); break; } catch (e) { lastErr = e; }
  }
  if (!plain) throw lastErr;

  const et = app(readTLV(plain), 3);
  const flags = et[0]?.value || Buffer.alloc(2);
  if (flags[1] & 0x01) throw new KrbError('무효(invalid) 표시된 티켓입니다.');
  const kf = fields(et[1]);
  const sessEtype = intOf(kf[0]);
  const sessKey = kf[1].value;
  const crealm = strOf(et[2]);
  const cname = principalOf(et[3]);
  const authtime = timeOf(et[5]);
  const starttime = et[6] ? timeOf(et[6]) : authtime;
  const endtime = timeOf(et[7]);
  if (starttime - skew > now) throw new KrbError('아직 유효하지 않은 티켓입니다(서버 시간 확인 필요).', 'time');
  if (endtime + skew < now) throw new KrbError('만료된 티켓입니다.', 'time');

  const aEnc = encDataOf(ap[4]);
  const au = app(readTLV(decrypt(aEnc.etype, sessKey, 11, aEnc.cipher)), 2);
  const aRealm = strOf(au[1]);
  const aName = principalOf(au[2]);
  if (aRealm !== crealm || aName.join('/') !== cname.join('/')) throw new KrbError('티켓과 인증자의 사용자가 다릅니다.');
  const ctimeRaw = au[5];
  const ctime = timeOf(ctimeRaw);
  const cusec = intOf(au[4]);
  if (Math.abs(ctime - now) > skew) {
    throw new KrbError(`PC와 메신저 서버의 시간이 ${Math.round(Math.abs(ctime - now) / 1000)}초 차이 납니다(허용 ${skew / 1000}초). 서버 시간을 AD와 동기화하세요.`, 'time');
  }
  let gssMutual = false;
  if (au[3]) {
    const ck = fields(au[3]);
    const v = ck[1]?.value;
    if (intOf(ck[0]) === 0x8003 && v && v.length >= 24) gssMutual = !!(v.readUInt32LE(20) & 2);
  }

  const realmsOk = (cfg().allowedRealms?.length ? cfg().allowedRealms : [srvRealm]).some((r) => r.toUpperCase() === crealm.toUpperCase());
  if (!realmsOk) throw new KrbError(`허용되지 않은 도메인(영역)의 사용자입니다: ${crealm}`, 'realm');
  if (cname.length !== 1) throw new KrbError(`사용자 계정이 아닌 주체입니다: ${cname.join('/')}`, 'principal');

  checkReplay(`${cname.join('/')}@${crealm}|${ctime}|${cusec}`, now, skew);

  let response;
  if (mutual || gssMutual) {
    const encPart = tlv(0x7b, seq(ctx(0, ctimeRaw.raw), ctx(1, derInt(cusec)), ctx(3, derInt(crypto.randomInt(1, 0x7fffffff)))));
    const apRep = tlv(0x6f, seq(ctx(0, derInt(5)), ctx(1, derInt(15)),
      ctx(2, seq(ctx(0, derInt(sessEtype)), ctx(2, tlv(0x04, encrypt(sessEtype, sessKey, 12, encPart)))))));
    const gss = tlv(0x60, Buffer.concat([tlv(0x06, OID.krb5), Buffer.from([0x02, 0x00]), apRep]));
    response = tok.spnego
      ? tlv(0xa1, seq(ctx(0, tlv(0x0a, Buffer.from([0]))), ctx(1, tlv(0x06, tok.mech)), ctx(2, tlv(0x04, gss))))
      : gss;
  }
  return { username: cname[0], realm: crealm, principal: `${cname[0]}@${crealm}`, service: `${sname}@${srvRealm}`, response };
}

// ---------------------------------------------------------------- 진단
const recent = [];
function record(ok, text) {
  recent.unshift({ at: Date.now(), ok, text });
  recent.length = Math.min(recent.length, 20);
}
function status() {
  const out = { enabled: !!cfg().enabled, keytab: cfg().keytab || null, servicePrincipal: cfg().servicePrincipal || '', autoLogin: cfg().autoLogin !== false, entries: [], error: null, recent };
  if (!out.enabled && !out.keytab) return out;
  try {
    const map = new Map();
    for (const k of keytab()) {
      const id = `${k.principal}@${k.realm}|${k.kvno}`;
      if (!map.has(id)) map.set(id, { principal: `${k.principal}@${k.realm}`, kvno: k.kvno, etypes: [] });
      map.get(id).etypes.push(etypeName(k.etype));
    }
    out.entries = [...map.values()];
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

module.exports = { accept, status, record, parseKeytab, KrbError, ETYPES, _test: { nfold, ctsEncrypt, ctsDecrypt, encrypt, decrypt, kdfSha2 } };
