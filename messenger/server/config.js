'use strict';
// 설정 로드: 기본값 <- config.json <- 환경 변수
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const defaults = {
  host: '0.0.0.0',
  port: 8080,
  https: {
    enabled: false,
    key: 'certs/server.key',
    cert: 'certs/server.crt',
    // HTTPS 사용 시 이 포트로 들어온 HTTP 요청을 HTTPS로 리다이렉트 (null이면 사용 안 함)
    redirectHttpPort: null,
  },
  dataDir: 'data',
  workspaceName: '사내 메신저',
  maxUploadMB: 500,
  sessionDays: 30,
  // WebRTC ICE 서버. 같은 내부망(라우팅 가능)이면 비워둬도 됨.
  // 망 분리/NAT 구간이 있으면 사내 TURN(coturn 등)을 지정:
  // [{ "urls": "turn:10.0.0.5:3478", "username": "u", "credential": "p" }]
  iceServers: [],
  defaultChannels: [
    { name: '일반', topic: '전사 공지 및 일반 대화' },
    { name: '잡담', topic: '자유로운 이야기' },
  ],
  org: {
    defaultPassword: 'Welcome1!',
    syncFile: null,
    syncUrl: null,
    syncIntervalMinutes: 60,
    deactivateMissing: false,
  },
  trustProxy: false,
  // AD/LDAP 로그인 및 조직도 연동 (README 참고)
  ldap: {
    enabled: false,
    url: 'ldaps://dc01.corp.local:636',   // 여러 대면 배열: ["ldaps://dc01...", "ldaps://dc02..."]
    startTLS: false,
    tls: { caFile: null, rejectUnauthorized: true },
    bindDN: '',                            // 서비스 계정 DN 또는 svc@corp.local
    bindPassword: '',                      // 환경 변수 LDAP_BIND_PASSWORD 권장
    searchBase: '',                        // 예: DC=corp,DC=local
    searchFilter: '(&(objectCategory=person)(objectClass=user)(sAMAccountName={{username}}))',
    userDNTemplate: '',                    // 서비스 계정 없이 직접 바인드할 때: "{{username}}@corp.local"
    attributes: {
      username: 'sAMAccountName', name: 'displayName', email: 'mail', title: 'title',
      department: 'department', phone: 'mobile', ext: 'telephoneNumber', empNo: 'employeeID',
    },
    requiredGroup: '',                     // 이 그룹 구성원만 로그인 허용 (그룹 DN)
    adminGroup: '',                        // 이 그룹 구성원은 메신저 관리자
    nestedGroups: true,                    // AD 중첩 그룹 확인 (OpenLDAP은 false)
    groupMemberAttribute: 'member',
    autoCreate: true,                      // 처음 로그인한 AD 사용자를 자동 등록
    syncProfile: true,                     // 로그인 시 이름/직급/연락처를 AD 값으로 갱신
    localUsers: ['admin'],                 // AD 대신 메신저 자체 비밀번호로 로그인하는 계정
    loginHint: '',                         // 로그인 화면 안내 문구
    timeoutMs: 8000,
    syncOrg: false,                        // AD에서 조직도 주기 동기화
    syncIntervalMinutes: 60,
    syncBase: '',
    syncFilter: '(&(objectCategory=person)(objectClass=user))',
    deptSource: 'attribute',               // attribute: department 속성 / ou: OU 경로
    ignoreOUs: [],
    deactivateMissing: false,
  },
  // Windows 자동 로그인 (Kerberos/SPNEGO)
  sso: {
    enabled: false,
    keytab: 'certs/messenger.keytab',      // ktpass로 만든 서비스 keytab
    servicePrincipal: '',                  // 예: HTTP/messenger.corp.local (비우면 keytab의 모든 주체 허용)
    allowedRealms: [],                     // 허용 영역(도메인). 비우면 서비스와 같은 영역만
    autoLogin: true,                       // 로그인 화면에서 자동 시도
    clockSkewSeconds: 300,
  },
};

function merge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const k of Object.keys(b)) {
    out[k] = a && typeof a[k] === 'object' && !Array.isArray(a[k]) && a[k] !== null ? merge(a[k], b[k]) : b[k];
  }
  return out;
}

const file = process.env.MESSENGER_CONFIG || path.join(ROOT, 'config.json');
let fromFile = {};
if (fs.existsSync(file)) {
  fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
}
const config = merge(defaults, fromFile);

if (process.env.PORT) config.port = Number(process.env.PORT);
if (process.env.HOST) config.host = process.env.HOST;
if (process.env.DATA_DIR) config.dataDir = process.env.DATA_DIR;

const abs = (p) => (p ? (path.isAbsolute(p) ? p : path.join(ROOT, p)) : p);
config.root = ROOT;
config.dataDir = abs(config.dataDir);
config.https.key = abs(config.https.key);
config.https.cert = abs(config.https.cert);
config.org.syncFile = abs(config.org.syncFile);
config.sso.keytab = abs(process.env.MESSENGER_KEYTAB || config.sso.keytab);
if (config.ldap.tls?.caFile) config.ldap.tls.caFile = [].concat(config.ldap.tls.caFile).map(abs);
config.uploadDir = path.join(config.dataDir, 'uploads');

module.exports = config;
