'use strict';
// AD/LDAP 연동 테스트: 임시 OpenLDAP(slapd)를 띄워 LDAP 클라이언트와 로그인 흐름을 검증
// slapd가 없으면 건너뜀 (Ubuntu: apt-get install slapd ldap-utils)
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');

const SLAPD = ['/usr/sbin/slapd', '/usr/local/libexec/slapd'].find((p) => fs.existsSync(p));
const SLAPADD = ['/usr/sbin/slapadd', '/usr/local/sbin/slapadd'].find((p) => fs.existsSync(p));
const SCHEMA = ['/etc/ldap/schema', '/etc/openldap/schema'].find((p) => fs.existsSync(path.join(p || '', 'core.schema')));
if (!SLAPD || !SLAPADD || !SCHEMA) {
  console.log('slapd가 설치되어 있지 않아 LDAP 테스트를 건너뜁니다.');
  process.exit(0);
}

const rnd = () => 20000 + Math.floor(Math.random() * 20000);
const LPORT = rnd();
const LSPORT = LPORT + 1;
const PORT = LPORT + 2;
const BASE = `http://127.0.0.1:${PORT}`;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-ldap-'));
const SUFFIX = 'dc=corp,dc=local';
const SVC = `cn=svc-messenger,ou=People,${SUFFIX}`;
const HONG = `uid=hong.gd,ou=플랫폼팀,ou=개발본부,ou=People,${SUFFIX}`;
const KIM = `uid=kim.cs,ou=경영지원,ou=People,${SUFFIX}`;

let slapd;
let server;
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✔ ${name}`); } catch (e) { console.error(`  ✘ ${name}\n`, e); throw e; }
};

function entry(dn, attrs) {
  return [`dn: ${dn}`, ...Object.entries(attrs).flatMap(([k, v]) => [].concat(v).map((x) => `${k}: ${x}`))].join('\n');
}

function setupSlapd() {
  fs.mkdirSync(path.join(DIR, 'db'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(DIR, 'key.pem'), '-out', path.join(DIR, 'cert.pem'),
    '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const modulepath = ['/usr/lib/ldap', '/usr/lib64/openldap', '/usr/local/libexec/openldap'].find((p) => fs.existsSync(p));
  fs.writeFileSync(path.join(DIR, 'slapd.conf'), `
include ${SCHEMA}/core.schema
include ${SCHEMA}/cosine.schema
include ${SCHEMA}/inetorgperson.schema
pidfile ${DIR}/slapd.pid
${modulepath ? `modulepath ${modulepath}\nmoduleload back_mdb` : ''}
TLSCertificateFile ${DIR}/cert.pem
TLSCertificateKeyFile ${DIR}/key.pem
sizelimit unlimited
database mdb
suffix "${SUFFIX}"
rootdn "cn=root,${SUFFIX}"
rootpw rootpw
directory ${DIR}/db
index uid,cn eq
access to attrs=userPassword by self read by anonymous auth by * none
access to * by users read by * none
`);
  const ou = (dn, name) => entry(dn, { objectClass: 'organizationalUnit', ou: name });
  const person = (dn, a) => entry(dn, { objectClass: 'inetOrgPerson', sn: '-', ...a });
  const list = [
    entry(SUFFIX, { objectClass: ['dcObject', 'organization'], o: 'Corp', dc: 'corp' }),
    ou(`ou=Groups,${SUFFIX}`, 'Groups'),
    ou(`ou=People,${SUFFIX}`, 'People'),
    ou(`ou=개발본부,ou=People,${SUFFIX}`, '개발본부'),
    ou(`ou=플랫폼팀,ou=개발본부,ou=People,${SUFFIX}`, '플랫폼팀'),
    ou(`ou=경영지원,ou=People,${SUFFIX}`, '경영지원'),
    person(SVC, { cn: 'svc-messenger', userPassword: 'svcpw' }),
    person(HONG, { uid: 'hong.gd', cn: '홍길동', displayName: '홍길동', mail: 'hong.gd@corp.local', title: '책임', departmentNumber: '플랫폼팀', telephoneNumber: '1234', employeeNumber: 'E001', userPassword: 'Pa55word!' }),
    person(KIM, { uid: 'kim.cs', cn: '김철수', displayName: '김철수', title: '선임', departmentNumber: '경영지원', userPassword: 'KimPass1' }),
    person(`uid=no.access,ou=경영지원,ou=People,${SUFFIX}`, { uid: 'no.access', cn: '노권한', userPassword: 'NoPass1' }),
    person(`uid=star*,ou=People,${SUFFIX}`, { uid: 'star*', cn: '별표', userPassword: 'x' }),
    ...Array.from({ length: 120 }, (_, i) => {
      const n = String(i + 1).padStart(3, '0');
      return person(`uid=bulk${n},ou=People,${SUFFIX}`, { uid: `bulk${n}`, cn: `벌크${n}`, userPassword: 'x' });
    }),
    entry(`cn=messenger-users,ou=Groups,${SUFFIX}`, { objectClass: 'groupOfNames', cn: 'messenger-users', member: [HONG, KIM] }),
    entry(`cn=messenger-admins,ou=Groups,${SUFFIX}`, { objectClass: 'groupOfNames', cn: 'messenger-admins', member: HONG }),
  ];
  fs.writeFileSync(path.join(DIR, 'seed.ldif'), list.join('\n\n') + '\n');
  execFileSync(SLAPADD, ['-f', path.join(DIR, 'slapd.conf'), '-l', path.join(DIR, 'seed.ldif')], { stdio: 'ignore' });
  slapd = spawn(SLAPD, ['-d', '0', '-f', path.join(DIR, 'slapd.conf'), '-h', `ldap://127.0.0.1:${LPORT}/ ldaps://127.0.0.1:${LSPORT}/`], { stdio: 'ignore' });
}

