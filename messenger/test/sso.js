'use strict';
// Windows 자동 로그인(Kerberos/SPNEGO) 테스트: 임시 MIT KDC를 띄워 실제 티켓으로 검증
// 필요: krb5-kdc, krb5-admin-server(kadmin.local), krb5-user(kinit), GSS-API 지원 curl. 없으면 건너뜀
// slapd까지 있으면 AD(LDAP) 연동 경로도 함께 검증
const { spawn, execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const assert = require('node:assert/strict');

const which = (bin, dirs = ['/usr/sbin', '/usr/bin', '/usr/local/sbin', '/usr/local/bin']) => dirs.map((d) => path.join(d, bin)).find((p) => fs.existsSync(p));
const BIN = { krb5kdc: which('krb5kdc'), kdb5_util: which('kdb5_util'), kadmin: which('kadmin.local'), kinit: which('kinit'), curl: which('curl') };
const curlGss = BIN.curl && /GSS-API|SPNEGO/i.test(spawnSync(BIN.curl, ['-V']).stdout?.toString() || '');
if (Object.values(BIN).some((b) => !b) || !curlGss) {
  console.log('MIT Kerberos(krb5-kdc, krb5-admin-server, krb5-user) 또는 GSS-API 지원 curl이 없어 Windows 자동 로그인 테스트를 건너뜁니다.');
  process.exit(0);
}
const SLAPD = which('slapd'); const SLAPADD = which('slapadd');
const SCHEMA = ['/etc/ldap/schema', '/etc/openldap/schema'].find((p) => fs.existsSync(path.join(p, 'core.schema')));

const rnd = () => 20000 + Math.floor(Math.random() * 20000);
const KPORT = rnd();
const PORT = KPORT + 1;
const MOCK = KPORT + 2;
const LPORT = KPORT + 3;
const REALM = 'CORP.LOCAL';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-sso-'));
const KT = path.join(DIR, 'messenger.keytab');
const JAR = path.join(DIR, 'cookies.txt');
const ENV = {
  ...process.env,
  KRB5_CONFIG: path.join(DIR, 'krb5.conf'),
  KRB5_KDC_PROFILE: path.join(DIR, 'kdc.conf'),
  KRB5CCNAME: `FILE:${path.join(DIR, 'ccache')}`,
  KRB5RCACHETYPE: 'none',
};
// 서비스별 암호화 방식 (하나의 keytab에 모두 담음)
const HOSTS = {
  'aes256.corp.local': 'aes256-cts-hmac-sha1-96',
  'aes128.corp.local': 'aes128-cts-hmac-sha1-96',
  'sha384.corp.local': 'aes256-cts-hmac-sha384-192',
  'sha256.corp.local': 'aes128-cts-hmac-sha256-128',
  'rc4.corp.local': 'arcfour-hmac',
};

let kdc; let slapd; let server; let mock;
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✔ ${name}`); } catch (e) { console.error(`  ✘ ${name}\n`, e); throw e; }
};
const run = (bin, args, input) => execFileSync(bin, args, { env: ENV, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString();
const kadmin = (q) => run(BIN.kadmin, ['-r', REALM, '-q', q]);

function setupKdc() {
  fs.writeFileSync(ENV.KRB5_CONFIG, `[libdefaults]
  default_realm = ${REALM}
  dns_lookup_kdc = false
  dns_lookup_realm = false
  rdns = false
  dns_canonicalize_hostname = false
  udp_preference_limit = 1
  allow_rc4 = true
  permitted_enctypes = aes256-cts-hmac-sha1-96 aes128-cts-hmac-sha1-96 aes256-cts-hmac-sha384-192 aes128-cts-hmac-sha256-128 arcfour-hmac
[realms]
  ${REALM} = {
    kdc = 127.0.0.1:${KPORT}
  }
[domain_realm]
  .corp.local = ${REALM}
`);
  fs.writeFileSync(ENV.KRB5_KDC_PROFILE, `[kdcdefaults]
  kdc_ports = ${KPORT}
  kdc_tcp_ports = ${KPORT}
[realms]
  ${REALM} = {
    database_name = ${DIR}/principal
    key_stash_file = ${DIR}/stash
    acl_file = ${DIR}/kadm5.acl
    supported_enctypes = aes256-cts-hmac-sha1-96:normal aes128-cts-hmac-sha1-96:normal aes256-cts-hmac-sha384-192:normal aes128-cts-hmac-sha256-128:normal arcfour-hmac:normal
  }
[logging]
  kdc = FILE:${DIR}/kdc.log
`);
  fs.writeFileSync(path.join(DIR, 'kadm5.acl'), '');
  run(BIN.kdb5_util, ['-r', REALM, 'create', '-s', '-P', 'masterpw']);
  for (const u of ['hong.gd', 'kim.cs', 'no.access', 'ghost', 'admin']) kadmin(`addprinc -pw Pa55word! ${u}`);
  for (const [host, et] of Object.entries(HOSTS)) {
    kadmin(`addprinc -randkey -e ${et}:normal HTTP/${host}`);
    kadmin(`ktadd -k ${KT} -e ${et}:normal HTTP/${host}`);
  }
  // keytab을 만든 뒤 AD에서 비밀번호가 바뀐 상황
  kadmin('addprinc -randkey -e aes256-cts-hmac-sha1-96:normal HTTP/stale.corp.local');
  kadmin(`ktadd -k ${KT} -e aes256-cts-hmac-sha1-96:normal HTTP/stale.corp.local`);
  kadmin('cpw -randkey -e aes256-cts-hmac-sha1-96:normal HTTP/stale.corp.local');
  // keytab에 없는 서비스
  kadmin('addprinc -randkey HTTP/other.corp.local');
  kdc = spawn(BIN.krb5kdc, ['-n', '-r', REALM], { env: ENV, stdio: 'ignore' });
}

function kinit(user) {
  run(BIN.kinit, [`${user}@${REALM}`], 'Pa55word!\n');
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

// curl --negotiate: GSS-API로 SPNEGO 토큰 생성, 서버의 상호 인증 응답(AP-REP)까지 검증
function curlSso(host, port = PORT) {
  const r = spawnSync(BIN.curl, ['-sS', '-v', '--noproxy', '*', '--negotiate', '-u', ':', '-X', 'POST', '-H', 'X-Requested-With: messenger',
    '--resolve', `${host}:${port}:127.0.0.1`, '-c', JAR, '-w', '\n%{http_code}', `http://${host}:${port}/api/sso`], { env: ENV });
  const out = r.stdout.toString();
  const err = r.stderr.toString();
  const code = Number(out.trim().split('\n').pop());
  const auth = /> Authorization: Negotiate (\S+)/.exec(err)?.[1];
  // -c - 로 출력된 쿠키 파일(탭 구분)에서 세션 쿠키
  const jar = fs.existsSync(JAR) ? fs.readFileSync(JAR, 'utf8') : '';
  fs.rmSync(JAR, { force: true });
  const line = jar.split('\n').find((l) => l.split('\t').length === 7);
  const cookie = line ? line.split('\t').slice(-2).join('=') : '';
  return { code, out, err, exit: r.status, auth, cookie };
}

