# 사내 메신저 (폐쇄망 전용)

인터넷이 차단된 **폐쇄망(내부망)** 에서 설치·운영할 수 있는 Slack 스타일 사내 메신저입니다.

- **외부 의존성 0개**: `npm install`이 필요 없습니다. Node.js만 있으면 폴더를 복사해 바로 실행됩니다.
- **CDN/외부 리소스 미사용**: 폰트·아이콘·스크립트 모두 내장되어 있어 인터넷 연결 없이 동작합니다.
- **데이터는 모두 사내 서버에 저장**: SQLite 파일(`data/messenger.db`)과 업로드 폴더(`data/uploads/`) 두 가지만 백업하면 됩니다.

## 주요 기능

| 구분 | 기능 |
|---|---|
| 메시지 | 채널(공개/비공개), 1:1 DM, 그룹 DM, 나에게 메모, 스레드 답글, 이모지 반응, 메시지 수정/삭제, 인용 답장, `@멘션`·`@channel`, 서식(굵게·기울임·취소선·코드·코드 블록·인용), 입력 중 표시, 읽지 않은 메시지·멘션 배지, 즐겨찾기·알림 끄기, 전체 검색(메시지·파일) |
| 로그인 | **Windows 자동 로그인**(도메인 PC에서 입력 없이 바로 로그인, Kerberos), **AD/LDAP 연동**(Windows 계정으로 로그인, 그룹으로 사용 권한·관리자 지정, 첫 로그인 시 자동 등록), 메신저 자체 계정(관리자용) 병행 |
| 조직도 | 인사 데이터(CSV/JSON) 또는 **AD에서 자동 동기화**, 부서 트리, 부서별 접속 인원, 임직원 검색(이름·부서·직급·내선), 프로필(연락처·사번·내선) |
| 상태 | 접속/자리 비움/방해 금지/오프라인 실시간 표시, 10분 무활동 시 자동 자리 비움, 상태 메시지(회의 중·외근 중 등), 마지막 접속 시각 |
| 파일 | 드래그 앤 드롭·붙여넣기·파일 선택 업로드(기본 최대 500MB), 진행률 표시, 이미지 미리보기/확대, 동영상·음성 재생, 채널별 파일 목록 |
| 화면 캡처 | 화면/창 캡처 → 영역 자르기·펜·사각형·텍스트·**모자이크(민감정보 가리기)** 편집 → 바로 첨부/클립보드 복사/저장. `Win+Shift+S` 캡처 후 `Ctrl+V` 붙여넣기도 지원 |
| 음성/화상 통화 | 1:1 및 그룹 통화(DM·채널), 수신 벨소리/알림, 화면 공유, 음소거·카메라 전환, 말하는 사람 표시, 장치(마이크·카메라·스피커) 선택, 통화 기록(통화 시간·부재중·거절) |
| 알림 | 데스크톱 알림(DM·멘션·내 스레드 답글), 알림음, 탭 제목 배지 |
| 관리 | 조직도 일괄 가져오기, 퇴사자 비활성화, 비밀번호 초기화, 관리자 지정, 사용 현황 |
| 단축키 | `Ctrl+K` 빠른 이동, `Alt+↑/↓` 대화방 이동, `↑` 마지막 메시지 편집, `Esc` 패널 닫기, `Ctrl+B/I` 서식 |

## 요구 사항

