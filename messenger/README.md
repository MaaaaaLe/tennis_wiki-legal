# 사내 메신저 (폐쇄망 전용)

인터넷이 차단된 **폐쇄망(내부망)** 에서 설치·운영할 수 있는 Slack 스타일 사내 메신저입니다.

- **외부 의존성 0개**: `npm install`이 필요 없습니다. Node.js만 있으면 폴더를 복사해 바로 실행됩니다.
- **CDN/외부 리소스 미사용**: 폰트·아이콘·스크립트 모두 내장되어 있어 인터넷 연결 없이 동작합니다.
- **데이터는 모두 사내 서버에 저장**: SQLite 파일(`data/messenger.db`)과 업로드 폴더(`data/uploads/`) 두 가지만 백업하면 됩니다.

## 주요 기능

| 구분 | 기능 |
|---|---|
| 메시지 | 채널(공개/비공개), 1:1 DM, 그룹 DM, 나에게 메모, 스레드 답글, 이모지 반응, 메시지 수정/삭제, 인용 답장, `@멘션`·`@channel`, 서식(굵게·기울임·취소선·코드·코드 블록·인용), 입력 중 표시, 읽지 않은 메시지·멘션 배지, 즐겨찾기·알림 끄기, 전체 검색(메시지·파일) |
| 조직도 | 인사 데이터(CSV/JSON) 연동, 부서 트리, 부서별 접속 인원, 임직원 검색(이름·부서·직급·내선), 프로필(연락처·사번·내선) |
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

## 운영

- **백업**: 서버를 잠시 멈추거나 그대로 `data/` 폴더 전체를 복사하면 됩니다.
- **관리자 비밀번호 분실**: 서버에서 `npm run reset-password -- admin` 실행 → 임시 비밀번호 출력
- **서비스 등록**
  - Linux(systemd): `ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning /opt/messenger/server/index.js`, `WorkingDirectory=/opt/messenger`, `Restart=always`
  - Windows: NSSM 등으로 `node.exe` 를 같은 인자로 서비스 등록
- **포트 443 사용**: Linux에서는 `setcap 'cap_net_bind_service=+ep' $(which node)` 또는 리버스 프록시 사용
- **테스트**: `npm test` (서버를 임시 폴더로 띄워 로그인·메시지·파일·채널·통화 시그널링 등 30개 시나리오 검증)

## 보안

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
│  ├─ auth.js    비밀번호/세션
│  ├─ model.js   데이터 직렬화·권한 확인
│  └─ init.js    기본 채널/관리자 생성
├─ public/       웹 클라이언트 (HTML/CSS/순수 JS 모듈)
├─ scripts/      조직도 가져오기, 비밀번호 초기화, 인증서 생성
├─ sample/       예시 조직도
└─ test/         통합 테스트
```

## 알려진 제한 / 확장 아이디어

- 로그인은 메신저 자체 계정을 사용합니다. AD/LDAP 연동이 필요하면 `server/index.js`의 `/api/login` 처리부에 사내 인증 연동을 추가하세요.
- 대규모 그룹 통화(10명 이상)가 필요하면 SFU(미디어 서버) 도입이 필요합니다.
- 메시지 보관 기간 정책, 감사 로그 내보내기, 모바일 앱은 포함되어 있지 않습니다.