// 토큰만 받아내는 가짜 서버 (서버 모듈을 직접 검증할 때 사용)
const tokens = [];
function startMock() {
  mock = http.createServer((req, res) => {
    const m = /^Negotiate (\S+)/.exec(req.headers.authorization || '');
    if (!m) { res.writeHead(401, { 'WWW-Authenticate': 'Negotiate' }); return res.end(); }
    tokens.push(Buffer.from(m[1], 'base64'));
    res.writeHead(200); res.end('ok');
  }).listen(MOCK, '127.0.0.1');
}
async function getToken(host) {
  await new Promise((resolve) => spawn(BIN.curl, ['-s', '--noproxy', '*', '--negotiate', '-u', ':', '--resolve', `${host}:${MOCK}:127.0.0.1`, `http://${host}:${MOCK}/`], { env: ENV }).on('exit', resolve));
  const t = tokens.pop();
  assert.ok(t, `${host} 토큰 생성 실패`);
  return t;
}

async function req(p, { method = 'GET', cookie = '', headers = {} } = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'X-Requested-With': 'messenger', cookie, ...headers } });
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

function setupSlapd() {
  if (!SLAPD || !SLAPADD || !SCHEMA) return false;
  const SUF = 'dc=corp,dc=local';
  fs.mkdirSync(path.join(DIR, 'ldapdb'));
  const modulepath = ['/usr/lib/ldap', '/usr/lib64/openldap', '/usr/local/libexec/openldap'].find((p) => fs.existsSync(p));
  fs.writeFileSync(path.join(DIR, 'slapd.conf'), `include ${SCHEMA}/core.schema
include ${SCHEMA}/cosine.schema
include ${SCHEMA}/inetorgperson.schema
pidfile ${DIR}/slapd.pid
${modulepath ? `modulepath ${modulepath}\nmoduleload back_mdb` : ''}
database mdb
suffix "${SUF}"
rootdn "cn=root,${SUF}"
rootpw rootpw
directory ${DIR}/ldapdb
access to attrs=userPassword by self read by anonymous auth by * none
access to * by users read by * none
`);
  const e = (dn, a) => [`dn: ${dn}`, ...Object.entries(a).flatMap(([k, v]) => [].concat(v).map((x) => `${k}: ${x}`))].join('\n');
  const person = (uid, cn, dept) => e(`uid=${uid},ou=People,${SUF}`, { objectClass: 'inetOrgPerson', uid, cn, sn: '-', displayName: cn, departmentNumber: dept, userPassword: 'x' });
  fs.writeFileSync(path.join(DIR, 'seed.ldif'), [
    e(SUF, { objectClass: ['dcObject', 'organization'], o: 'Corp', dc: 'corp' }),
    e(`ou=People,${SUF}`, { objectClass: 'organizationalUnit', ou: 'People' }),
    e(`ou=Groups,${SUF}`, { objectClass: 'organizationalUnit', ou: 'Groups' }),
    e(`cn=svc,ou=People,${SUF}`, { objectClass: 'inetOrgPerson', cn: 'svc', sn: '-', userPassword: 'svcpw' }),
    person('hong.gd', '홍길동', '플랫폼팀'),
    person('kim.cs', '김철수', '인사팀'),
    person('no.access', '노권한', '인사팀'),
    e(`cn=users,ou=Groups,${SUF}`, { objectClass: 'groupOfNames', cn: 'users', member: [`uid=hong.gd,ou=People,${SUF}`, `uid=kim.cs,ou=People,${SUF}`] }),
    e(`cn=admins,ou=Groups,${SUF}`, { objectClass: 'groupOfNames', cn: 'admins', member: `uid=hong.gd,ou=People,${SUF}` }),
  ].join('\n\n') + '\n');
  execFileSync(SLAPADD, ['-f', path.join(DIR, 'slapd.conf'), '-l', path.join(DIR, 'seed.ldif')], { stdio: 'ignore' });
  slapd = spawn(SLAPD, ['-d', '0', '-f', path.join(DIR, 'slapd.conf'), '-h', `ldap://127.0.0.1:${LPORT}/`], { stdio: 'ignore' });
  return {
    enabled: true, url: `ldap://127.0.0.1:${LPORT}`, bindDN: `cn=svc,ou=People,${SUF}`, bindPassword: 'svcpw', searchBase: `ou=People,${SUF}`,
    searchFilter: '(&(objectClass=inetOrgPerson)(uid={{username}}))',
    attributes: { username: 'uid', name: 'displayName', department: 'departmentNumber' },
    requiredGroup: `cn=users,ou=Groups,${SUF}`, adminGroup: `cn=admins,ou=Groups,${SUF}`, nestedGroups: false, timeoutMs: 3000,
  };
}

