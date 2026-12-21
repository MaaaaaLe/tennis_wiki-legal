'use strict';
// 서버 통합 테스트: 실제 서버를 임시 데이터 폴더로 띄우고 REST/WebSocket 흐름을 검증
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-test-'));

let server;
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✔ ${name}`); } catch (e) { console.error(`  ✘ ${name}\n`, e); throw e; }
};

class Client {
  constructor(name) { this.name = name; this.cookie = ''; this.events = []; this.waiters = []; this.rid = 0; this.pending = new Map(); }
  async req(p, { method = 'GET', body, raw, headers = {} } = {}) {
    const res = await fetch(BASE + p, {
      method,
      headers: { 'X-Requested-With': 'messenger', cookie: this.cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  async login(username, password) {
    const r = await this.req('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(r.status, 200, `${username} 로그인 실패: ${JSON.stringify(r.data)}`);
    this.boot = (await this.req('/api/bootstrap')).data;
    this.me = this.boot.me;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: this.cookie } });
      this.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'ack') {
          const p = this.pending.get(m.rid);
          this.pending.delete(m.rid);
          return m.ok ? p.resolve(m.data) : p.reject(new Error(m.error));
        }
        this.events.push(m);
        for (const w of [...this.waiters]) if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(m); }
      };
      this.ws.onerror = reject;
      this.wait((m) => m.t === 'hello').then(resolve);
    });
  }
  send(t, data = {}) { this.ws.send(JSON.stringify({ t, ...data })); }
  request(t, data = {}) {
    const rid = ++this.rid;
    return new Promise((resolve, reject) => { this.pending.set(rid, { resolve, reject }); this.send(t, { ...data, rid }); });
  }
  wait(pred, ms = 4000) {
    const found = this.events.find(pred);
    if (found) { this.events.splice(this.events.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      this.waiters.push(w);
      setTimeout(() => { if (this.waiters.includes(w)) { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error(`${this.name}: 이벤트 대기 시간 초과`)); } }, ms);
    });
  }
  clear() { this.events = []; }
}

async function main() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, ADMIN_PASSWORD: 'AdminPass1!', MESSENGER_CONFIG: path.join(DATA, 'none.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 50 && !log.includes('실행 중'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(log.includes('실행 중'), `서버 시작 실패:\n${log}`);

  const admin = new Client('admin');
  const kim = new Client('kim');
  const lee = new Client('lee');
  const han = new Client('han');

  console.log('인증/조직도');
  await step('잘못된 비밀번호 거부', async () => {
    const r = await admin.req('/api/login', { method: 'POST', body: { username: 'admin', password: 'nope' } });
    assert.equal(r.status, 401);
  });
  await step('CSRF 헤더 없는 요청 거부', async () => {
    const r = await fetch(`${BASE}/api/login`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 403);
  });
  await step('관리자 로그인 + 첫 로그인 비밀번호 변경 요구', async () => {
    await admin.login('admin', 'AdminPass1!');
    assert.equal(admin.me.mustChange, true);
    assert.equal(admin.me.isAdmin, true);
  });
  await step('조직도 JSON 가져오기', async () => {
    const text = fs.readFileSync(path.join(__dirname, '../sample/org.sample.json'), 'utf8');
    const r = await admin.req('/api/admin/import', { method: 'POST', body: { text } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.created, 23);
    assert.equal(r.data.summary.departments, 13);
  });
  await step('조직도 CSV(부서 경로) 가져오기 - 기존 사용자 갱신', async () => {
    const text = 'username,name,department,title\nkim.cs,김철수,경영지원본부/인사팀,부장\nnew.user,신입사원,신규본부/신규팀,사원\n';
    const r = await admin.req('/api/admin/import', { method: 'POST', body: { text } });
    assert.equal(r.data.summary.updated, 1);
    assert.equal(r.data.summary.created, 1);
    const d = (await admin.req('/api/directory')).data;
    const nu = d.users.find((u) => u.username === 'new.user');
    const dept = d.departments.find((x) => x.id === nu.deptId);
    assert.equal(dept.name, '신규팀');
    assert.equal(d.departments.find((x) => x.id === dept.parentId).name, '신규본부');
  });
  await step('일반 사용자는 관리자 API 접근 불가', async () => {
    await kim.login('kim.cs', 'Welcome1!');
    const r = await kim.req('/api/admin/stats');
    assert.equal(r.status, 403);
  });
  await step('비밀번호 변경 (정책 검사)', async () => {
    let r = await kim.req('/api/me/password', { method: 'POST', body: { current: 'Welcome1!', next: 'short' } });
    assert.equal(r.status, 400);
    r = await kim.req('/api/me/password', { method: 'POST', body: { current: 'Welcome1!', next: 'NewPass123!' } });
    assert.equal(r.status, 200);
    await kim.login('kim.cs', 'NewPass123!');
    assert.equal(kim.me.mustChange, false);
  });

  console.log('실시간 메시지');
  await lee.login('lee.yh', 'Welcome1!');
  await han.login('han.jw', 'Welcome1!');
  await kim.connect();
  await lee.connect();
  await han.connect();

  await step('접속 상태(presence) 브로드캐스트', async () => {
    const leeId = lee.me.id;
    const ev = await kim.wait((m) => m.t === 'presence' && m.uid === leeId && m.p === 'online').catch(() => null);
    const hello = (await kim.req('/api/bootstrap')).data.presence;
    assert.ok(ev || hello[leeId] === 'online');
  });
  await step('자리 비움(idle) → away', async () => {
    lee.send('idle', { idle: true });
    await kim.wait((m) => m.t === 'presence' && m.uid === lee.me.id && m.p === 'away');
    lee.send('idle', { idle: false });
    await kim.wait((m) => m.t === 'presence' && m.uid === lee.me.id && m.p === 'online');
  });
  await step('방해 금지 설정', async () => {
    await lee.request('presence.set', { pref: 'dnd' });
    await kim.wait((m) => m.t === 'presence' && m.uid === lee.me.id && m.p === 'dnd');
    await lee.request('presence.set', { pref: 'auto' });
  });

  let dm;
  await step('1:1 DM 생성 및 메시지 전송/수신', async () => {
    dm = (await kim.request('conv.dm', { userIds: [lee.me.id] })).conv;
    assert.equal(dm.type, 'dm');
    const again = (await kim.request('conv.dm', { userIds: [lee.me.id] })).conv;
    assert.equal(again.id, dm.id, '같은 상대와의 DM은 재사용');
    kim.clear(); lee.clear();
    await kim.request('msg.send', { cid: dm.id, text: '안녕하세요 @lee.yh 님 *회의* 자료 공유드립니다' });
    const ev = await lee.wait((m) => m.t === 'msg.new' && m.msg.cid === dm.id);
    assert.equal(ev.msg.text, '안녕하세요 @lee.yh 님 *회의* 자료 공유드립니다');
    const b = (await lee.req('/api/bootstrap')).data.conversations.find((c) => c.id === dm.id);
    assert.equal(b.unread, 1);
    assert.equal(b.mentions, 1);
  });
  await step('DM 비멤버는 메시지 열람 불가', async () => {
    const r = await han.req(`/api/conversations/${dm.id}/messages`);
    assert.equal(r.status, 404);
    await assert.rejects(han.request('msg.send', { cid: dm.id, text: 'x' }));
  });
  await step('입력 중 표시', async () => {
    lee.send('typing', { cid: dm.id });
    const ev = await kim.wait((m) => m.t === 'typing' && m.cid === dm.id);
    assert.equal(ev.uid, lee.me.id);
  });
  let mid;
  await step('스레드 답글 / 반응 / 수정 / 삭제', async () => {
    const { msg } = await kim.request('msg.send', { cid: dm.id, text: '스레드 원글' });
    mid = msg.id;
    lee.clear();
    await lee.request('msg.send', { cid: dm.id, text: '답글입니다', parentId: mid });
    const ev = await kim.wait((m) => m.t === 'msg.new' && m.msg.parentId === mid);
    assert.equal(ev.parent.replyCount, 1);
    await lee.request('react', { id: mid, emoji: '👍' });
    const up = await kim.wait((m) => m.t === 'msg.updated' && m.msg.id === mid && m.msg.reactions.length);
    assert.deepEqual(up.msg.reactions, [{ emoji: '👍', users: [lee.me.id] }]);
    await kim.request('msg.edit', { id: mid, text: '스레드 원글 (수정)' });
    const ed = await lee.wait((m) => m.t === 'msg.updated' && m.msg.id === mid && m.msg.editedTs);
    assert.equal(ed.msg.text, '스레드 원글 (수정)');
    await assert.rejects(lee.request('msg.edit', { id: mid, text: 'hack' }), /본인/);
    const th = (await lee.req(`/api/messages/${mid}/thread`)).data;
    assert.equal(th.replies.length, 1);
    await kim.request('msg.delete', { id: mid });
    const del = await lee.wait((m) => m.t === 'msg.updated' && m.msg.id === mid && m.msg.deleted);
    assert.equal(del.msg.text, '');
  });
  await step('읽음 처리', async () => {
    const list = (await lee.req(`/api/conversations/${dm.id}/messages`)).data.messages;
    lee.send('read', { cid: dm.id, mid: list[list.length - 1].id });
    await lee.wait((m) => m.t === 'read' && m.cid === dm.id);
    const b = (await lee.req('/api/bootstrap')).data.conversations.find((c) => c.id === dm.id);
    assert.equal(b.unread, 0);
  });

  console.log('파일');
  let fileId;
  await step('파일 업로드 + 첨부 메시지', async () => {
    const content = Buffer.from('사내 보고서 내용입니다.');
    const r = await kim.req(`/api/upload?name=${encodeURIComponent('보고서 최종.txt')}`, { method: 'POST', raw: content, headers: { 'Content-Type': 'text/plain' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    fileId = r.data.file.id;
    await kim.request('msg.send', { cid: dm.id, text: '', fileIds: [fileId] });
    const ev = await lee.wait((m) => m.t === 'msg.new' && m.msg.files.length);
    assert.equal(ev.msg.files[0].name, '보고서 최종.txt');
  });
  await step('파일 다운로드 권한 (멤버 O / 비멤버 X)', async () => {
    let r = await lee.req(`/files/${fileId}/x?dl=1`);
    assert.equal(r.status, 200);
    assert.equal(r.data, '사내 보고서 내용입니다.');
    assert.match(r.headers.get('content-disposition'), /attachment/);
    r = await han.req(`/files/${fileId}/x`);
    assert.equal(r.status, 404);
  });
  await step('Range 요청 (동영상 탐색용)', async () => {
    const r = await lee.req(`/files/${fileId}/x`, { headers: { Range: 'bytes=0-2' } });
    assert.equal(r.status, 206);
    assert.match(r.headers.get('content-range'), /^bytes 0-2\//);
  });
  await step('다른 사람 파일은 첨부 불가', async () => {
    const r = await kim.req('/api/upload?name=a.txt', { method: 'POST', raw: Buffer.from('x') });
    await assert.rejects(lee.request('msg.send', { cid: dm.id, text: 'x', fileIds: [r.data.file.id] }));
  });

  console.log('채널');
  let ch;
  await step('채널 생성 / 초대 / 공개 채널 참여', async () => {
    ch = (await kim.request('conv.create', { name: '프로젝트 알파', topic: '알파 프로젝트', members: [lee.me.id] })).conv;
    assert.equal(ch.name, '프로젝트-알파');
    await assert.rejects(kim.request('conv.create', { name: '프로젝트-알파' }), /이미/);
    const ev = await lee.wait((m) => m.t === 'conv.new' && m.conv.id === ch.id);
    assert.ok(ev.conv.isMember);
    const pub = (await han.req('/api/channels')).data.channels.find((c) => c.id === ch.id);
    assert.equal(pub.joined, false);
    const preview = await han.req(`/api/conversations/${ch.id}/messages`);
    assert.equal(preview.status, 200, '공개 채널은 미리보기 가능');
    await han.request('conv.join', { cid: ch.id });
    await kim.wait((m) => m.t === 'msg.new' && m.msg.kind === 'system' && m.msg.cid === ch.id && m.msg.uid === han.me.id);
  });
  await step('비공개 채널은 비멤버에게 보이지 않음', async () => {
    const pr = (await kim.request('conv.create', { name: '인사-비밀', private: true })).conv;
    const list = (await han.req('/api/channels')).data.channels;
    assert.ok(!list.some((c) => c.id === pr.id));
    assert.equal((await han.req(`/api/conversations/${pr.id}/messages`)).status, 404);
    await assert.rejects(han.request('conv.join', { cid: pr.id }));
  });
  await step('기본 채널 자동 가입 / 나가기 불가', async () => {
    const general = lee.boot.conversations.find((c) => c.isDefault);
    assert.ok(general);
    await assert.rejects(lee.request('conv.leave', { cid: general.id }), /기본/);
  });
  await step('검색', async () => {
    await lee.request('msg.send', { cid: ch.id, text: '분기 매출 보고서 초안 올렸습니다' });
    const r = (await han.req(`/api/search?q=${encodeURIComponent('매출 보고서')}`)).data;
    assert.equal(r.messages.length, 1);
    const r2 = (await han.req(`/api/search?q=${encodeURIComponent('회의')}`)).data;
    assert.equal(r2.messages.length, 0, 'DM 내용은 비멤버 검색에 노출되지 않음');
    const r3 = (await lee.req(`/api/search?q=${encodeURIComponent('보고서')}`)).data;
    assert.equal(r3.files.length, 1);
  });
  await step('상태 메시지 설정', async () => {
    await lee.request('status.set', { text: '회의 중', emoji: '📅' });
    const ev = await kim.wait((m) => m.t === 'user.updated' && m.user.id === lee.me.id);
    assert.equal(ev.user.statusText, '회의 중');
  });

  console.log('통화 시그널링');
  await step('DM 통화 발신 → 수신 알림 → 참여 → 시그널 중계 → 종료', async () => {
    kim.clear(); lee.clear();
    const start = await kim.request('call.start', { cid: dm.id, kind: 'video' });
    assert.deepEqual(start.peers, []);
    const ring = await lee.wait((m) => m.t === 'call.ring');
    assert.equal(ring.from, kim.me.id);
    assert.equal(ring.call.kind, 'video');
    const joined = await lee.request('call.join', { callId: ring.call.id });
    assert.deepEqual(joined.peers, [kim.me.id]);
    lee.send('rtc.signal', { callId: ring.call.id, to: kim.me.id, data: { type: 'offer', sdp: 'v=0' } });
    const sig = await kim.wait((m) => m.t === 'rtc.signal');
    assert.equal(sig.from, lee.me.id);
    assert.equal(sig.data.sdp, 'v=0');
    await assert.rejects(han.request('call.join', { callId: ring.call.id }));
    const upd = await kim.wait((m) => m.t === 'msg.updated' && m.msg.kind === 'call' && m.msg.meta.status === 'ongoing');
    assert.ok(upd);
    lee.send('call.leave', { callId: ring.call.id });
    await kim.wait((m) => m.t === 'call.ended' && m.callId === ring.call.id);
    const fin = await kim.wait((m) => m.t === 'msg.updated' && m.msg.kind === 'call' && m.msg.meta.status === 'ended');
    assert.ok(fin.msg.meta.duration >= 0);
  });
  await step('통화 거절 → 거절됨 기록', async () => {
    kim.clear(); lee.clear();
    await kim.request('call.start', { cid: dm.id, kind: 'audio' });
    const ring = await lee.wait((m) => m.t === 'call.ring');
    lee.send('call.decline', { callId: ring.call.id });
    await kim.wait((m) => m.t === 'call.declined');
    const fin = await kim.wait((m) => m.t === 'msg.updated' && m.msg.kind === 'call' && m.msg.meta.status === 'declined');
    assert.ok(fin);
  });
  await step('연결 끊김 시 통화에서 자동 퇴장', async () => {
    kim.clear(); han.clear();
    const { call } = await kim.request('call.start', { cid: ch.id, kind: 'audio' });
    await han.request('call.join', { callId: call.id });
    await lee.request('call.join', { callId: call.id });
    han.ws.close();
    const u = await kim.wait((m) => m.t === 'call.update' && m.call.participants.length === 2 && m.call.participants.includes(lee.me.id));
    assert.ok(!u.call.participants.includes(han.me.id));
    lee.send('call.leave', { callId: call.id });
    kim.send('call.leave', { callId: call.id });
    await kim.wait((m) => m.t === 'call.ended');
  });

  console.log('관리자');
  await step('비밀번호 초기화 + 계정 비활성화 시 세션 종료', async () => {
    const r = await admin.req(`/api/admin/users/${lee.me.id}`, { method: 'POST', body: { resetPassword: true } });
    assert.equal(r.status, 200);
    assert.ok(r.data.password);
    assert.equal((await lee.req('/api/bootstrap')).status, 401);
    await lee.login('lee.yh', r.data.password);
    assert.equal(lee.me.mustChange, true);
    await admin.req(`/api/admin/users/${lee.me.id}`, { method: 'POST', body: { active: false } });
    assert.equal((await lee.req('/api/bootstrap')).status, 401);
    const again = await lee.req('/api/login', { method: 'POST', body: { username: 'lee.yh', password: r.data.password } });
    assert.equal(again.status, 403);
  });
  await step('현황 조회', async () => {
    const r = await admin.req('/api/admin/stats');
    assert.equal(r.status, 200);
    assert.ok(r.data.messages > 0);
  });
  await step('정적 파일 경로 조작 차단', async () => {
    const r = await fetch(`${BASE}/..%2f..%2fserver%2fconfig.js`);
    assert.notEqual(r.status, 200);
  });

  console.log(`\n${passed}개 테스트 통과`);
}

main()
  .then(() => { server.kill(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(0); })
  .catch(() => { server?.kill(); process.exit(1); });