async function waitPort(port, ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ok = await new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.end(); r(true); }); s.on('error', () => r(false)); });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`포트 ${port} 대기 시간 초과`);
}

async function req(p, { method = 'GET', body, cookie = '' } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'X-Requested-With': 'messenger', cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie');
  return { status: res.status, data: await res.json().catch(() => null), cookie: sc ? sc.split(';')[0] : cookie };
}

async function login(username, password) {
  const r = await req('/api/login', { method: 'POST', body: { username, password } });
  if (r.status !== 200) return r;
  const boot = await req('/api/bootstrap', { cookie: r.cookie });
  return { ...r, me: boot.data.me, boot: boot.data };
}

const ldapConfig = (extra = {}) => ({
  enabled: true,
  url: [`ldap://127.0.0.1:${rnd() + 20000}`, `ldaps://localhost:${LSPORT}`], // 첫 서버는 장애 → 두 번째로 넘어가야 함
  tls: { caFile: path.join(DIR, 'cert.pem') },
  bindDN: SVC, bindPassword: 'svcpw',
  searchBase: `ou=People,${SUFFIX}`,
  searchFilter: '(&(objectClass=inetOrgPerson)(uid={{username}}))',
  attributes: { username: 'uid', name: 'displayName', email: 'mail', title: 'title', department: 'departmentNumber', ext: 'telephoneNumber', empNo: 'employeeNumber' },
  requiredGroup: `cn=messenger-users,ou=Groups,${SUFFIX}`,
  adminGroup: `cn=messenger-admins,ou=Groups,${SUFFIX}`,
  nestedGroups: false,
  timeoutMs: 3000,
  syncBase: `ou=People,${SUFFIX}`,
  syncFilter: '(&(objectClass=inetOrgPerson)(uid=*)(!(uid=bulk*)))',
  deptSource: 'ou', ignoreOUs: ['People'],
  ...extra,
});

async function startServer(ldapCfg) {
  const cfgFile = path.join(DIR, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ ldap: ldapCfg }));
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: path.join(DIR, 'data'), ADMIN_PASSWORD: 'AdminPass1!', MESSENGER_CONFIG: cfgFile, LDAP_BIND_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d));
  await waitPort(PORT);
}
async function stopServer() {
  if (!server) return;
  const done = new Promise((r) => server.once('exit', r));
  server.kill();
  await done;
  server = null;
}