- **서버**: Node.js **22.13 이상** (24 LTS 권장). Windows/Linux 모두 가능. 내장 `node:sqlite`를 사용합니다.
- **클라이언트**: Chrome, Edge(Chromium), Whale, Firefox 최신 버전
- **HTTPS 필수(통화·화면 캡처·알림)**: 브라우저 보안 정책상 마이크/카메라/화면 캡처/알림은 HTTPS에서만 동작합니다. 아래 [HTTPS 설정](#https-설정) 참고.

## 폐쇄망 설치 절차

1. 인터넷이 되는 PC에서 Node.js 설치 파일(예: `node-v24.x-x64.msi` 또는 `node-v24.x-linux-x64.tar.xz`)과 이 `messenger` 폴더를 USB 등 반입 매체에 복사합니다.
2. 내부망 서버에 Node.js를 설치하고 `messenger` 폴더를 원하는 위치에 둡니다.
3. 실행:
   ```sh
   cd messenger
   npm start          # 또는: node --disable-warning=ExperimentalWarning server/index.js
   ```
4. 콘솔에 출력되는 **최초 관리자 계정(admin / 임시 비밀번호)** 으로 로그인한 뒤 비밀번호를 변경합니다.
   - 시작 시 `ADMIN_PASSWORD=원하는비번 npm start`로 최초 비밀번호를 지정할 수도 있습니다.
5. 관리자 메뉴(왼쪽 ⚙️ 관리) → **조직도 가져오기**로 임직원을 등록합니다.

> 처음 사용해 보려면 `npm run import-org -- sample/org.sample.json` 으로 예시 조직(23명)을 넣어볼 수 있습니다. 예시 사용자의 초기 비밀번호는 `Welcome1!` 이며 첫 로그인 시 변경해야 합니다.

## 설정 (`config.json`)

`config.example.json`을 `config.json`으로 복사해 수정합니다. 설정 파일이 없으면 기본값(HTTP 8080 포트)으로 실행됩니다.

| 항목 | 설명 | 기본값 |
|---|---|---|
| `host`, `port` | 수신 주소/포트 | `0.0.0.0`, `8080` |
| `https.enabled`, `https.key`, `https.cert` | HTTPS 사용 여부와 인증서 경로 | `false` |
| `https.redirectHttpPort` | 이 포트로 들어온 HTTP 요청을 HTTPS로 리다이렉트 | `null` |
| `workspaceName` | 화면에 표시될 메신저 이름 | `사내 메신저` |
| `maxUploadMB` | 파일 하나의 최대 크기(MB) | `500` |
| `sessionDays` | 로그인 유지 기간(일) | `30` |
| `iceServers` | 통화용 TURN/STUN 서버 (아래 참고) | `[]` |
| `defaultChannels` | 모든 사용자가 자동 가입되는 기본 채널 | 일반, 잡담 |
| `org.defaultPassword` | 조직도로 신규 생성되는 사용자의 초기 비밀번호 | `Welcome1!` |
| `org.syncFile` / `org.syncUrl` | 인사 데이터 자동 동기화 파일 경로 / 사내 URL | `null` |
| `org.syncIntervalMinutes` | URL 동기화 주기(분) | `60` |
| `org.deactivateMissing` | 동기화 시 목록에 없는 사용자 비활성화(퇴사 처리) | `false` |
| `trustProxy` | 리버스 프록시(Nginx 등) 뒤에서 실행 시 `true` | `false` |

환경 변수 `PORT`, `HOST`, `DATA_DIR`, `MESSENGER_CONFIG`(설정 파일 경로)로도 덮어쓸 수 있습니다.

## HTTPS 설정

통화·화면 캡처·데스크톱 알림을 쓰려면 HTTPS가 필요합니다.

**방법 A — 사내 CA 인증서가 있는 경우**: 발급받은 인증서/키를 `certs/server.crt`, `certs/server.key`에 두고 `config.json`에서 `"https": { "enabled": true }`로 설정합니다.

**방법 B — 자체 CA 생성(OpenSSL 필요)**:
```sh
sh scripts/gen-cert.sh 10.10.1.20 messenger.corp.local   # 서버 IP와 도메인
```
- `certs/server.crt`, `certs/server.key`(서버용)와 `certs/ca.crt`(배포용 루트 인증서)가 생성됩니다.
- `certs/ca.crt`를 사내 PC의 **신뢰할 수 있는 루트 인증 기관**에 배포(AD 그룹 정책 등)하면 경고 없이 접속됩니다.

**임시 방법(테스트용)**: Chrome/Edge 실행 옵션 `--unsafely-treat-insecure-origin-as-secure=http://10.10.1.20:8080` 을 GPO로 배포하면 HTTP에서도 통화가 됩니다. 운영 환경에서는 HTTPS를 권장합니다.

## 음성/화상 통화 네트워크

- 통화는 **WebRTC P2P(메시) 방식**으로 PC 간 직접 연결되며, 서버는 연결 정보(시그널링)만 중계합니다. 영상이 서버를 거치지 않으므로 서버 부하가 적습니다.
- 같은 내부망에서 PC끼리 통신이 가능하면 **추가 설정이 필요 없습니다**(`iceServers: []`).
- 망 분리/방화벽으로 PC 간 직접 통신이 막혀 있으면 사내 TURN 서버(예: coturn)를 두고 설정하세요.
  ```json
  "iceServers": [{ "urls": "turn:10.10.1.30:3478", "username": "messenger", "credential": "비밀번호" }]
  ```
- 방화벽: PC 간 UDP(임의 포트) 허용 또는 TURN 서버 3478 포트 허용이 필요합니다.
- 메시 방식 특성상 그룹 영상 통화는 **6~8명 이하**를 권장합니다(음성만은 더 많이 가능).

## 조직도(인사 시스템) 연동

**CSV 형식**(엑셀에서 저장 가능. 관리자 화면에서 파일을 선택하면 UTF-8/CP949(EUC-KR) 모두 인식, 명령줄 가져오기는 UTF-8):
```csv
아이디,이름,부서,직급,이메일,휴대폰,내선,사번
kim.cs,김철수,경영지원본부/인사팀,팀장,kim.cs@corp.local,010-1234-5678,1201,20150001
```
- `부서`는 `본부/팀/파트`처럼 `/`로 구분하면 부서 트리가 자동 생성됩니다.
- 영문 헤더(`username,name,department,title,email,phone,ext,emp_no`)도 인식합니다.
- `아이디(username)`를 기준으로 기존 사용자 정보를 갱신합니다. 아이디는 영문/숫자/`._-` 만 가능합니다.

**JSON 형식**: 부서 코드가 있는 경우 `sample/org.sample.json` 참고 (`departments[].id/name/parentId`, `users[].deptId`).

**반영 방법**
1. 관리자 화면 → 조직도 가져오기 (파일 선택 또는 붙여넣기)
2. 명령줄: `npm run import-org -- 인사데이터.csv [--deactivate-missing]`
3. 자동 동기화: `config.json`의 `org.syncFile`(파일 변경 감지) 또는 `org.syncUrl`(사내 HR API가 CSV/JSON을 반환하면 주기적으로 가져옴)

## AD/LDAP 로그인 연동

`config.json`에 `ldap` 항목을 추가하고 서버를 재시작하면 임직원이 **Windows 로그인 계정(AD)** 으로 메신저에 로그인합니다. 외부 라이브러리 없이 동작하며 Active Directory와 OpenLDAP 모두 지원합니다.

```json
"ldap": {
  "enabled": true,
  "url": ["ldaps://dc01.corp.local:636", "ldaps://dc02.corp.local:636"],
  "tls": { "caFile": "certs/corp-root-ca.pem" },
  "bindDN": "CN=svc-messenger,OU=Service,DC=corp,DC=local",
  "searchBase": "DC=corp,DC=local",
  "requiredGroup": "CN=Messenger-Users,OU=Groups,DC=corp,DC=local",
  "adminGroup": "CN=Messenger-Admins,OU=Groups,DC=corp,DC=local",
  "localUsers": ["admin"],
  "loginHint": "Windows 로그인 계정으로 로그인하세요."
}
```

| 항목 | 설명 |
|---|---|
| `url` | 도메인 컨트롤러 주소. 배열로 여러 대를 적으면 앞 서버가 응답하지 않을 때 다음 서버로 넘어갑니다. `ldaps://`(636) 권장, `ldap://` + `"startTLS": true` 도 가능 |
| `tls.caFile` | 사내 루트 CA 인증서(PEM). DC 인증서를 이 CA로 검증합니다. **`rejectUnauthorized: false`(검증 끄기)는 테스트용으로만** 사용하세요 |
| `bindDN` / `bindPassword` | 사용자 검색용 서비스 계정(읽기 권한만 필요). 비밀번호는 파일 대신 **환경 변수 `LDAP_BIND_PASSWORD`** 로 주는 것을 권장 |
| `searchBase` / `searchFilter` | 사용자 검색 위치와 조건. 기본 필터는 AD용 `sAMAccountName={{username}}` (입력값은 자동 이스케이프) |
| `userDNTemplate` | 서비스 계정 없이 운영할 때 사용자 계정으로 바로 바인드 (예: `"{{username}}@corp.local"`) |
| `attributes` | 메신저 정보 ↔ AD 속성 매핑 (기본: `sAMAccountName, displayName, mail, title, department, mobile, telephoneNumber, employeeID`) |
| `requiredGroup` | 이 그룹 구성원만 로그인 허용. 비우면 검색되는 모든 사용자 허용 |
| `adminGroup` | 이 그룹 구성원은 로그인할 때마다 메신저 관리자로 지정(빠지면 해제) |
| `nestedGroups` | AD 중첩 그룹(그룹 안의 그룹)까지 확인. OpenLDAP은 `false` |
| `autoCreate` / `syncProfile` | 처음 로그인한 사용자 자동 등록 / 로그인 시 이름·직급·연락처를 AD 값으로 갱신 |
| `localUsers` | AD 대신 **메신저 자체 비밀번호**로 로그인하는 계정. AD 장애 시에도 관리자가 접속할 수 있도록 `admin`은 남겨 두세요 |

동작 방식
- 아이디는 `hong.gd`, `CORP\hong.gd`, `hong.gd@corp.local` 모두 같은 계정으로 인식합니다(대소문자 무시).
- AD 계정은 메신저에 비밀번호를 저장하지 않으며, 비밀번호 변경/초기화 메뉴도 표시하지 않습니다(Windows에서 변경).
- 잠긴 계정·비활성 계정·만료된 비밀번호·권한 그룹 미포함은 각각 구분된 안내 문구로 표시됩니다.
- `localUsers`에 없는 계정은 AD로만 인증하므로, 기존에 CSV로 가져와 기본 비밀번호를 쓰던 계정도 AD 비밀번호로만 로그인할 수 있습니다.
- AD 서버에 연결할 수 없으면 "사내 인증 서버(AD)에 연결할 수 없습니다"(503)가 표시되고, `localUsers` 계정은 계속 로그인됩니다.

**AD에서 조직도 자동 동기화**: `"syncOrg": true` 로 설정하면 `syncIntervalMinutes`(기본 60분)마다 AD 사용자 목록으로 조직도를 갱신합니다(`requiredGroup`이 있으면 그 구성원만). 부서는 `department` 속성(`"deptSource": "attribute"`) 또는 OU 경로(`"deptSource": "ou"`, 예: `OU=플랫폼팀,OU=개발본부` → `개발본부/플랫폼팀`, 불필요한 OU는 `ignoreOUs`로 제외)에서 가져옵니다. `deactivateMissing: true`면 AD에서 사라지거나 비활성화된 계정을 메신저에서도 비활성화합니다.

**연결 진단**: 관리자 화면 → *AD/LDAP 연동* 탭에서 서버 연결, 서비스 계정 바인드, 사용자 검색 결과와 가져온 정보, 그룹 포함 여부, 실제 비밀번호 인증까지 단계별로 확인하고, 조직도를 즉시 동기화할 수 있습니다.

## Windows 자동 로그인 (Kerberos SSO)

도메인에 가입된 PC에서 메신저 주소를 열면 **아이디·비밀번호 입력 없이** 바로 로그인됩니다. 브라우저가 Windows 로그인 때 받은 Kerberos 티켓을 보내고, 서버는 keytab으로 티켓을 직접 검증합니다(외부 라이브러리 없음, AES256/AES128 및 RC4 지원). 자동 로그인이 안 되는 PC(도메인 밖, 개인 PC 등)에서는 평소처럼 로그인 화면이 나오고, 로그인 화면의 **"Windows 계정으로 로그인"** 버튼으로 다시 시도할 수 있습니다.

**1. AD 준비 (도메인 관리자, 한 번만)**

```bat
:: ① 서비스 계정 생성 (예: svc-messenger-http). 계정 속성 → "이 계정은 Kerberos AES 256비트 암호화를 지원합니다" 체크
:: ② 메신저 접속 주소로 SPN 등록 (사용자가 브라우저에 입력하는 이름과 정확히 같아야 함)
setspn -S HTTP/messenger.corp.local CORP\svc-messenger-http

:: ③ keytab 생성 → 메신저 서버의 certs/messenger.keytab 으로 복사 (이 파일은 비밀번호와 같으므로 권한 600 으로 보관)
ktpass -princ HTTP/messenger.corp.local@CORP.LOCAL -mapuser CORP\svc-messenger-http ^
       -crypto AES256-SHA1 -ptype KRB5_NT_PRINCIPAL -pass * -out messenger.keytab
```
- `ktpass -pass` 는 계정 비밀번호를 새로 설정합니다. LDAP 검색용 서비스 계정(`ldap.bindDN`)과 **다른 계정**을 쓰는 것을 권장합니다.
- 이 계정의 비밀번호를 바꾸면 keytab을 다시 만들어야 합니다(관리자 화면에 "복호화 실패 … keytab 재발급 필요"가 표시됨).
- DNS는 CNAME 대신 **A 레코드**로 등록하세요(Windows 브라우저는 CNAME의 실제 이름으로 SPN을 찾습니다).

**2. 브라우저 설정 (그룹 정책으로 배포)**
- **Edge·Chrome**: 인터넷 옵션의 *로컬 인트라넷* 영역에 `https://messenger.corp.local` 추가 (GPO: 사이트 영역 할당 목록, 값 `1`), 또는 정책 `AuthServerAllowlist` = `messenger.corp.local`
- **Firefox**: `network.negotiate-auth.trusted-uris` = `messenger.corp.local`
- 반드시 **이름(FQDN)으로 접속**해야 합니다. IP 주소로 접속하면 Kerberos가 동작하지 않습니다(NTLM은 보안상 지원하지 않음).

**3. 메신저 서버 설정**

```json
"sso": {
  "enabled": true,
  "keytab": "certs/messenger.keytab",
  "servicePrincipal": "HTTP/messenger.corp.local",
  "allowedRealms": ["CORP.LOCAL"],
  "autoLogin": true
}
```
| 항목 | 설명 |
|---|---|
| `keytab` | `ktpass`로 만든 keytab 경로(환경 변수 `MESSENGER_KEYTAB`로도 지정 가능). 파일을 바꾸면 재시작 없이 반영 |
| `servicePrincipal` | 받아들일 SPN. 비우면 keytab에 있는 모든 서비스 주체 허용 |
| `allowedRealms` | 로그인을 허용할 도메인(영역). 비우면 서비스와 같은 도메인만. 신뢰 관계의 다른 도메인 사용자도 받으려면 추가 |
| `autoLogin` | 로그인 화면을 열 때 자동으로 시도. `false`면 버튼을 눌렀을 때만 |
| `clockSkewSeconds` | PC·서버 간 허용 시간 차이(기본 300초). **메신저 서버의 시간을 DC와 NTP로 동기화**하세요 |

동작 방식
- `ldap.enabled`가 켜져 있으면 AD에서 이름·부서·허용 그룹·관리자 그룹을 확인합니다(서비스 계정 `ldap.bindDN` 필요). 처음 들어온 사용자는 자동 등록됩니다.
- LDAP 없이 쓰면 조직도(CSV)에 등록된 같은 아이디의 계정으로 로그인합니다. 초기 비밀번호를 바꾸지 않은 계정은 Windows 자동 로그인을 처음 사용할 때 **초기 비밀번호가 폐기**되고 Windows 로그인 전용 계정이 됩니다(관리자가 비밀번호를 초기화하면 다시 비밀번호 로그인 가능).
- `ldap.localUsers`(기본 `admin`) 계정은 Windows 자동 로그인으로 들어올 수 없습니다.
- 로그아웃하면 그 창(탭)에서는 자동 로그인을 다시 시도하지 않습니다(다른 계정으로 로그인 가능).
- 같은 티켓의 재사용(재전송 공격)은 차단되며, 브라우저가 요청하면 상호 인증 응답도 보냅니다.

**문제 해결**: 관리자 화면 → *AD·Windows 로그인* 탭에서 keytab의 서비스 주체·암호화 방식과 최근 자동 로그인 성공/실패 기록(사유 포함)을 확인할 수 있습니다.

| 기록된 사유 | 조치 |
|---|---|
| 브라우저가 Kerberos 대신 NTLM을 보냈습니다 | SPN 등록(`setspn -Q HTTP/messenger.corp.local`), IP가 아닌 이름으로 접속했는지, 인트라넷 영역 설정 확인 |
| keytab에 HTTP/… 키가 없습니다 | 접속 주소와 SPN/keytab의 이름이 같은지 확인 |
| 복호화 실패 / 암호화 방식의 키가 없습니다 | 서비스 계정 비밀번호 변경 후 keytab 재생성, AES 지원 체크 후 `ktpass` 재실행 |
| 시간이 … 차이 납니다 | 메신저 서버 시간 동기화 |

## 운영

- **백업**: 서버를 잠시 멈추거나 그대로 `data/` 폴더 전체를 복사하면 됩니다.
- **관리자 비밀번호 분실**: 서버에서 `npm run reset-password -- admin` 실행 → 임시 비밀번호 출력
- **서비스 등록**
  - Linux(systemd): `ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning /opt/messenger/server/index.js`, `WorkingDirectory=/opt/messenger`, `Restart=always`
  - Windows: NSSM 등으로 `node.exe` 를 같은 인자로 서비스 등록
- **포트 443 사용**: Linux에서는 `setcap 'cap_net_bind_service=+ep' $(which node)` 또는 리버스 프록시 사용
- **테스트**: `npm test` (서버를 임시 폴더로 띄워 로그인·메시지·파일·채널·통화 시그널링 등 30개 시나리오 검증 + slapd가 설치된 경우 임시 OpenLDAP으로 AD/LDAP 연동 18개 시나리오 + MIT Kerberos가 설치된 경우 임시 KDC의 실제 티켓으로 Windows 자동 로그인 24개 시나리오 검증. `npm run test:ldap`, `npm run test:sso`로 따로 실행 가능)

## 보안

- AD 연동 시 비밀번호는 DC에 바로 확인하며 메신저에 저장하지 않습니다. LDAP 검색값은 이스케이프 처리(인젝션 방지)하고, 빈 비밀번호(익명 바인드 우회)는 거부합니다.
- 비밀번호는 scrypt 해시로 저장하며, 세션 토큰도 해시로만 저장합니다.
- 로그인 10회 실패 시 5분간 잠금, 비밀번호 정책(8자 이상·2종류 이상 조합), 초기 비밀번호 강제 변경
- CSRF 방지(커스텀 헤더 + SameSite=Strict 쿠키), 웹소켓 Origin 검사, CSP 헤더
- 메시지는 HTML 이스케이프 후 제한된 서식만 렌더링(XSS 방지)
- 파일은 대화방 멤버만 내려받을 수 있으며, 실행 가능한 형식은 항상 다운로드로만 제공
- 계정 비활성화 시 즉시 모든 세션·접속 종료

## 구조

```
messenger/
├─ server/
│  ├─ index.js   HTTP(S) 서버, REST API, 파일 업로드/다운로드
│  ├─ hub.js     실시간 처리(메시지, 접속 상태, 채널, 통화 시그널링)
│  ├─ ws.js      WebSocket 프로토콜 구현(외부 라이브러리 없음)
│  ├─ db.js      SQLite 스키마
│  ├─ org.js     조직도 가져오기/동기화
│  ├─ ldap.js    LDAP 클라이언트(LDAPv3/BER 직접 구현)와 AD 인증·조직도 조회
│  ├─ kerberos.js Windows 자동 로그인(SPNEGO/Kerberos 티켓 검증, keytab)
│  ├─ auth.js    비밀번호/세션
│  ├─ model.js   데이터 직렬화·권한 확인
│  └─ init.js    기본 채널/관리자 생성
├─ public/       웹 클라이언트 (HTML/CSS/순수 JS 모듈)
├─ scripts/      조직도 가져오기, 비밀번호 초기화, 인증서 생성
├─ sample/       예시 조직도
└─ test/         통합 테스트
```

## 알려진 제한 / 확장 아이디어

- Windows 자동 로그인은 Kerberos만 지원합니다(NTLM 미지원). 도메인 밖 PC는 아이디/비밀번호로 로그인합니다.
- 대규모 그룹 통화(10명 이상)가 필요하면 SFU(미디어 서버) 도입이 필요합니다.
- 메시지 보관 기간 정책, 감사 로그 내보내기, 모바일 앱은 포함되어 있지 않습니다.