async function startServer(extra) {
  const cfgFile = path.join(DIR, 'config.json');
  const dataDir = path.join(DIR, `data-${Date.now()}`);
  fs.writeFileSync(cfgFile, JSON.stringify({ sso: { enabled: true, keytab: KT }, ...extra }));
  // 조직도에 홍길동/김철수 등록 (LDAP 없이 쓰는 경우)
  const csv = path.join(DIR, 'org.csv');
  fs.writeFileSync(csv, 'username,name,department\nhong.gd,홍길동,개발팀\nkim.cs,김철수,인사팀\n');
  const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, ADMIN_PASSWORD: 'AdminPass1!', MESSENGER_CONFIG: cfgFile };
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/import-org.js', csv], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d));
  server.stdout.on('data', (d) => process.env.DEBUG && process.stdout.write(d));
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
  setupKdc();
  await waitPort(KPORT);
  kinit('hong.gd');
  startMock();

  const config = require('../server/config');
  Object.assign(config.sso, { enabled: true, keytab: KT, servicePrincipal: '', allowedRealms: [], clockSkewSeconds: 300 });
  const krb = require('../server/kerberos');

  console.log('Kerberos 수락자 (모듈)');
  await step('keytab 해석 (6개 서비스 · 5가지 암호화)', async () => {
    const keys = krb.parseKeytab(fs.readFileSync(KT));
    assert.equal(new Set(keys.map((k) => k.principal)).size, 6);
    assert.deepEqual([...new Set(keys.map((k) => k.etype))].sort((a, b) => a - b), [17, 18, 19, 20, 23]);
  });
  for (const [host, et] of Object.entries(HOSTS)) {
    await step(`티켓 검증: ${et}`, async () => {
      const r = krb.accept(await getToken(host));
      assert.equal(r.username, 'hong.gd');
      assert.equal(r.realm, REALM);
      assert.equal(r.service, `HTTP/${host}@${REALM}`);
      assert.ok(r.response, '상호 인증 응답 생성');
    });
  }
  await step('재전송(replay) 차단', async () => {
    const t = await getToken('aes256.corp.local');
    krb.accept(t);
    assert.throws(() => krb.accept(t), (e) => e.code === 'replay');
  });
  await step('PC/서버 시간 차이 5분 초과 거부', async () => {
    const tk_aes256 = await getToken('aes256.corp.local');
    assert.throws(() => krb.accept(tk_aes256, Date.now() + 10 * 60 * 1000), (e) => e.code === 'time');
  });
  await step('keytab이 오래된 경우(비밀번호 변경 후) 거부', async () => {
    const tk_stale = await getToken('stale.corp.local');
    assert.throws(() => krb.accept(tk_stale), (e) => e.code === 'key' || e.code === 'etype');
  });
  await step('keytab에 없는 서비스(SPN) 거부', async () => {
    const tk_other = await getToken('other.corp.local');
    assert.throws(() => krb.accept(tk_other), (e) => e.code === 'sname');
  });
  await step('servicePrincipal 지정 시 다른 SPN 거부', async () => {
    config.sso.servicePrincipal = 'HTTP/aes256.corp.local';
    try {
      const tk_aes128 = await getToken('aes128.corp.local');
      assert.throws(() => krb.accept(tk_aes128), (e) => e.code === 'sname');
      assert.equal(krb.accept(await getToken('aes256.corp.local')).username, 'hong.gd');
    } finally { config.sso.servicePrincipal = ''; }
  });
  await step('허용되지 않은 영역(도메인) 거부', async () => {
    config.sso.allowedRealms = ['OTHER.LOCAL'];
    const tk_aes256 = await getToken('aes256.corp.local');
    try { assert.throws(() => krb.accept(tk_aes256), (e) => e.code === 'realm'); } finally { config.sso.allowedRealms = []; }
  });
  await step('NTLM·손상된 토큰 거부', async () => {
    assert.throws(() => krb.accept(Buffer.from('TlRMTVNTUAABAAAAB4IIogAAAAAAAAAAAAAAAAAAAAAKAGFKAAAADw==', 'base64')), (e) => e.code === 'ntlm');
    const t = await getToken('aes256.corp.local');
    t[t.length - 5] ^= 0xff;
    assert.throws(() => krb.accept(t));
    assert.throws(() => krb.accept(Buffer.from('garbage')));
  });

  console.log('서버 연동 (조직도 계정)');
  await startServer({});
  await step('로그인 화면 정보에 자동 로그인 표시', async () => {
    const r = await req('/api/login-info');
    assert.equal(r.data.sso, true);
    assert.equal(r.data.ssoAuto, true);
  });
  await step('토큰 없으면 401 + WWW-Authenticate: Negotiate', async () => {
    const r = await req('/api/sso', { method: 'POST' });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('www-authenticate'), 'Negotiate');
    assert.equal(r.data.code, 'challenge');
  });
  await step('그룹이 많은 사용자의 큰 티켓(30KB 헤더)도 수신', async () => {
    const r = await req('/api/sso', { method: 'POST', headers: { authorization: `Negotiate ${'A'.repeat(30000)}` } });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('www-authenticate'), null);
  });
  await step('curl --negotiate 로그인 + 상호 인증 확인 + 세션 발급', async () => {
    const r = curlSso('aes256.corp.local');
    assert.equal(r.code, 200, r.err + r.out);
    assert.equal(r.exit, 0, r.err);
    assert.match(r.err, /< WWW-Authenticate: Negotiate \S+/);
    const boot = await req('/api/bootstrap', { cookie: r.cookie });
    assert.equal(boot.status, 200);
    assert.equal(boot.data.me.username, 'hong.gd');
    assert.equal(boot.data.me.name, '홍길동');
  });
  await step('초기 비밀번호 계정은 Windows 로그인 전용으로 전환 (강제 변경 창 없음, 초기 비밀번호 폐기)', async () => {
    const boot = await req('/api/bootstrap', { cookie: curlSso('aes256.corp.local').cookie });
    assert.equal(boot.data.me.mustChange, false);
    assert.equal(boot.data.me.authSource, 'sso');
    const res = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'X-Requested-With': 'messenger', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'hong.gd', password: 'Welcome1!' }) });
    assert.equal(res.status, 401);
  });
  await step('같은 토큰 재사용 시 거부 (WWW-Authenticate 재요청 없음)', async () => {
    const r = curlSso('aes128.corp.local');
    assert.equal(r.code, 200);
    const again = await req('/api/sso', { method: 'POST', headers: { authorization: `Negotiate ${r.auth}` } });
    assert.equal(again.status, 401);
    assert.equal(again.headers.get('www-authenticate'), null);
  });
  await step('메신저에 없는 사용자 / 로컬 전용 계정(admin)은 거부', async () => {
    kinit('ghost');
    assert.equal(curlSso('aes256.corp.local').code, 403);
    kinit('admin');
    const r = curlSso('aes256.corp.local');
    assert.equal(r.code, 403);
    assert.match(r.out, /아이디\/비밀번호/);
  });
  await step('관리자 화면: keytab 정보와 최근 기록', async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'X-Requested-With': 'messenger', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'AdminPass1!' }) });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const st = await req('/api/admin/ldap', { cookie });
    assert.equal(st.data.sso.enabled, true);
    assert.equal(st.data.sso.entries.length, 6);
    assert.ok(st.data.sso.recent.some((x) => x.ok && x.text.includes('hong.gd')));
    assert.ok(st.data.sso.recent.some((x) => !x.ok));
    assert.ok(!JSON.stringify(st.data).includes('"key"'), '키 값은 노출하지 않음');
  });
  await stopServer();

  const ldapCfg = setupSlapd();
  if (ldapCfg) {
    await waitPort(LPORT);
    console.log('서버 연동 (AD/LDAP 조회)');
    await startServer({ ldap: ldapCfg });
    await step('AD 사용자: 비밀번호 없이 자동 로그인 → 자동 등록·관리자 그룹 반영', async () => {
      kinit('hong.gd');
      const r = curlSso('sha384.corp.local');
      assert.equal(r.code, 200, r.out);
      const boot = await req("/api/bootstrap", { cookie: r.cookie });
      assert.equal(boot.data.me.authSource, 'ldap');
      assert.equal(boot.data.me.isAdmin, true);
    });
    await step('AD 허용 그룹에 없는 사용자 거부', async () => {
      kinit('no.access');
      const r = curlSso('aes256.corp.local');
      assert.equal(r.code, 403);
      assert.match(r.out, /권한/);
    });
    await step('AD에 없는 사용자 거부', async () => {
      kinit('ghost');
      assert.equal(curlSso('aes256.corp.local').code, 403);
    });
    await stopServer();
  } else {
    console.log('(slapd 없음 — AD 연동 경로 건너뜀)');
  }

  console.log(`\n${passed}개 테스트 통과`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    await stopServer().catch(() => {});
    mock?.close();
    kdc?.kill();
    slapd?.kill();
    setTimeout(() => fs.rmSync(DIR, { recursive: true, force: true }), 300);
  });