async function main() {
  setupSlapd();
  await waitPort(LPORT);
  await waitPort(LSPORT);

  // LDAP 모듈은 config를 참조하므로, 단위 테스트용 설정을 먼저 주입
  const config = require('../server/config');
  const ldap = require('../server/ldap');

  console.log('LDAP 클라이언트');
  await step('필터 파서 (and/or/not/부분일치/확장일치)', () => {
    for (const f of ['(uid=a)', '(&(objectClass=user)(|(uid=a*b)(cn=*x*))(!(uid=c)))', '(cn:caseExactMatch:=홍길동)', '(member:1.2.840.113556.1.4.1941:=cn=a\\2cb)', '(uid>=a)', '(cn=*)']) {
      assert.ok(Buffer.isBuffer(ldap.parseFilter(f)), f);
    }
    assert.throws(() => ldap.parseFilter('(uid=a'));
    assert.throws(() => ldap.parseFilter('(&(uid=a)(cn=b)'));
  });
  await step('검색 값 이스케이프 (LDAP 인젝션 차단)', () => {
    assert.equal(ldap.escapeFilter('a*)(uid=*'), 'a\\2a\\29\\28uid=\\2a');
    assert.equal(ldap.escapeDN('Kim, Cs+1'), 'Kim\\, Cs\\+1');
    assert.equal(ldap.normalizeUsername('CORP\\Hong.GD'), 'Hong.GD');
    assert.equal(ldap.normalizeUsername('hong.gd@corp.local'), 'hong.gd');
  });
  await step('ldap:// 바인드 + 검색 + 한글 값', async () => {
    const c = await ldap.LdapClient.connect(`ldap://127.0.0.1:${LPORT}`, { timeoutMs: 3000 });
    await c.bind(SVC, 'svcpw');
    const r = await c.search({ base: SUFFIX, filter: '(uid=hong.gd)', attributes: ['cn', 'mail'] });
    assert.equal(r.length, 1);
    assert.equal(r[0].get('cn'), '홍길동');
    assert.equal(r[0].dn, HONG);
    const ext = await c.search({ base: SUFFIX, filter: '(cn:caseExactMatch:=홍길동)', attributes: ['1.1'] });
    assert.equal(ext.length, 1);
    c.close();
  });
  await step('StartTLS + 잘못된 비밀번호 → invalidCredentials(49)', async () => {
    const c = await ldap.LdapClient.connect(`ldap://localhost:${LPORT}`, { timeoutMs: 3000 });
    await c.startTLS({ ca: fs.readFileSync(path.join(DIR, 'cert.pem')) }, 'localhost');
    await assert.rejects(c.bind(HONG, 'wrong'), (e) => e.code === 49);
    await c.bind(HONG, 'Pa55word!');
    c.close();
  });
  await step('ldaps:// 인증서 검증 (CA 미지정 시 거부)', async () => {
    await assert.rejects(ldap.LdapClient.connect(`ldaps://localhost:${LSPORT}`, { timeoutMs: 3000 }));
    const ok = await ldap.LdapClient.connect(`ldaps://localhost:${LSPORT}`, { timeoutMs: 3000, tlsOptions: { ca: fs.readFileSync(path.join(DIR, 'cert.pem')) } });
    await ok.bind(SVC, 'svcpw');
    ok.close();
  });
  await step('페이지 검색 (124명, 25건 단위)', async () => {
    const c = await ldap.LdapClient.connect(`ldap://127.0.0.1:${LPORT}`, { timeoutMs: 3000 });
    await c.bind(SVC, 'svcpw');
    const r = await c.search({ base: SUFFIX, filter: '(objectClass=inetOrgPerson)', attributes: ['uid'], pageSize: 25 });
    assert.equal(r.length, 125);
    c.close();
  });

  // 인-프로세스 authenticate: config.ldap 교체
  Object.assign(config.ldap, ldapConfig());
  console.log('인증 흐름');
  await step('authenticate: 성공 + 프로필 + 관리자 그룹', async () => {
    const r = await ldap.authenticate('CORP\\hong.gd', 'Pa55word!');
    assert.equal(r.ok, true);
    assert.equal(r.admin, true);
    assert.equal(r.profile.name, '홍길동');
    assert.equal(r.profile.department, '개발본부/플랫폼팀');
    assert.equal(r.profile.ext, '1234');
  });
  await step('authenticate: 실패 사유 (비밀번호/빈 비밀번호/그룹/인젝션)', async () => {
    assert.equal((await ldap.authenticate('hong.gd', 'nope')).reason, 'invalid');
    assert.equal((await ldap.authenticate('hong.gd', '')).reason, 'invalid');
    assert.equal((await ldap.authenticate('no.access', 'NoPass1')).reason, 'group');
    assert.equal((await ldap.authenticate('*', 'x')).reason, 'invalid');
    assert.equal((await ldap.authenticate('hong*', 'Pa55word!')).reason, 'invalid');
    assert.equal((await ldap.authenticate('nobody', 'x')).reason, 'invalid');
  });

  console.log('서버 연동');
  await startServer(ldapConfig());
  await step('로그인 화면 정보', async () => {
    const r = await req('/api/login-info');
    assert.equal(r.data.ldap, true);
    assert.ok(r.data.hint);
  });
  let hong;
  await step('AD 계정 첫 로그인 → 자동 등록 + 관리자 권한 + 부서 생성', async () => {
    hong = await login('hong.gd', 'Pa55word!');
    assert.equal(hong.status, 200, JSON.stringify(hong.data));
    assert.equal(hong.me.authSource, 'ldap');
    assert.equal(hong.me.isAdmin, true);
    assert.equal(hong.me.mustChange, false);
    assert.equal(hong.me.name, '홍길동');
    assert.equal(hong.me.title, '책임');
    const dept = hong.boot.departments.find((d) => d.id === hong.me.deptId);
    assert.equal(dept?.name, '플랫폼팀');
    assert.ok(hong.boot.conversations.some((c) => c.name === '일반'), '기본 채널 자동 참여');
  });
  await step('대소문자/도메인 표기 차이도 같은 계정', async () => {
    const r = await login('CORP\\HONG.GD', 'Pa55word!');
    assert.equal(r.status, 200);
    assert.equal(r.me.id, hong.me.id);
  });
  await step('로그인 실패 메시지 (비밀번호 / 권한 그룹)', async () => {
    const bad = await login('hong.gd', 'wrong');
    assert.equal(bad.status, 401);
    const grp = await login('no.access', 'NoPass1');
    assert.equal(grp.status, 403);
    assert.match(grp.data.error, /권한/);
  });
  await step('AD 계정은 메신저에서 비밀번호 변경 불가', async () => {
    const r = await req('/api/me/password', { method: 'POST', cookie: hong.cookie, body: { current: 'Pa55word!', next: 'NewPass123!' } });
    assert.equal(r.status, 400);
  });
  await step('로컬 관리자(admin)는 AD와 무관하게 로그인', async () => {
    const r = await login('admin', 'AdminPass1!');
    assert.equal(r.status, 200);
    assert.equal(r.me.authSource, 'local');
  });
  await step('관리자 진단 화면: 단계별 결과', async () => {
    const st = await req('/api/admin/ldap', { cookie: hong.cookie });
    assert.equal(st.data.enabled, true);
    const t = await req('/api/admin/ldap/test', { method: 'POST', cookie: hong.cookie, body: { username: 'kim.cs', password: 'KimPass1' } });
    assert.ok(t.data.steps.length >= 5, JSON.stringify(t.data));
    assert.ok(t.data.steps.every((s) => s.ok), JSON.stringify(t.data.steps));
    const t2 = await req('/api/admin/ldap/test', { method: 'POST', cookie: hong.cookie, body: { username: 'no.access' } });
    assert.ok(t2.data.steps.some((s) => !s.ok));
  });
  await step('AD 조직도 동기화 (OU 경로 → 부서)', async () => {
    const r = await req('/api/admin/ldap/sync', { method: 'POST', cookie: hong.cookie });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const org = await req('/api/directory', { cookie: hong.cookie });
    const kim = org.data.users.find((u) => u.username === 'kim.cs');
    assert.ok(kim, '김철수 등록');
    assert.equal(kim.authSource, 'ldap');
    assert.equal(org.data.departments.find((d) => d.id === kim.deptId)?.name, '경영지원');
    assert.equal(org.data.users.filter((u) => u.username.toLowerCase() === 'hong.gd').length, 1, '중복 생성 없음');
    assert.ok(!org.data.users.some((u) => u.username.startsWith('bulk')));
  });
  await step('동기화로 만든 계정도 AD 비밀번호로 로그인 (기본 비밀번호 불가)', async () => {
    assert.equal((await login('kim.cs', 'Welcome1!')).status, 401);
    const r = await login('kim.cs', 'KimPass1');
    assert.equal(r.status, 200);
    assert.equal(r.me.isAdmin, false);
  });
  await stopServer();

  await step('AD 서버 장애 시 503 + 로컬 관리자 로그인 유지', async () => {
    await startServer(ldapConfig({ url: `ldap://127.0.0.1:${rnd() + 20000}`, timeoutMs: 1000 }));
    const r = await login('hong.gd', 'Pa55word!');
    assert.equal(r.status, 503, JSON.stringify(r.data));
    assert.equal((await login('admin', 'AdminPass1!')).status, 200);
    await stopServer();
  });

  console.log(`\n${passed}개 테스트 통과`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    await stopServer().catch(() => {});
    if (slapd) slapd.kill();
    setTimeout(() => fs.rmSync(DIR, { recursive: true, force: true }), 300);
  });
