// 사내 메신저 클라이언트 메인
import {
  h, $, $$, fmtTime, fmtDay, sameDay, fmtDateTime, fmtShort, fmtDurationKo, fmtSize, avatar, presenceLabel,
  toast, modal, confirmDialog, menu, closeMenu, debounce, fileIcon,
} from './util.js';
import { api, upload, Socket } from './api.js';
import { renderText, isJumbo, mentionsUser } from './markdown.js';
import { emojiPicker } from './emoji.js';
import { captureAndEdit, editImage, canvasFromFile } from './capture.js';
import { createCalls, hasMediaSupport } from './call.js';
import { openAdmin } from './admin.js';
import { S, A, presenceOf, userByName, resetUserIndex, dmOthers, convTitle, deptName, mdCtx } from './state.js';
import { renderOrg, profileView } from './orgview.js';

const socket = new Socket();
let calls = null;
const E = {};   // 레이아웃 요소
const C = {};   // 채팅 화면 요소
let reconnecting = false;

// =====================================================================
// 로그인 / 부트스트랩
// =====================================================================
function renderLogin(message) {
  document.body.className = 'login-page';
  const err = h('div', { class: 'login-err' }, message || '');
  const id = h('input', { class: 'input', name: 'username', placeholder: '아이디', autocomplete: 'username', required: true });
  const pw = h('input', { class: 'input', name: 'password', type: 'password', placeholder: '비밀번호', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, '로그인');
  const form = h('form', {
    class: 'login-card',
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = '';
      try {
        await api('/api/login', { method: 'POST', body: { username: id.value.trim(), password: pw.value } });
        location.reload();
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false;
        pw.select();
      }
    },
  },
  h('div', { class: 'login-logo' }, '💬'),
  h('h1', null, document.title || '사내 메신저'),
  h('p', { class: 'muted login-hint' }, '사내 계정으로 로그인하세요.'),
  id, pw, err, btn,
  h('div', { class: 'login-sso hidden' },
    h('div', { class: 'login-or' }, '또는'),
    h('button', { class: 'btn btn-lg btn-sso', type: 'button', onclick: () => trySso(false) }, '🪟 Windows 계정으로 로그인')),
  h('p', { class: 'muted small login-foot' }, '비밀번호를 잊으셨다면 시스템 관리자에게 초기화를 요청하세요.'));
  document.body.replaceChildren(form);
  id.focus();
  // Windows 자동 로그인: 브라우저가 401 Negotiate 응답을 받으면 Kerberos 티켓을 붙여 자동 재요청
  const trySso = async (auto) => {
    const ssoBtn = form.querySelector('.btn-sso');
    ssoBtn.disabled = true;
    err.className = 'login-err login-info';
    err.textContent = 'Windows 계정 확인 중…';
    try {
      const res = await fetch('/api/sso', { method: 'POST', headers: { 'X-Requested-With': 'messenger' }, credentials: 'same-origin' });
      if (res.ok) { sessionStorage.removeItem('noSso'); location.reload(); return; }
      const data = await res.json().catch(() => ({}));
      err.className = 'login-err';
      // 자동 시도에서 브라우저가 티켓을 보내지 않은 경우(도메인 밖 PC 등)는 조용히 일반 로그인으로
      err.textContent = auto && data.code === 'challenge' ? '' : data.code === 'challenge'
        ? '이 PC/브라우저에서는 Windows 자동 로그인을 사용할 수 없습니다. 아이디/비밀번호로 로그인하세요.'
        : (data.error || 'Windows 자동 로그인에 실패했습니다.');
    } catch {
      err.className = 'login-err';
      err.textContent = auto ? '' : '서버에 연결할 수 없습니다.';
    }
    ssoBtn.disabled = false;
  };
  api('/api/login-info').then((info) => {
    if (info.sso) {
      form.querySelector('.login-sso').classList.remove('hidden');
      if (info.ssoAuto && !message && !sessionStorage.getItem('noSso')) trySso(true);
    }
    form.querySelector('h1').textContent = info.workspaceName;
    document.title = info.workspaceName;
    if (info.ldap) {
      form.querySelector('.login-hint').textContent = info.hint;
      id.placeholder = 'Windows 아이디 (예: hong.gd)';
      pw.placeholder = 'Windows 비밀번호';
      form.querySelector('.login-foot').textContent = '비밀번호 변경/분실은 Windows 계정(AD) 기준으로 처리됩니다.';
    }
  }).catch(() => {});
}

function changePassword(forced = false) {
  return new Promise((resolve) => {
    const cur = h('input', { class: 'input', type: 'password', placeholder: '현재 비밀번호', autocomplete: 'current-password' });
    const n1 = h('input', { class: 'input', type: 'password', placeholder: '새 비밀번호 (8자 이상, 2종류 이상 조합)', autocomplete: 'new-password' });
    const n2 = h('input', { class: 'input', type: 'password', placeholder: '새 비밀번호 확인', autocomplete: 'new-password' });
    const m = modal({
      title: forced ? '비밀번호 변경 필요' : '비밀번호 변경', width: 420,
      body: h('div', { class: 'stack' },
        forced ? h('p', null, '처음 로그인하셨거나 비밀번호가 초기화되었습니다. 새 비밀번호를 설정하세요.') : null, cur, n1, n2),
      actions: [
        forced ? { label: '로그아웃', onClick: async () => { sessionStorage.setItem('noSso', '1'); await api('/api/logout', { method: 'POST' }); location.reload(); } } : { label: '취소' },
        {
          label: '변경', primary: true,
          onClick: async () => {
            if (n1.value !== n2.value) throw new Error('새 비밀번호가 일치하지 않습니다.');
            await api('/api/me/password', { method: 'POST', body: { current: cur.value, next: n1.value } });
            toast('비밀번호를 변경했습니다.');
            S.me.mustChange = false;
          },
        },
      ],
      onClose: () => {
        if (forced && S.me.mustChange) { setTimeout(() => changePassword(true).then(resolve), 0); return; }
        resolve();
      },
    });
    if (forced) m.el.querySelector('.modal-head .icon-btn').remove();
  });
}

function applyBootstrap(d) {
  S.me = d.me;
  S.config = d.config;
  document.title = d.config.workspaceName;
  S.users = new Map(d.users.map((u) => [u.id, u]));
  S.depts = new Map(d.departments.map((x) => [x.id, x]));
  S.convs = new Map(d.conversations.map((c) => [c.id, c]));
  S.presence = new Map(Object.entries(d.presence).map(([k, v]) => [Number(k), v]));
  S.calls = new Map((d.calls || []).map((c) => [c.id, c]));
  resetUserIndex();
}

async function boot() {
  let d;
  try {
    d = await api('/api/bootstrap');
  } catch (e) {
    if (e.status === 401) return renderLogin();
    document.body.textContent = `서버에 연결할 수 없습니다: ${e.message}`;
    setTimeout(() => location.reload(), 5000);
    return;
  }
  applyBootstrap(d);
  if (S.me.mustChange) await changePassword(true);
  buildShell();
  calls = createCalls({ S, socket, convTitle, onChange: onCallsChanged });
  wireSocket();
  socket.connect();
  setupIdle();
  setupShortcuts();
  const start = S.convs.has(S.prefs.lastConv) ? S.prefs.lastConv : [...S.convs.values()].find((c) => c.isDefault)?.id ?? [...S.convs.keys()][0];
  if (start) openConv(start);
  else renderMain();
  if (!window.isSecureContext) {
    toast('HTTPS가 아닌 주소로 접속 중입니다. 통화/화면 캡처/알림 기능이 제한됩니다.', 'error', 8000);
  }
  // 브라우저 정책상 사용자 동작이 있어야 알림 권한을 요청할 수 있음
  if ('Notification' in window && Notification.permission === 'default') {
    addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  }
}

// =====================================================================
// 레이아웃
// =====================================================================
function buildShell() {
  document.body.className = '';
  E.topbar = h('header', { id: 'topbar' });
  E.rail = h('nav', { id: 'rail' });
  E.sidebar = h('aside', { id: 'sidebar' });
  E.main = h('main', { id: 'main' });
  E.panel = h('aside', { id: 'panel' });
  E.banner = h('div', { id: 'conn-banner', hidden: true }, '서버와 연결이 끊어졌습니다. 다시 연결하는 중…');
  E.app = h('div', { id: 'app' }, E.topbar, E.rail, E.sidebar, E.main, E.panel);
  document.body.replaceChildren(E.app, E.banner);
  renderTopbar();
  renderRail();
  renderSidebar();
  setupDropZone();
}

function renderTopbar() {
  const search = h('input', {
    id: 'search', class: 'search-input', type: 'search', placeholder: `${S.config.workspaceName} 검색 (메시지·파일)`,
    onkeydown: (e) => { if (e.key === 'Enter' && e.target.value.trim()) openSearch(e.target.value.trim()); },
  });
  const meBtn = h('button', { class: 'me-btn', title: '내 상태/설정', onclick: (e) => openUserMenu(e.currentTarget) }, avatar(S.me, 28, presenceOf(S.me.id)));
  E.topbar.replaceChildren(
    h('div', { class: 'tb-left' }, h('button', { class: 'icon-btn light', title: '빠른 이동 (Ctrl+K)', onclick: openSwitcher }, '⌘')),
    h('div', { class: 'tb-center' }, h('span', { class: 'search-icon' }, '🔍'), search),
    h('div', { class: 'tb-right' }, meBtn));
}

function renderRail() {
  const item = (view, icon, label, onClick) => h('button', {
    class: `rail-item ${S.view === view ? 'active' : ''}`, title: label, onclick: onClick,
  }, h('span', { class: 'rail-icon' }, icon), h('span', { class: 'rail-label' }, label));
  E.rail.replaceChildren(...[
    h('div', { class: 'ws-icon', title: S.config.workspaceName }, S.config.workspaceName.slice(0, 1)),
    item('chat', '🏠', '홈', () => { S.view = 'chat'; S.current ? openConv(S.current) : renderMain(); renderRail(); }),
    item('dms', '💬', 'DM', () => openNewDM()),
    item('org', '📇', '조직도', () => { S.view = 'org'; renderMain(); renderRail(); renderSidebar(); }),
    item('browse', '#', '채널', () => openChannelBrowser()),
    S.me.isAdmin ? item('admin', '⚙️', '관리', () => openAdmin(S)) : null].filter(Boolean));
}

// =====================================================================
// 사이드바
// =====================================================================
function sortedConvs() {
  const list = [...S.convs.values()].filter((c) => c.isMember && !c.hidden);
  const starred = list.filter((c) => c.starred).sort(byName);
  const channels = list.filter((c) => !c.starred && c.type !== 'dm').sort(byName);
  const dms = list.filter((c) => !c.starred && c.type === 'dm').sort((a, b) => b.lastMsgAt - a.lastMsgAt);
  return { starred, channels, dms };
}
function byName(a, b) { return convTitle(a.id).localeCompare(convTitle(b.id), 'ko'); }

function convIcon(c, size = 20) {
  if (c.type === 'channel') return h('span', { class: 'ch-icon' }, '#');
  if (c.type === 'private') return h('span', { class: 'ch-icon' }, '🔒');
  const others = dmOthers(c);
  if (others.length === 0) return avatar(S.me, size, presenceOf(S.me.id));
  if (others.length === 1) return avatar(S.users.get(others[0]), size, presenceOf(others[0]));
  return h('span', { class: 'group-count', style: { width: `${size}px`, height: `${size}px` } }, String(others.length));
}

function sidebarItem(c) {
  const active = S.view === 'chat' && S.current === c.id;
  const unread = c.unread > 0 && !c.muted;
  const badge = c.mentions > 0 ? h('span', { class: 'badge-count' }, c.mentions > 99 ? '99+' : String(c.mentions)) : null;
  const call = calls?.callForConv(c.id);
  const others = c.type === 'dm' ? dmOthers(c) : [];
  const status = others.length === 1 ? S.users.get(others[0])?.statusEmoji : '';
  return h('button', {
    class: `sb-item ${active ? 'active' : ''} ${unread ? 'unread' : ''} ${c.muted ? 'muted' : ''}`,
    dataset: { cid: c.id }, onclick: () => openConv(c.id),
    oncontextmenu: (e) => { e.preventDefault(); convMenu(e.currentTarget, c); },
  },
  convIcon(c, 20),
  h('span', { class: 'sb-name' }, c.type === 'dm' ? convTitle(c.id) : c.name, status ? h('span', { class: 'sb-status' }, ` ${status}`) : null),
  call ? h('span', { class: 'sb-call', title: '통화 진행 중' }, '🎧') : null,
  badge);
}

function section(key, title, items, addBtn) {
  const collapsed = S.prefs.collapsed?.[key];
  const toggle = () => {
    S.prefs.collapsed = { ...(S.prefs.collapsed || {}), [key]: !collapsed };
    S.savePrefs();
    renderSidebar();
  };
  return h('div', { class: 'sb-section' },
    h('div', { class: 'sb-section-head' },
      h('button', { class: 'sb-section-toggle', onclick: toggle }, h('span', { class: `chev ${collapsed ? '' : 'open'}` }), title),
      addBtn ? h('button', { class: 'sb-add', title: addBtn.title, onclick: addBtn.onClick }, '+') : null),
    collapsed ? items.filter((el) => el.classList.contains('active') || el.classList.contains('unread')) : items);
}

function renderSidebar() {
  const { starred, channels, dms } = sortedConvs();
  E.sidebar.replaceChildren(
    h('div', { class: 'sb-head' },
      h('button', { class: 'ws-name', onclick: (e) => wsMenu(e.currentTarget) }, S.config.workspaceName, h('span', { class: 'chev open' })),
      h('button', { class: 'compose-btn', title: '새 메시지', onclick: openNewDM }, '✎')),
    h('div', { class: 'sb-scroll' },
      h('button', { class: `sb-item ${S.view === 'org' ? 'active' : ''}`, onclick: () => { S.view = 'org'; renderMain(); renderRail(); renderSidebar(); } },
        h('span', { class: 'ch-icon' }, '📇'), h('span', { class: 'sb-name' }, '조직도')),
      starred.length ? section('starred', '즐겨찾기', starred.map(sidebarItem)) : null,
      section('channels', '채널', [...channels.map(sidebarItem),
        h('button', { class: 'sb-item sb-action', onclick: openChannelBrowser }, h('span', { class: 'ch-icon add' }, '+'), h('span', { class: 'sb-name' }, '채널 추가'))],
      { title: '채널 만들기', onClick: openCreateChannel }),
      section('dms', '다이렉트 메시지', [...dms.map(sidebarItem),
        h('button', { class: 'sb-item sb-action', onclick: openNewDM }, h('span', { class: 'ch-icon add' }, '+'), h('span', { class: 'sb-name' }, '동료와 대화하기'))],
      { title: '새 메시지', onClick: openNewDM })),
  );
  updateTitle();
}

function updateTitle() {
  let n = 0;
  for (const c of S.convs.values()) if (c.isMember && !c.muted) n += c.mentions || 0;
  document.title = `${n ? `(${n}) ` : ''}${S.config.workspaceName}`;
}

function wsMenu(anchor) {
  menu(anchor, [
    { icon: '#', label: '채널 둘러보기', onClick: openChannelBrowser },
    { icon: '＋', label: '채널 만들기', onClick: openCreateChannel },
    { icon: '✎', label: '새 메시지', onClick: openNewDM },
    { icon: '📇', label: '조직도', onClick: () => { S.view = 'org'; renderMain(); renderRail(); renderSidebar(); } },
    '-',
    S.me.isAdmin ? { icon: '⚙️', label: '관리자', onClick: () => openAdmin(S) } : null,
    { icon: '⎋', label: '로그아웃', onClick: logout },
  ]);
}

function convMenu(anchor, c) {
  menu(anchor, [
    { icon: c.starred ? '★' : '☆', label: c.starred ? '즐겨찾기 해제' : '즐겨찾기', onClick: () => socket.send('conv.pref', { cid: c.id, starred: !c.starred }) },
    { icon: c.muted ? '🔔' : '🔕', label: c.muted ? '알림 켜기' : '알림 끄기', onClick: () => socket.send('conv.pref', { cid: c.id, muted: !c.muted }) },
    c.unread ? { icon: '✓', label: '읽음으로 표시', onClick: () => markConvRead(c.id, true) } : null,
    '-',
    c.type === 'dm'
      ? { icon: '✕', label: '대화 닫기', onClick: () => { socket.send('conv.pref', { cid: c.id, hidden: true }); if (S.current === c.id) openDefault(); } }
      : (!c.isDefault ? { icon: '⎋', label: '채널 나가기', danger: true, onClick: () => leaveChannel(c) } : null),
  ]);
}

// =====================================================================
// 메인 영역
// =====================================================================
function renderMain() {
  E.main.ondragover = null;
  if (S.view === 'org') {
    E.main.className = 'org-view';
    renderOrg(E.main);
    return;
  }
  E.main.className = '';
  if (!S.current || !S.convs.has(S.current)) {
    E.main.replaceChildren(h('div', { class: 'empty-state' }, '왼쪽에서 채널이나 대화를 선택하세요.'));
    return;
  }
  renderChat();
}

function convState(cid) {
  let s = S.msgs.get(cid);
  if (!s) { s = { list: [], hasOlder: true, hasNewer: false, loaded: false, loading: false }; S.msgs.set(cid, s); }
  return s;
}

async function fetchConv(cid) {
  const { conv } = await api(`/api/conversations/${cid}`);
  S.convs.set(conv.id, conv);
  return conv;
}

async function openConv(cid, { around } = {}) {
  closeMenu();
  let conv = S.convs.get(cid);
  if (!conv) {
    try { conv = await fetchConv(cid); } catch (e) { toast(e.message, 'error'); return; }
  }
  S.view = 'chat';
  const switching = S.current !== cid;
  S.current = cid;
  S.prefs.lastConv = cid;
  S.savePrefs();
  if (switching || around) S.openLastRead = conv.lastRead;
  renderRail();
  renderSidebar();
  renderChat();
  const s = convState(cid);
  if (!s.loaded || around || s.hasNewer) {
    s.loading = true;
    try {
      const q = around ? `?around=${around}` : '';
      const r = await api(`/api/conversations/${cid}/messages${q}`);
      Object.assign(s, { list: r.messages, hasOlder: r.hasOlder, hasNewer: r.hasNewer, loaded: true });
    } catch (e) {
      toast(e.message, 'error');
    } finally { s.loading = false; }
    if (S.current !== cid) return;
  }
  renderMessages({ jump: around });
  markConvRead(cid);
  C.composer?.focus();
}

function openDefault() {
  const def = [...S.convs.values()].find((c) => c.isDefault && c.isMember);
  if (def) openConv(def.id);
  else { S.current = null; renderMain(); }
}

function renderChat() {
  const conv = S.convs.get(S.current);
  if (!conv) return;
  C.cid = conv.id;
  C.header = h('div', { class: 'chat-head' });
  C.callBar = h('div', { class: 'call-bar', hidden: true });
  C.list = h('div', { class: 'msg-list', onscroll: onListScroll });
  C.typing = h('div', { class: 'typing' });
  C.bottom = h('div', { class: 'chat-bottom' });
  E.main.replaceChildren(C.header, C.callBar, C.list, C.bottom);
  renderChatHeader();
  renderCallBar();
  if (conv.isMember) {
    C.composer = createComposer({ cid: conv.id, placeholder: `${conv.type === 'dm' ? convTitle(conv.id) + '에게' : '#' + conv.name + '에'} 메시지 보내기` });
    C.bottom.replaceChildren(C.composer.el, C.typing);
  } else {
    C.composer = null;
    C.bottom.replaceChildren(h('div', { class: 'join-bar' },
      h('div', null, h('b', null, `#${conv.name}`), ' 채널을 미리 보는 중입니다.'),
      h('button', { class: 'btn btn-primary', onclick: () => joinChannel(conv.id) }, '채널 참여')));
  }
  renderTyping();
  const s = convState(conv.id);
  if (s.loaded) renderMessages();
  else C.list.replaceChildren(h('div', { class: 'loading' }, '불러오는 중…'));
}

function renderChatHeader() {
  const conv = S.convs.get(C.cid);
  if (!conv || !C.header) return;
  const callBtns = [
    h('button', { class: 'head-btn', title: '음성 통화', onclick: () => startCall(conv.id, 'audio') }, '📞'),
    h('button', { class: 'head-btn', title: '화상 통화', onclick: () => startCall(conv.id, 'video') }, '📹'),
  ];
  let left;
  if (conv.type === 'dm') {
    const others = dmOthers(conv);
    if (others.length === 1) {
      const u = S.users.get(others[0]);
      const p = presenceOf(u.id);
      left = h('button', { class: 'chat-title', onclick: () => openProfile(u.id) },
        avatar(u, 26, p),
        h('span', { class: 'chat-name' }, u.name),
        u.statusEmoji ? h('span', { title: u.statusText }, u.statusEmoji) : null,
        h('span', { class: 'chat-sub' }, [u.title, deptName(u.deptId)].filter(Boolean).join(' · ')),
        h('span', { class: `chat-presence p-text-${p}`, dataset: { presenceTextUid: u.id } }, presenceLabel(p)));
    } else {
      left = h('button', { class: 'chat-title', onclick: () => openDetails('members') },
        convIcon(conv, 26), h('span', { class: 'chat-name' }, convTitle(conv.id)));
    }
  } else {
    left = h('div', { class: 'chat-title-wrap' },
      h('button', { class: 'chat-title', onclick: () => openDetails('about') },
        h('span', { class: 'chat-name' }, conv.type === 'private' ? '🔒 ' : '# ', conv.name), h('span', { class: 'chev open' })),
      conv.topic ? h('span', { class: 'chat-topic', title: conv.topic }, conv.topic) : null);
  }
  const memberStack = conv.type !== 'dm' || conv.members.length > 2
    ? h('button', { class: 'member-stack', title: '멤버 보기', onclick: () => openDetails('members') },
      conv.members.slice(0, 3).map((id) => avatar(S.users.get(id), 22)), h('span', null, String(conv.members.length)))
    : null;
  C.header.replaceChildren(left, h('div', { class: 'chat-head-right' },
    memberStack, conv.isMember ? callBtns : null,
    h('button', { class: 'head-btn', title: conv.starred ? '즐겨찾기 해제' : '즐겨찾기', onclick: () => conv.isMember && socket.send('conv.pref', { cid: conv.id, starred: !conv.starred }) }, conv.starred ? '★' : '☆'),
    h('button', { class: 'head-btn', title: '대화방 정보', onclick: () => openDetails('about') }, 'ⓘ')));
}

function renderCallBar() {
  if (!C.callBar) return;
  const call = calls?.callForConv(C.cid);
  if (!call) { C.callBar.hidden = true; return; }
  const mine = calls.current?.id === call.id;
  C.callBar.hidden = false;
  C.callBar.replaceChildren(
    h('span', { class: 'call-live' }),
    h('span', null, `${call.kind === 'video' ? '화상' : '음성'} 통화 진행 중`),
    h('span', { class: 'call-bar-people' }, call.participants.slice(0, 5).map((id) => avatar(S.users.get(id), 22)), ` ${call.participants.length}명`),
    mine ? h('button', { class: 'btn btn-sm', onclick: () => calls.show() }, '통화 창 보기')
      : h('button', { class: 'btn btn-sm btn-primary', onclick: () => joinCall(call.id) }, '참여하기'));
}

function onCallsChanged() {
  renderCallBar();
  renderSidebar();
  // 통화 메시지의 '참여' 버튼 갱신
  if (C.list) for (const el of $$('.msg[data-kind="call"]', C.list)) refreshMessage(Number(el.dataset.mid));
}

// ---------------- 메시지 목록 ----------------
const atBottom = () => C.list && C.list.scrollHeight - C.list.scrollTop - C.list.clientHeight < 80;

function intro(conv) {
  if (conv.type === 'dm') {
    const others = dmOthers(conv);
    if (!others.length) {
      return h('div', { class: 'intro' }, avatar(S.me, 72), h('h2', null, `${S.me.name} (나)`),
        h('p', null, '나에게 보내는 메모 공간입니다. 할 일, 링크, 파일 등을 자유롭게 보관하세요.'));
    }
    return h('div', { class: 'intro' },
      h('div', { class: 'intro-avatars' }, others.slice(0, 4).map((id) => avatar(S.users.get(id), 72))),
      h('h2', null, convTitle(conv.id)),
      h('p', null, others.length === 1
        ? `${S.users.get(others[0])?.name} 님과의 다이렉트 메시지가 시작되었습니다.`
        : `그룹 대화가 시작되었습니다. (${others.length + 1}명)`));
  }
  return h('div', { class: 'intro' },
    h('h2', null, conv.type === 'private' ? '🔒 ' : '# ', conv.name),
    h('p', null, `#${conv.name} 채널의 맨 처음입니다.`, conv.topic ? ` 주제: ${conv.topic}` : ''),
    conv.isMember ? h('button', { class: 'btn btn-sm', onclick: () => openInvite(conv) }, '👤 멤버 추가') : null);
}

function shouldCompact(m, prev) {
  return prev && !prev.deleted && prev.kind === 'text' && m.kind === 'text' && prev.uid === m.uid
    && m.ts - prev.ts < 5 * 60e3 && sameDay(prev.ts, m.ts);
}

function visible(m) { return !(m.deleted && !m.replyCount); }

function renderMessages({ jump, keepScroll } = {}) {
  const conv = S.convs.get(C.cid);
  const s = convState(C.cid);
  const prevTop = C.list.scrollTop, prevHeight = C.list.scrollHeight;
  const wasBottom = atBottom();
  const frag = document.createDocumentFragment();
  frag.append(s.hasOlder ? h('div', { class: 'loading-older' }, s.loading ? '이전 메시지 불러오는 중…' : '') : intro(conv));
  let prev = null;
  let newShown = false;
  let newEl = null;
  for (const m of s.list) {
    if (!visible(m)) continue;
    let broke = false;
    if (!prev || !sameDay(prev.ts, m.ts)) { frag.append(dayDivider(m.ts)); broke = true; }
    if (!newShown && S.openLastRead != null && m.id > S.openLastRead && m.uid !== S.me.id && m.kind !== 'system') {
      newEl = h('div', { class: 'new-divider' }, h('span', null, '새 메시지'));
      frag.append(newEl);
      newShown = true;
      broke = true;
    }
    frag.append(messageEl(m, broke ? null : prev));
    prev = m;
  }
  if (s.hasNewer) frag.append(h('div', { class: 'loading-newer' }, h('button', { class: 'btn btn-sm', onclick: () => { s.loaded = false; openConv(C.cid); } }, '최신 메시지로 이동')));
  C.list.replaceChildren(frag);
  if (jump) {
    const el = C.list.querySelector(`.msg[data-mid="${jump}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
  } else if (keepScroll === 'top') {
    C.list.scrollTop = C.list.scrollHeight - prevHeight + prevTop;
  } else if (keepScroll === 'same') {
    C.list.scrollTop = wasBottom ? C.list.scrollHeight : prevTop;
  } else if (newEl && newEl.offsetTop > C.list.clientHeight) {
    C.list.scrollTop = newEl.offsetTop - 80;
  } else {
    C.list.scrollTop = C.list.scrollHeight;
  }
  // 이미지 로드 후 맨 아래 유지
  if (!jump && keepScroll !== 'top') {
    for (const img of $$('img', C.list)) {
      if (!img.complete) img.addEventListener('load', () => { if (C.stick) C.list.scrollTop = C.list.scrollHeight; }, { once: true });
    }
  }
  C.stick = atBottom();
}

function dayDivider(ts) {
  return h('div', { class: 'day-divider' }, h('span', null, fmtDay(ts)));
}

async function onListScroll() {
  const s = convState(C.cid);
  C.stick = atBottom();
  if (C.list.scrollTop < 300 && s.hasOlder && !s.loading && s.loaded) {
    s.loading = true;
    const first = s.list[0];
    try {
      const r = await api(`/api/conversations/${C.cid}/messages?before=${first ? first.id : 0}`);
      s.list = [...r.messages, ...s.list];
      s.hasOlder = r.hasOlder;
    } catch (e) { toast(e.message, 'error'); }
    s.loading = false;
    renderMessages({ keepScroll: 'top' });
  } else if (C.stick && s.hasNewer && !s.loading) {
    s.loading = true;
    const last = s.list[s.list.length - 1];
    try {
      const r = await api(`/api/conversations/${C.cid}/messages?after=${last.id}`);
      s.list = [...s.list, ...r.messages];
      s.hasNewer = r.hasNewer;
    } catch (e) { toast(e.message, 'error'); }
    s.loading = false;
    renderMessages({ keepScroll: 'same' });
  }
  if (C.stick) markConvRead(C.cid);
}

function appendMessage(m) {
  const s = convState(m.cid);
  const prev = [...s.list].reverse().find((x) => x.id !== m.id && visible(x));
  const stick = atBottom() || m.uid === S.me.id;
  let broke = false;
  if (!prev || !sameDay(prev.ts, m.ts)) { C.list.append(dayDivider(m.ts)); broke = true; }
  C.list.querySelector('.loading-newer')?.remove();
  const el = messageEl(m, broke ? null : prev);
  C.list.append(el);
  if (stick) {
    C.list.scrollTop = C.list.scrollHeight;
    el.querySelectorAll('img').forEach((img) => img.addEventListener('load', () => { C.list.scrollTop = C.list.scrollHeight; }, { once: true }));
  }
}

function refreshMessage(mid) {
  for (const root of [C.list, E.panel]) {
    if (!root) continue;
    for (const el of $$(`.msg[data-mid="${mid}"]`, root)) {
      const inThread = !!el.closest('.thread');
      const m = inThread ? findThreadMsg(mid) : findMsg(mid);
      if (!m) continue;
      if (!visible(m) && !inThread) { el.remove(); continue; }
      const prevEl = el.previousElementSibling;
      const prevMsg = prevEl?.classList.contains('msg') ? (inThread ? findThreadMsg(Number(prevEl.dataset.mid)) : findMsg(Number(prevEl.dataset.mid))) : null;
      el.replaceWith(messageEl(m, prevMsg, { inThread, isParent: el.classList.contains('thread-parent') }));
    }
  }
}

function findMsg(mid) {
  return convState(C.cid).list.find((m) => m.id === mid);
}
function findThreadMsg(mid) {
  if (!S.thread) return null;
  if (S.thread.parent?.id === mid) return S.thread.parent;
  return S.thread.replies.find((m) => m.id === mid);
}

// ---------------- 메시지 요소 ----------------
function messageEl(m, prev, { inThread = false, isParent = false } = {}) {
  const u = S.users.get(m.uid) || { name: '알 수 없음', id: 0, color: '#999' };
  if (m.kind === 'system') {
    return h('div', { class: 'msg system', dataset: { mid: m.id, kind: 'system' } },
      h('div', { class: 'msg-gutter' }, avatar(u, 20)),
      h('div', { class: 'msg-body' }, h('span', { class: 'sys-text' }, h('b', null, u.name), m.text),
        h('span', { class: 'msg-time', title: fmtDateTime(m.ts) }, fmtTime(m.ts))));
  }
  const compact = !isParent && shouldCompact(m, prev);
  const el = h('div', { class: `msg ${compact ? 'compact' : ''} ${isParent ? 'thread-parent' : ''}`, dataset: { mid: m.id, kind: m.kind } });
  el.append(h('div', { class: 'msg-gutter' },
    compact ? h('span', { class: 'msg-time-hover', title: fmtDateTime(m.ts) }, fmtTime(m.ts).replace(/^오[전후] /, ''))
      : h('button', { class: 'avatar-btn', onclick: () => openProfile(u.id) }, avatar(u, 36))));
  const body = h('div', { class: 'msg-body' });
  if (!compact) {
    body.append(h('div', { class: 'msg-head' },
      h('button', { class: 'msg-author', onclick: () => openProfile(u.id) }, u.name),
      u.title ? h('span', { class: 'msg-title' }, u.title) : null,
      u.statusEmoji ? h('span', { class: 'msg-status', title: u.statusText }, u.statusEmoji) : null,
      h('span', { class: 'msg-time', title: fmtDateTime(m.ts) }, fmtTime(m.ts))));
  }
  if (m.deleted) {
    body.append(h('div', { class: 'msg-text deleted' }, '(삭제된 메시지입니다)'));
  } else if (m.kind === 'call') {
    body.append(callCard(m));
  } else {
    if (m.text) {
      body.append(h('div', { class: `msg-text ${isJumbo(m.text) ? 'jumbo' : ''} ${mentionsUser(m.text, S.me) ? 'has-mention' : ''}`, html: renderText(m.text, mdCtx()) },
        m.editedTs ? h('span', { class: 'edited', title: fmtDateTime(m.editedTs) }, ' (편집됨)') : null));
    }
    if (m.files.length) body.append(filesEl(m.files));
    if (m.reactions.length) body.append(reactionsEl(m));
    if (!inThread && m.replyCount > 0) {
      body.append(h('button', { class: 'thread-summary', onclick: () => openThread(m.id) },
        h('span', { class: 'thread-avatars' }, m.replyUsers.slice(0, 4).map((id) => avatar(S.users.get(id), 22))),
        h('span', { class: 'thread-count' }, `답글 ${m.replyCount}개`),
        h('span', { class: 'thread-last' }, `마지막 답글 ${fmtShort(m.lastReplyTs)}`)));
    }
  }
  el.append(body);
  if (!m.deleted && m.kind === 'text') el.append(actionsEl(m, inThread && !isParent));
  return el;
}

function callCard(m) {
  const meta = m.meta || {};
  const video = meta.kind === 'video';
  const live = S.calls.has(meta.callId);
  const label = video ? '화상 통화' : '음성 통화';
  let status;
  if (live) status = '진행 중';
  else if (meta.status === 'missed') status = '부재중 통화';
  else if (meta.status === 'declined') status = '거절됨';
  else if (meta.duration) status = `통화 시간 ${fmtDurationKo(meta.duration)}`;
  else status = '종료됨';
  const call = S.calls.get(meta.callId);
  const inIt = calls?.current?.id === meta.callId;
  return h('div', { class: `call-card ${live ? 'live' : ''} ${meta.status === 'missed' ? 'missed' : ''}` },
    h('div', { class: 'call-card-icon' }, video ? '📹' : '📞'),
    h('div', { class: 'call-card-info' }, h('div', { class: 'call-card-title' }, label), h('div', { class: 'call-card-sub' }, status,
      call ? ` · ${call.participants.length}명 참여 중` : '')),
    live && !inIt ? h('button', { class: 'btn btn-sm btn-primary', onclick: () => joinCall(meta.callId) }, '참여') : null);
}

function filesEl(files) {
  const box = h('div', { class: 'files' });
  for (const f of files) {
    const url = `/files/${f.id}/${encodeURIComponent(f.name)}`;
    if (/^image\/(png|jpeg|gif|webp|bmp)$/.test(f.mime)) {
      let w = f.width || 360, hh = f.height || 240;
      const sc = Math.min(1, 360 / w, 280 / hh);
      w = Math.round(w * sc); hh = Math.round(hh * sc);
      box.append(h('div', { class: 'file-img' },
        h('img', { src: url, alt: f.name, loading: 'lazy', width: w, height: hh, onclick: () => lightbox(f) }),
        h('div', { class: 'file-img-name' }, f.name, h('a', { href: `${url}?dl=1`, title: '다운로드', class: 'dl' }, '⬇'))));
    } else if (/^video\/(mp4|webm|ogg)$/.test(f.mime)) {
      box.append(h('div', { class: 'file-video' }, h('video', { src: url, controls: true, preload: 'metadata' }), h('div', { class: 'file-img-name' }, f.name)));
    } else if (/^audio\//.test(f.mime)) {
      box.append(h('div', { class: 'file-audio' }, h('div', { class: 'file-img-name' }, f.name), h('audio', { src: url, controls: true, preload: 'metadata' })));
    } else {
      box.append(h('a', { class: 'file-card', href: `${url}?dl=1` },
        h('span', { class: 'file-icon' }, fileIcon(f.mime, f.name)),
        h('span', { class: 'file-meta' }, h('span', { class: 'file-name' }, f.name), h('span', { class: 'file-size' }, fmtSize(f.size))),
        h('span', { class: 'file-dl' }, '⬇')));
    }
  }
  return box;
}

function lightbox(f) {
  const url = `/files/${f.id}/${encodeURIComponent(f.name)}`;
  const close = () => { ov.remove(); removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const ov = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === ov) close(); } },
    h('div', { class: 'lightbox-bar' }, h('span', null, f.name),
      h('a', { class: 'btn btn-sm', href: `${url}?dl=1` }, '다운로드'),
      h('button', { class: 'btn btn-sm', onclick: close }, '닫기')),
    h('img', { src: url, alt: f.name }));
  document.body.append(ov);
  addEventListener('keydown', key, true);
}

function reactionsEl(m) {
  return h('div', { class: 'reactions' },
    m.reactions.map((r) => h('button', {
      class: `reaction ${r.users.includes(S.me.id) ? 'mine' : ''}`,
      title: r.users.map((id) => S.users.get(id)?.name || '?').join(', ') + ` 님이 ${r.emoji} 반응`,
      onclick: () => socket.send('react', { id: m.id, emoji: r.emoji }),
    }, h('span', { class: 'r-emoji' }, r.emoji), h('span', { class: 'r-count' }, String(r.users.length)))),
    h('button', { class: 'reaction add', title: '반응 추가', onclick: (e) => emojiPicker(e.currentTarget, (emoji) => socket.send('react', { id: m.id, emoji })) }, '☺＋'));
}

function actionsEl(m, inThreadReply) {
  const mine = m.uid === S.me.id;
  return h('div', { class: 'msg-actions' },
    ['👍', '✅', '👀'].map((e) => h('button', { class: 'act', title: `${e} 반응`, onclick: () => socket.send('react', { id: m.id, emoji: e }) }, e)),
    h('button', { class: 'act', title: '반응 추가', onclick: (e) => emojiPicker(e.currentTarget, (emoji) => socket.send('react', { id: m.id, emoji }), { align: 'right' }) }, '☺'),
    !m.parentId && !inThreadReply ? h('button', { class: 'act', title: '스레드에 답글', onclick: () => openThread(m.id) }, '💬') : null,
    h('button', {
      class: 'act', title: '더 보기',
      onclick: (e) => menu(e.currentTarget, [
        { icon: '📋', label: '텍스트 복사', onClick: () => { navigator.clipboard?.writeText(m.text); toast('복사했습니다.'); } },
        !m.parentId ? { icon: '💬', label: '스레드에 답글', onClick: () => openThread(m.id) } : null,
        { icon: '↪', label: '인용하여 답장', onClick: () => quoteReply(m) },
        mine ? { icon: '✏️', label: '메시지 편집', onClick: () => startEdit(m) } : null,
        mine || S.me.isAdmin ? '-' : null,
        mine || S.me.isAdmin ? { icon: '🗑', label: '메시지 삭제', danger: true, onClick: () => deleteMessage(m) } : null,
      ], { align: 'right' }),
    }, '⋯'));
}

function quoteReply(m) {
  const target = m.parentId ? S.thread?.composer : C.composer;
  if (!target) return;
  const u = S.users.get(m.uid);
  target.insert(`${m.text.split('\n').map((l) => `> ${l}`).join('\n')}\n@${u?.username || ''} `);
}

async function deleteMessage(m) {
  if (!(await confirmDialog('메시지 삭제', '이 메시지를 삭제할까요? 삭제하면 되돌릴 수 없습니다.', { danger: true, okLabel: '삭제' }))) return;
  socket.request('msg.delete', { id: m.id }).catch((e) => toast(e.message, 'error'));
}

function startEdit(m) {
  const el = (S.thread && m.parentId ? E.panel : C.list)?.querySelector(`.msg[data-mid="${m.id}"]`);
  if (!el) return;
  const textEl = el.querySelector('.msg-text');
  const ta = h('textarea', { class: 'edit-input', rows: Math.min(10, m.text.split('\n').length + 1) });
  ta.value = m.text;
  const cancel = () => refreshMessage(m.id);
  const save = async () => {
    const text = ta.value.trim();
    if (!text) return;
    if (text === m.text) return cancel();
    try { await socket.request('msg.edit', { id: m.id, text }); } catch (e) { toast(e.message, 'error'); }
  };
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  });
  const box = h('div', { class: 'edit-box' }, ta, h('div', { class: 'edit-btns' },
    h('span', { class: 'muted small' }, 'Esc 취소 · Enter 저장'),
    h('button', { class: 'btn btn-sm', onclick: cancel }, '취소'),
    h('button', { class: 'btn btn-sm btn-primary', onclick: save }, '저장')));
  if (textEl) textEl.replaceWith(box);
  else el.querySelector('.msg-body').append(box);
  el.classList.add('editing');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

// =====================================================================
// 입력창 (본문/스레드 공용)
// =====================================================================
function createComposer({ cid, parentId = null, placeholder }) {
  const key = parentId ? `t${parentId}` : `c${cid}`;
  const ta = h('textarea', { class: 'composer-input', rows: 1, placeholder });
  ta.value = S.drafts.get(key) || '';
  const atts = [];
  const attBox = h('div', { class: 'attachments' });
  let lastTyping = 0;
  let mentionPop = null;

  const autosize = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 300)}px`;
  };

  const wrap = (pre, post = pre) => {
    const { selectionStart: a, selectionEnd: b, value } = ta;
    ta.value = value.slice(0, a) + pre + value.slice(a, b) + post + value.slice(b);
    ta.focus();
    ta.setSelectionRange(a + pre.length, b + pre.length);
    autosize();
  };

  const insert = (text) => {
    const { selectionStart: a, selectionEnd: b, value } = ta;
    ta.value = value.slice(0, a) + text + value.slice(b);
    ta.focus();
    ta.setSelectionRange(a + text.length, a + text.length);
    autosize();
    S.drafts.set(key, ta.value);
  };

  const renderAtts = () => {
    attBox.replaceChildren(...atts.map((a) => a.el));
    attBox.hidden = !atts.length;
  };

  const addFiles = async (files) => {
    const max = (S.config.maxUploadMB || 500) * 1024 * 1024;
    for (const file of files) {
      if (file.size > max) { toast(`${file.name}: 최대 ${S.config.maxUploadMB}MB까지 업로드할 수 있습니다.`, 'error'); continue; }
      if (atts.length >= 20) { toast('한 번에 최대 20개까지 첨부할 수 있습니다.', 'error'); break; }
      const a = { file, progress: 0, uploaded: null, error: null };
      const isImg = /^image\/(png|jpeg|gif|webp|bmp)$/.test(file.type);
      const thumb = isImg ? h('img', { class: 'att-thumb', src: URL.createObjectURL(file) }) : h('span', { class: 'att-icon' }, fileIcon(file.type, file.name));
      const bar = h('div', { class: 'att-bar' }, h('div', { class: 'att-bar-fill' }));
      const remove = () => {
        a.req?.abort?.();
        atts.splice(atts.indexOf(a), 1);
        if (thumb.src) URL.revokeObjectURL(thumb.src);
        renderAtts();
      };
      a.el = h('div', { class: 'att' }, thumb,
        h('div', { class: 'att-info' }, h('div', { class: 'att-name', title: file.name }, file.name), h('div', { class: 'att-size' }, fmtSize(file.size)), bar),
        isImg ? h('button', {
          class: 'att-edit', title: '이미지 편집',
          onclick: async () => {
            const edited = await editImage(await canvasFromFile(file), { title: '이미지 편집' });
            if (edited) { remove(); addFiles([edited]); }
          },
        }, '✏️') : null,
        h('button', { class: 'att-remove', title: '제거', onclick: remove }, '✕'));
      atts.push(a);
      renderAtts();
      let w = file._w, hh = file._h;
      if (isImg && !w) {
        try { const bmp = await createImageBitmap(file); w = bmp.width; hh = bmp.height; bmp.close(); } catch { /* ignore */ }
      }
      a.req = upload(file, { width: w, height: hh, onProgress: (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; } });
      a.done = a.req.then((f) => { a.uploaded = f; a.el.classList.add('done'); }, (e) => {
        a.error = e;
        if (atts.includes(a)) { a.el.classList.add('error'); toast(`${file.name}: ${e.message}`, 'error'); }
      });
    }
  };

  const send = async () => {
    const text = ta.value.replace(/\s+$/, '');
    if (!text.trim() && !atts.length) return;
    sendBtn.disabled = true;
    try {
      await Promise.all(atts.map((a) => a.done));
      const failed = atts.filter((a) => !a.uploaded);
      if (failed.length) throw new Error('업로드에 실패한 파일이 있습니다. 제거 후 다시 시도하세요.');
      const fileIds = atts.map((a) => a.uploaded.id);
      ta.value = '';
      autosize();
      S.drafts.delete(key);
      const sentAtts = atts.splice(0);
      renderAtts();
      try {
        await socket.request('msg.send', { cid, parentId, text, fileIds });
      } catch (e) {
        ta.value = text;
        atts.push(...sentAtts);
        renderAtts();
        autosize();
        throw e;
      }
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      sendBtn.disabled = false;
      ta.focus();
    }
  };

  // ----- @멘션 자동완성 -----
  const closeMention = () => { mentionPop?.remove(); mentionPop = null; };
  const checkMention = () => {
    const before = ta.value.slice(0, ta.selectionStart);
    const m = /(^|\s)@([\w.\-가-힣]*)$/.exec(before);
    if (!m) return closeMention();
    const q = m[2].toLowerCase();
    const conv = S.convs.get(cid);
    const memberSet = new Set(conv?.members || []);
    let cands = [...S.users.values()].filter((u) => u.active && (!q || u.username.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)));
    cands.sort((a, b) => (memberSet.has(b.id) - memberSet.has(a.id)) || a.name.localeCompare(b.name, 'ko'));
    cands = cands.slice(0, 8).map((u) => ({ insert: u.username, label: [avatar(u, 20, presenceOf(u.id)), h('b', null, u.name), h('span', { class: 'muted' }, ` @${u.username} ${deptName(u.deptId)}`)] }));
    if (conv && conv.type !== 'dm') {
      for (const sp of [['channel', '채널 멤버 전체에게 알림'], ['here', '접속 중인 멤버에게 알림']]) {
        if (!q || sp[0].startsWith(q)) cands.push({ insert: sp[0], label: [h('span', { class: 'ch-icon' }, '📢'), h('b', null, `@${sp[0]}`), h('span', { class: 'muted' }, ` ${sp[1]}`)] });
      }
    }
    if (!cands.length) return closeMention();
    closeMention();
    let sel = 0;
    const choose = (c) => {
      const start = ta.selectionStart - m[2].length;
      ta.value = ta.value.slice(0, start) + c.insert + ' ' + ta.value.slice(ta.selectionStart);
      const pos = start + c.insert.length + 1;
      ta.setSelectionRange(pos, pos);
      ta.focus();
      closeMention();
    };
    const items = cands.map((c, i) => h('button', { class: `mention-item ${i === 0 ? 'sel' : ''}`, onmousedown: (e) => { e.preventDefault(); choose(c); } }, c.label));
    mentionPop = h('div', { class: 'mention-pop' }, items);
    mentionPop.move = (d) => {
      items[sel].classList.remove('sel');
      sel = (sel + d + items.length) % items.length;
      items[sel].classList.add('sel');
      items[sel].scrollIntoView({ block: 'nearest' });
    };
    mentionPop.pick = () => choose(cands[sel]);
    box.append(mentionPop);
  };

  ta.addEventListener('input', () => {
    autosize();
    S.drafts.set(key, ta.value);
    checkMention();
    if (Date.now() - lastTyping > 3000 && ta.value.trim()) {
      lastTyping = Date.now();
      socket.send('typing', { cid, parentId });
    }
  });
  ta.addEventListener('blur', () => setTimeout(closeMention, 150));
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중에는 무시
    if (mentionPop) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return mentionPop.move(1); }
      if (e.key === 'ArrowUp') { e.preventDefault(); return mentionPop.move(-1); }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return mentionPop.pick(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closeMention(); }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); send(); return; }
    if (e.key === 'ArrowUp' && !ta.value) {
      const list = parentId ? S.thread?.replies || [] : convState(cid).list;
      const last = [...list].reverse().find((m) => m.uid === S.me.id && !m.deleted && m.kind === 'text');
      if (last) { e.preventDefault(); startEdit(last); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'b') { e.preventDefault(); wrap('*'); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'i') { e.preventDefault(); wrap('_'); }
  });
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files.map((f, i) => (f.name === 'image.png' || !f.name ? new File([f], `붙여넣은_이미지_${Date.now()}_${i}.png`, { type: f.type }) : f)));
    }
  });

  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const tool = (icon, title, onClick) => h('button', { class: 'tool', title, type: 'button', onclick: onClick }, icon);
  const sendBtn = h('button', { class: 'send-btn', title: '보내기 (Enter)', onclick: send }, '➤');
  const box = h('div', { class: 'composer' },
    h('div', { class: 'composer-format' },
      tool(h('b', null, 'B'), '굵게 (Ctrl+B)', () => wrap('*')),
      tool(h('i', null, 'I'), '기울임 (Ctrl+I)', () => wrap('_')),
      tool(h('s', null, 'S'), '취소선', () => wrap('~')),
      tool('</>', '코드', () => wrap('`')),
      tool('{ }', '코드 블록', () => wrap('```\n', '\n```')),
      tool('❝', '인용', () => insert('> '))),
    attBox, ta,
    h('div', { class: 'composer-tools' },
      tool('📎', '파일 첨부', () => fileInput.click()),
      tool('🖥️', '화면 캡처', async () => {
        try {
          const f = await captureAndEdit();
          if (f) addFiles([f]);
        } catch (e) { if (e.name !== 'NotAllowedError') toast(e.message, 'error'); }
      }),
      tool('😀', '이모지', (e) => emojiPicker(e.currentTarget, (emoji) => insert(emoji), { above: true })),
      tool('@', '멘션', () => { insert('@'); checkMention(); }),
      h('span', { class: 'composer-hint' }, 'Enter 전송 · Shift+Enter 줄바꿈'),
      sendBtn),
    fileInput);
  renderAtts();
  setTimeout(autosize);
  return { el: box, focus: () => ta.focus(), addFiles, insert, input: ta };
}

function setupDropZone() {
  let depth = 0;
  const overlay = h('div', { class: 'drop-overlay' }, h('div', null, '📎 여기에 파일을 놓으면 첨부됩니다'));
  const target = () => (S.panel === 'thread' && S.thread?.composer && E.panel.matches(':hover') ? S.thread.composer : C.composer);
  document.addEventListener('dragenter', (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    depth++;
    if (S.view === 'chat' && C.composer) document.body.append(overlay);
  });
  document.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; overlay.remove(); } });
  document.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    depth = 0;
    overlay.remove();
    const t = target();
    if (t) t.addFiles([...e.dataTransfer.files]);
    else toast('대화방을 먼저 선택하세요.');
  });
}

// ---------------- 입력 중 표시 ----------------
function typingKey(cid, parentId) { return `${cid}:${parentId || 0}`; }
function renderTyping() {
  const draw = (el, k) => {
    if (!el) return;
    const map = S.typing.get(k);
    const names = map ? [...map.keys()].map((id) => S.users.get(id)?.name).filter(Boolean) : [];
    el.textContent = names.length === 0 ? '' : names.length > 3 ? '여러 명이 입력 중…' : `${names.join(', ')} 님이 입력 중…`;
  };
  draw(C.typing, typingKey(C.cid));
  if (S.thread) draw(S.thread.typingEl, typingKey(S.thread.cid, S.thread.parentId));
}

// =====================================================================
// 오른쪽 패널 (스레드 / 프로필 / 상세 / 검색)
// =====================================================================
function closePanel() {
  S.panel = null;
  S.thread = null;
  E.app.classList.remove('with-panel');
  E.panel.replaceChildren();
}

function showPanel(kind, title, body, sub) {
  S.panel = kind;
  E.app.classList.add('with-panel');
  E.panel.replaceChildren(
    h('div', { class: 'panel-head' }, h('div', null, h('div', { class: 'panel-title' }, title), sub ? h('div', { class: 'panel-sub' }, sub) : null),
      h('button', { class: 'icon-btn', title: '닫기 (Esc)', onclick: closePanel }, '✕')),
    h('div', { class: 'panel-body' }, body));
}

function openProfile(uid) {
  S.thread = null;
  showPanel('profile', '프로필', profileView(uid));
  S.panelUid = uid;
}

async function openThread(mid) {
  const m = findMsg(mid);
  const cid = m?.cid ?? C.cid;
  S.thread = { parentId: mid, cid, parent: m || null, replies: [], loading: true };
  renderThread();
  try {
    const r = await api(`/api/messages/${mid}/thread`);
    if (S.thread?.parentId !== mid) return;
    Object.assign(S.thread, { parent: r.parent, replies: r.replies, loading: false });
    renderThread(true);
  } catch (e) { toast(e.message, 'error'); closePanel(); }
}

function renderThread(focus) {
  const t = S.thread;
  if (!t) return;
  const conv = S.convs.get(t.cid);
  const list = h('div', { class: 'thread' });
  if (t.parent) list.append(messageEl(t.parent, null, { inThread: true, isParent: true }));
  list.append(h('div', { class: 'thread-divider' }, h('span', null, t.loading ? '불러오는 중…' : `답글 ${t.replies.filter((r) => !r.deleted).length}개`)));
  let prev = null;
  for (const r of t.replies) {
    list.append(messageEl(r, prev, { inThread: true }));
    prev = r;
  }
  t.listEl = list;
  t.typingEl = h('div', { class: 'typing' });
  const keepDraft = t.composer?.input.value;
  t.composer = conv?.isMember ? createComposer({ cid: t.cid, parentId: t.parentId, placeholder: '답글 달기…' }) : null;
  if (keepDraft && t.composer) t.composer.input.value = keepDraft;
  showPanel('thread', '스레드', h('div', { class: 'thread-wrap' }, list, t.composer ? t.composer.el : null, t.typingEl), convTitle(t.cid));
  list.scrollTop = list.scrollHeight;
  renderTyping();
  if (focus) t.composer?.focus();
}

function appendThreadReply(m) {
  const t = S.thread;
  const prev = [...t.replies].reverse().find((x) => x.id !== m.id);
  const stick = t.listEl.scrollHeight - t.listEl.scrollTop - t.listEl.clientHeight < 80;
  t.listEl.append(messageEl(m, prev, { inThread: true }));
  const div = t.listEl.querySelector('.thread-divider span');
  if (div) div.textContent = `답글 ${t.replies.filter((r) => !r.deleted).length}개`;
  if (stick || m.uid === S.me.id) t.listEl.scrollTop = t.listEl.scrollHeight;
}

async function openDetails(tab = 'about') {
  const conv = S.convs.get(C.cid);
  if (!conv) return;
  const tabs = h('div', { class: 'tabs' });
  const body = h('div', { class: 'details-body' });
  const show = async (k) => {
    [...tabs.children].forEach((b) => b.classList.toggle('active', b.dataset.k === k));
    if (k === 'about') body.replaceChildren(aboutTab(conv));
    if (k === 'members') body.replaceChildren(membersTab(conv));
    if (k === 'files') {
      body.replaceChildren(h('div', { class: 'pad muted' }, '불러오는 중…'));
      try {
        const { files } = await api(`/api/conversations/${conv.id}/files`);
        body.replaceChildren(files.length ? filesEl(files) : h('div', { class: 'pad muted' }, '공유된 파일이 없습니다.'));
        body.firstChild.classList?.add('files-list');
      } catch (e) { body.replaceChildren(e.message); }
    }
  };
  for (const [k, label] of [['about', '정보'], ['members', `멤버 ${conv.members.length}`], ['files', '파일']]) {
    tabs.append(h('button', { class: 'tab', dataset: { k }, onclick: () => show(k) }, label));
  }
  S.thread = null;
  showPanel('details', convTitle(conv.id), h('div', null, tabs, body));
  S.detailsTab = tab;
  show(tab);
}

function aboutTab(conv) {
  const isChannel = conv.type !== 'dm';
  const creator = S.users.get(conv.createdBy);
  const field = (label, value, onEdit) => h('div', { class: 'about-field' },
    h('div', { class: 'about-label' }, label, onEdit && conv.isMember ? h('button', { class: 'link-btn', onclick: onEdit }, '편집') : null),
    h('div', { class: 'about-value' }, value || h('span', { class: 'muted' }, '없음')));
  return h('div', { class: 'about' },
    isChannel ? field('채널 이름', `${conv.type === 'private' ? '🔒 ' : '#'}${conv.name}`, () => editField('채널 이름 변경', conv.name, (v) => socket.request('conv.update', { cid: conv.id, name: v }))) : null,
    isChannel ? field('주제', conv.topic, () => editField('주제 편집', conv.topic, (v) => socket.request('conv.update', { cid: conv.id, topic: v }), true)) : null,
    creator ? field('만든 사람', `${creator.name} · ${fmtDateTime(conv.createdAt)}`) : null,
    h('div', { class: 'about-actions' },
      conv.isMember ? h('button', { class: 'btn', onclick: () => socket.send('conv.pref', { cid: conv.id, starred: !conv.starred }) }, conv.starred ? '★ 즐겨찾기 해제' : '☆ 즐겨찾기') : null,
      conv.isMember ? h('button', { class: 'btn', onclick: () => socket.send('conv.pref', { cid: conv.id, muted: !conv.muted }) }, conv.muted ? '🔔 알림 켜기' : '🔕 알림 끄기') : null,
      isChannel && conv.isMember && !conv.isDefault ? h('button', { class: 'btn btn-danger-outline', onclick: () => leaveChannel(conv) }, '채널 나가기') : null,
      !conv.isMember ? h('button', { class: 'btn btn-primary', onclick: () => joinChannel(conv.id) }, '채널 참여') : null));
}

function editField(title, value, save, multiline) {
  const input = multiline ? h('textarea', { class: 'input', rows: 3 }) : h('input', { class: 'input' });
  input.value = value || '';
  modal({ title, width: 440, body: input, actions: [{ label: '취소' }, { label: '저장', primary: true, onClick: () => save(input.value.trim()) }] });
}

function membersTab(conv) {
  const canKick = conv.type !== 'dm' && !conv.isDefault && (conv.createdBy === S.me.id || S.me.isAdmin);
  const order = { online: 0, dnd: 1, away: 2, offline: 3 };
  const members = conv.members.map((id) => S.users.get(id)).filter(Boolean)
    .sort((a, b) => (order[presenceOf(a.id)] - order[presenceOf(b.id)]) || a.name.localeCompare(b.name, 'ko'));
  return h('div', { class: 'member-list' },
    conv.type !== 'dm' && conv.isMember ? h('button', { class: 'member-row add', onclick: () => openInvite(conv) }, h('span', { class: 'member-add-icon' }, '＋'), '멤버 추가') : null,
    members.map((u) => h('div', { class: 'member-row', onclick: () => openProfile(u.id) },
      avatar(u, 32, presenceOf(u.id)),
      h('div', { class: 'grow' }, h('div', null, h('b', null, u.name), u.id === S.me.id ? ' (나)' : '', u.statusEmoji ? ` ${u.statusEmoji}` : ''),
        h('div', { class: 'muted small' }, [u.title, deptName(u.deptId)].filter(Boolean).join(' · '))),
      canKick && u.id !== S.me.id ? h('button', {
        class: 'link-btn danger',
        onclick: async (e) => {
          e.stopPropagation();
          if (await confirmDialog('멤버 내보내기', `${u.name} 님을 채널에서 내보낼까요?`, { danger: true, okLabel: '내보내기' })) {
            socket.request('conv.kick', { cid: conv.id, userId: u.id }).catch((er) => toast(er.message, 'error'));
          }
        },
      }, '내보내기') : null)));
}

async function openSearch(q) {
  S.thread = null;
  showPanel('search', `"${q}" 검색 결과`, h('div', { class: 'pad muted' }, '검색 중…'));
  try {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}`);
    const terms = q.split(/\s+/).filter(Boolean);
    const body = h('div', { class: 'search-results' });
    body.append(h('div', { class: 'search-section' }, `메시지 ${r.messages.length}건${r.messages.length >= 50 ? '+' : ''}`));
    if (!r.messages.length) body.append(h('div', { class: 'pad muted' }, '일치하는 메시지가 없습니다.'));
    for (const m of r.messages) {
      const u = S.users.get(m.uid) || { name: '?' };
      let html = renderText(m.text, mdCtx());
      for (const t of terms) {
        const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')})(?![^<]*>)`, 'gi');
        html = html.replace(re, '<mark>$1</mark>');
      }
      body.append(h('button', {
        class: 'search-hit',
        onclick: () => {
          if (m.parentId) { openConv(m.cid, { around: m.parentId }).then(() => openThread(m.parentId)); } else openConv(m.cid, { around: m.id });
        },
      },
      h('div', { class: 'search-hit-head' }, h('b', null, convTitle(m.cid) || '대화'), h('span', { class: 'muted' }, ` · ${fmtDateTime(m.ts)}`), m.parentId ? h('span', { class: 'muted' }, ' · 스레드') : null),
      h('div', { class: 'search-hit-body' }, avatar(u, 28), h('div', null, h('b', null, u.name), h('div', { class: 'msg-text', html })))));
    }
    if (r.files.length) {
      body.append(h('div', { class: 'search-section' }, `파일 ${r.files.length}건`));
      for (const f of r.files) {
        body.append(h('div', { class: 'search-file' },
          h('span', { class: 'file-icon' }, fileIcon(f.mime, f.name)),
          h('div', { class: 'grow' }, h('a', { href: `/files/${f.id}/${encodeURIComponent(f.name)}?dl=1` }, f.name), h('div', { class: 'muted small' }, `${fmtSize(f.size)} · ${convTitle(f.cid)} · ${fmtDateTime(f.createdAt)}`)),
          h('button', { class: 'btn btn-sm', onclick: () => openConv(f.cid, { around: f.messageId }) }, '이동')));
      }
    }
    showPanel('search', `"${q}" 검색 결과`, body);
  } catch (e) {
    toast(e.message, 'error');
  }
}

// =====================================================================
// 모달: 사용자 선택 / 새 DM / 채널
// =====================================================================
function pickUsers({ title, okLabel = '확인', exclude = [], initial = [], max = 50 }) {
  return new Promise((resolve) => {
    const selected = new Set(initial);
    const q = h('input', { class: 'input', placeholder: '이름, 아이디, 부서로 검색' });
    const chips = h('div', { class: 'chips' });
    const list = h('div', { class: 'pick-list' });
    const ex = new Set(exclude);
    const render = () => {
      chips.replaceChildren(...[...selected].map((id) => {
        const u = S.users.get(id);
        return h('span', { class: 'chip' }, avatar(u, 18), u.name, h('button', { onclick: () => { selected.delete(id); render(); } }, '✕'));
      }));
      const term = q.value.trim().toLowerCase();
      const users = [...S.users.values()].filter((u) => u.active && !ex.has(u.id)
        && (!term || `${u.name} ${u.username} ${deptName(u.deptId)} ${u.title}`.toLowerCase().includes(term)))
        .sort((a, b) => (presenceOf(a.id) === 'offline') - (presenceOf(b.id) === 'offline') || a.name.localeCompare(b.name, 'ko'))
        .slice(0, 100);
      list.replaceChildren(...users.map((u) => h('label', { class: `pick-row ${selected.has(u.id) ? 'sel' : ''}` },
        h('input', {
          type: 'checkbox', checked: selected.has(u.id),
          onchange: (e) => {
            if (e.target.checked) {
              if (selected.size >= max) { e.target.checked = false; return toast(`최대 ${max}명까지 선택할 수 있습니다.`); }
              selected.add(u.id);
            } else selected.delete(u.id);
            render();
          },
        }),
        avatar(u, 28, presenceOf(u.id)),
        h('div', { class: 'grow' }, h('b', null, u.name), u.id === S.me.id ? ' (나)' : '', ` ${u.title || ''}`, h('div', { class: 'muted small' }, deptName(u.deptId) || `@${u.username}`)))));
    };
    q.addEventListener('input', render);
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const first = list.querySelector('input[type=checkbox]:not(:checked)');
        if (first && q.value.trim()) { first.click(); q.select(); }
      }
    });
    let ok = false;
    modal({
      title, width: 520, body: h('div', { class: 'stack' }, q, chips, list),
      actions: [{ label: '취소' }, { label: okLabel, primary: true, onClick: () => { ok = true; } }],
      onClose: () => resolve(ok ? [...selected] : null),
    });
    render();
  });
}

async function openNewDM() {
  const ids = await pickUsers({ title: '새 메시지', okLabel: '대화 시작', exclude: [], max: 30 });
  if (ids && ids.length) openDM(ids);
}

async function openDM(userIds) {
  try {
    const { conv } = await socket.request('conv.dm', { userIds });
    S.convs.set(conv.id, conv);
    closePanel();
    openConv(conv.id);
  } catch (e) { toast(e.message, 'error'); }
}

async function callUser(uid, kind) {
  try {
    const { conv } = await socket.request('conv.dm', { userIds: [uid] });
    S.convs.set(conv.id, conv);
    await openConv(conv.id);
    startCall(conv.id, kind);
  } catch (e) { toast(e.message, 'error'); }
}

async function startCall(cid, kind) {
  if (!hasMediaSupport()) return toast('음성/화상 통화는 HTTPS 접속에서만 사용할 수 있습니다.', 'error');
  try { await calls.start(cid, kind); } catch (e) { toast(e.message, 'error'); }
}

async function joinCall(callId) {
  if (!hasMediaSupport()) return toast('음성/화상 통화는 HTTPS 접속에서만 사용할 수 있습니다.', 'error');
  try { await calls.join(callId, false); } catch (e) { toast(e.message, 'error'); }
}

async function openInvite(conv) {
  const ids = await pickUsers({ title: `#${conv.name}에 멤버 추가`, okLabel: '추가', exclude: conv.members, max: 200 });
  if (!ids || !ids.length) return;
  try {
    const { added } = await socket.request('conv.invite', { cid: conv.id, userIds: ids });
    toast(`${added.length}명을 추가했습니다.`);
  } catch (e) { toast(e.message, 'error'); }
}

async function joinChannel(cid) {
  try {
    const { conv } = await socket.request('conv.join', { cid });
    S.convs.set(conv.id, conv);
    openConv(conv.id);
  } catch (e) { toast(e.message, 'error'); }
}

async function leaveChannel(conv) {
  if (!(await confirmDialog('채널 나가기', `#${conv.name} 채널에서 나갈까요?${conv.type === 'private' ? ' 비공개 채널은 다시 초대받아야 참여할 수 있습니다.' : ''}`, { danger: true, okLabel: '나가기' }))) return;
  try { await socket.request('conv.leave', { cid: conv.id }); } catch (e) { toast(e.message, 'error'); }
}

async function openChannelBrowser() {
  const q = h('input', { class: 'input', placeholder: '채널 검색' });
  const list = h('div', { class: 'browse-list' }, '불러오는 중…');
  let channels = [];
  const render = () => {
    const t = q.value.trim().toLowerCase();
    const items = channels.filter((c) => !t || c.name.toLowerCase().includes(t) || (c.topic || '').toLowerCase().includes(t));
    list.replaceChildren(...(items.length ? items.map((c) => h('div', { class: 'browse-row' },
      h('div', { class: 'grow', onclick: () => { m.close(); openConv(c.id); } },
        h('b', null, c.type === 'private' ? '🔒 ' : '# ', c.name), c.joined ? h('span', { class: 'joined' }, ' ✓ 참여 중') : null,
        h('div', { class: 'muted small' }, `멤버 ${c.memberCount}명${c.topic ? ` · ${c.topic}` : ''}`)),
      c.joined ? h('button', { class: 'btn btn-sm', onclick: () => { m.close(); openConv(c.id); } }, '열기')
        : h('button', { class: 'btn btn-sm btn-primary', onclick: () => { m.close(); joinChannel(c.id); } }, '참여'))) : [h('div', { class: 'pad muted' }, '채널이 없습니다.')]));
  };
  q.addEventListener('input', render);
  const m = modal({
    title: '채널 둘러보기', width: 600, body: h('div', { class: 'stack' }, q, list),
    actions: [{ label: '채널 만들기', primary: true, onClick: () => { setTimeout(openCreateChannel); } }],
  });
  try { channels = (await api('/api/channels')).channels; render(); } catch (e) { list.textContent = e.message; }
}

function openCreateChannel() {
  const name = h('input', { class: 'input', placeholder: '예: 프로젝트-알파', maxlength: 80 });
  const topic = h('input', { class: 'input', placeholder: '채널 주제 (선택)', maxlength: 250 });
  const priv = h('input', { type: 'checkbox' });
  let members = [];
  const memBtn = h('button', { class: 'btn', type: 'button' }, '👤 멤버 선택 (0명)');
  memBtn.onclick = async () => {
    const ids = await pickUsers({ title: '초대할 멤버', exclude: [S.me.id], initial: members, max: 500 });
    if (ids) { members = ids; memBtn.textContent = `👤 멤버 선택 (${ids.length}명)`; }
  };
  modal({
    title: '채널 만들기', width: 480,
    body: h('div', { class: 'stack' },
      h('label', { class: 'field' }, '이름', name),
      h('label', { class: 'field' }, '주제', topic),
      h('label', { class: 'check' }, priv, ' 비공개 채널 (초대받은 사람만 볼 수 있음)'),
      memBtn),
    actions: [{ label: '취소' }, {
      label: '만들기', primary: true,
      onClick: async () => {
        const { conv } = await socket.request('conv.create', { name: name.value, topic: topic.value, private: priv.checked, members });
        S.convs.set(conv.id, conv);
        openConv(conv.id);
      },
    }],
  });
}

// 빠른 이동 (Ctrl+K)
function openSwitcher() {
  const q = h('input', { class: 'input big', placeholder: '채널 또는 사람 이름으로 이동' });
  const list = h('div', { class: 'switch-list' });
  let items = [];
  let sel = 0;
  const render = () => {
    const t = q.value.trim().toLowerCase();
    const convItems = [...S.convs.values()].filter((c) => c.isMember).map((c) => ({ key: `c${c.id}`, label: convTitle(c.id), icon: convIcon(c, 22), sub: c.type === 'dm' ? '대화' : '채널', go: () => openConv(c.id), score: c.lastMsgAt }));
    const userItems = [...S.users.values()].filter((u) => u.active).map((u) => ({ key: `u${u.id}`, label: u.name, icon: avatar(u, 22, presenceOf(u.id)), sub: [u.title, deptName(u.deptId)].filter(Boolean).join(' · '), go: () => openDM([u.id]), score: 0, extra: `${u.username} ${deptName(u.deptId)}` }));
    items = [...convItems, ...userItems].filter((it) => !t || `${it.label} ${it.extra || ''}`.toLowerCase().includes(t));
    if (!t) items = convItems.sort((a, b) => b.score - a.score);
    items = items.slice(0, 12);
    sel = 0;
    list.replaceChildren(...items.map((it, i) => h('button', { class: `switch-item ${i === 0 ? 'sel' : ''}`, onclick: () => { m.close(); it.go(); } }, it.icon, h('span', null, it.label), h('span', { class: 'muted small' }, it.sub))));
  };
  q.addEventListener('input', render);
  q.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const els = list.children;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      els[sel]?.classList.remove('sel');
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
      els[sel]?.classList.add('sel');
    }
    if (e.key === 'Enter' && items[sel]) { e.preventDefault(); m.close(); items[sel].go(); }
  });
  const m = modal({ title: '빠른 이동', width: 560, body: h('div', { class: 'stack' }, q, list), className: 'switcher' });
  render();
}

// =====================================================================
// 내 상태 / 설정
// =====================================================================
function openUserMenu(anchor) {
  const p = presenceOf(S.me.id);
  const pref = S.me.presencePref || 'auto';
  const head = h('div', { class: 'um-head' }, avatar(S.me, 36, p), h('div', null, h('b', null, S.me.name), h('div', { class: 'muted small' }, presenceLabel(p))));
  const el = menu(anchor, [
    { icon: '😀', label: S.me.statusText ? `${S.me.statusEmoji} ${S.me.statusText}` : '상태 설정', onClick: editStatus },
    S.me.statusText || S.me.statusEmoji ? { icon: '✕', label: '상태 지우기', onClick: () => socket.send('status.set', { text: '', emoji: '' }) } : null,
    '-',
    { icon: '🟢', label: '자동 (대화 가능)', checked: pref === 'auto', onClick: () => socket.send('presence.set', { pref: 'auto' }) },
    { icon: '🌙', label: '자리 비움으로 설정', checked: pref === 'away', onClick: () => socket.send('presence.set', { pref: 'away' }) },
    { icon: '⛔', label: '방해 금지 (알림 끔)', checked: pref === 'dnd', onClick: () => socket.send('presence.set', { pref: 'dnd' }) },
    '-',
    { icon: '👤', label: '내 프로필', onClick: () => openProfile(S.me.id) },
    { icon: '🔔', label: '알림 설정', onClick: notificationSettings },
    S.me.authSource === 'local' ? { icon: '🔑', label: '비밀번호 변경', onClick: () => changePassword(false) } : null,
    S.me.isAdmin ? { icon: '⚙️', label: '관리자', onClick: () => openAdmin(S) } : null,
    '-',
    { icon: '⎋', label: '로그아웃', onClick: logout },
  ], { align: 'right' });
  el.prepend(head);
}

const STATUS_PRESETS = [['📅', '회의 중'], ['🍱', '점심 식사 중'], ['🚗', '외근 중'], ['✈️', '출장 중'], ['🏠', '재택 근무'], ['🤒', '병가'], ['🌴', '휴가 중'], ['🎯', '집중 근무 중']];

function editStatus() {
  let emoji = S.me.statusEmoji || '💬';
  const emojiBtn = h('button', { class: 'status-emoji', type: 'button' }, emoji);
  emojiBtn.onclick = () => emojiPicker(emojiBtn, (e) => { emoji = e; emojiBtn.textContent = e; });
  const text = h('input', { class: 'input', placeholder: '상태 메시지 입력', maxlength: 100, value: S.me.statusText || '' });
  const presets = h('div', { class: 'status-presets' }, STATUS_PRESETS.map(([e, t]) => h('button', {
    class: 'status-preset', type: 'button',
    onclick: () => { emoji = e; emojiBtn.textContent = e; text.value = t; },
  }, `${e} ${t}`)));
  modal({
    title: '상태 설정', width: 440,
    body: h('div', { class: 'stack' }, h('div', { class: 'status-row' }, emojiBtn, text), presets),
    actions: [
      { label: '지우기', onClick: () => socket.request('status.set', { text: '', emoji: '' }) },
      { label: '저장', primary: true, onClick: () => socket.request('status.set', { text: text.value, emoji }) },
    ],
  });
}

function notificationSettings() {
  const sound = h('input', { type: 'checkbox', checked: S.prefs.sound !== false });
  const desk = h('input', { type: 'checkbox', checked: S.prefs.desktop !== false });
  const permState = 'Notification' in window ? Notification.permission : 'unsupported';
  modal({
    title: '알림 설정', width: 440,
    body: h('div', { class: 'stack' },
      h('label', { class: 'check' }, sound, ' 새 메시지 알림음'),
      h('label', { class: 'check' }, desk, ' 데스크톱 알림 (DM 및 나를 멘션한 메시지)'),
      h('p', { class: 'muted small' }, `브라우저 알림 권한: ${{ granted: '허용됨', denied: '차단됨 (브라우저 설정에서 허용 필요)', default: '미설정', unsupported: '지원 안 함 (HTTPS 필요)' }[permState]}`),
      permState === 'default' ? h('button', { class: 'btn', onclick: () => Notification.requestPermission().then((p) => toast(p === 'granted' ? '알림이 허용되었습니다.' : '알림이 허용되지 않았습니다.')) }, '알림 권한 요청') : null),
    actions: [{ label: '저장', primary: true, onClick: () => { S.prefs.sound = sound.checked; S.prefs.desktop = desk.checked; S.savePrefs(); } }],
  });
}

async function logout() {
  sessionStorage.setItem('noSso', '1'); // 로그아웃 직후 Windows 자동 로그인으로 바로 다시 들어가지 않도록
  socket.stop();
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.reload();
}

// =====================================================================
// 읽음 / 알림
// =====================================================================
function markConvRead(cid, force = false) {
  const conv = S.convs.get(cid);
  if (!conv || !conv.isMember) return;
  if (!force && (document.hidden || S.view !== 'chat' || S.current !== cid)) return;
  const s = convState(cid);
  let mid = 0;
  if (!s.hasNewer) for (const m of s.list) if (m.id > mid) mid = m.id;
  if (conv.unread || conv.mentions || mid > conv.lastRead) {
    if (force && !s.loaded) socket.send('read', { cid, latest: true });
    else if (mid > conv.lastRead) {
      socket.send('read', { cid, mid });
      conv.lastRead = mid;
    }
    conv.unread = 0;
    conv.mentions = 0;
    renderSidebar();
  }
}

let audioCtx = null;
function blip() {
  if (S.prefs.sound === false) return;
  try {
    audioCtx = audioCtx || new AudioContext();
    const t = audioCtx.currentTime;
    for (const [f, dt] of [[988, 0], [1319, 0.09]]) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + dt);
      g.gain.exponentialRampToValueAtTime(0.12, t + dt + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.18);
      o.connect(g).connect(audioCtx.destination);
      o.start(t + dt);
      o.stop(t + dt + 0.2);
    }
  } catch { /* ignore */ }
}

function notify(m, conv) {
  if (m.uid === S.me.id || m.kind === 'system') return;
  const mention = mentionsUser(m.text, S.me);
  const threadMine = m.parentId && S.msgs.get(m.cid)?.list.find((x) => x.id === m.parentId)?.uid === S.me.id;
  if (!(conv.type === 'dm' || mention || threadMine)) return;
  if (conv.muted && !mention) return;
  if (presenceOf(S.me.id) === 'dnd') return;
  const looking = !document.hidden && document.hasFocus() && S.view === 'chat' && S.current === conv.id;
  if (looking && !m.parentId) return;
  blip();
  if (S.prefs.desktop !== false && 'Notification' in window && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    const u = S.users.get(m.uid);
    const title = conv.type === 'dm' ? (u?.name || '새 메시지') : `${u?.name || ''} · ${convTitle(conv.id)}`;
    const body = m.kind === 'call' ? '통화를 시작했습니다.' : (m.text || (m.files.length ? `📎 파일 ${m.files.length}개` : '')).slice(0, 200);
    try {
      const n = new Notification(title, { body, tag: `conv-${conv.id}` });
      n.onclick = () => { window.focus(); openConv(conv.id); if (m.parentId) openThread(m.parentId); n.close(); };
    } catch { /* ignore */ }
  }
}

// =====================================================================
// 실시간 이벤트
// =====================================================================
function updatePresenceDom(uid) {
  const p = presenceOf(uid);
  for (const el of $$(`[data-presence-uid="${uid}"]`)) el.className = el.className.replace(/\bp-\w+/, `p-${p}`);
  for (const el of $$(`[data-presence-text-uid="${uid}"]`)) {
    el.textContent = presenceLabel(p);
    el.className = el.className.replace(/\bp-text-\w+/, `p-text-${p}`);
  }
}

async function resync() {
  try {
    const d = await api('/api/bootstrap');
    applyBootstrap(d);
    S.msgs.clear();
    renderSidebar();
    renderTopbar();
    if (S.view === 'chat' && S.current) openConv(S.current);
    else renderMain();
    if (S.thread) openThread(S.thread.parentId);
  } catch (e) {
    if (e.status === 401) location.reload();
  }
}

function wireSocket() {
  socket.on('$open', () => {
    E.banner.hidden = true;
    if (reconnecting) resync();
    reconnecting = false;
  });
  socket.on('$close', () => {
    reconnecting = true;
    setTimeout(() => { if (!socket.open) E.banner.hidden = false; }, 1500);
  });
  socket.on('$kicked', () => { location.reload(); });

  socket.on('hello', (m) => {
    S.presence = new Map(Object.entries(m.presence).map(([k, v]) => [Number(k), v]));
    for (const uid of S.users.keys()) updatePresenceDom(uid);
  });

  socket.on('presence', ({ uid, p, lastSeen }) => {
    S.presence.set(uid, p);
    const u = S.users.get(uid);
    if (u && p === 'offline') u.lastSeen = lastSeen;
    updatePresenceDom(uid);
    if (S.view === 'org') S.orgRefresh?.();
  });

  socket.on('me.pref', ({ pref }) => { S.me.presencePref = pref; });

  socket.on('user.updated', ({ user }) => {
    S.users.set(user.id, user);
    if (user.id === S.me.id) Object.assign(S.me, user);
    resetUserIndex();
    renderSidebar();
    if (S.view === 'chat' && C.cid) renderChatHeader();
    if (S.panel === 'profile' && S.panelUid === user.id) openProfile(user.id);
    if (S.view === 'org') S.orgRefresh?.();
  });

  socket.on('org.updated', async () => {
    try {
      const d = await api('/api/directory');
      S.users = new Map(d.users.map((u) => [u.id, u]));
      S.depts = new Map(d.departments.map((x) => [x.id, x]));
      resetUserIndex();
      renderSidebar();
      if (S.view === 'org') renderMain();
    } catch { /* ignore */ }
  });

  socket.on('msg.new', async ({ msg, parent }) => {
    let conv = S.convs.get(msg.cid);
    if (!conv || !conv.isMember) {
      try { conv = await fetchConv(msg.cid); } catch { return; }
      if (!conv.isMember) return;
    }
    if (parent) updateCachedMessage(parent);
    if (msg.parentId) {
      if (S.thread && S.thread.parentId === msg.parentId && !S.thread.replies.some((r) => r.id === msg.id)) {
        S.thread.replies.push(msg);
        appendThreadReply(msg);
        if (parent) { S.thread.parent = parent; refreshMessage(parent.id); }
      }
      notify(msg, conv);
      return;
    }
    const s = S.msgs.get(msg.cid);
    if (s && s.loaded && !s.hasNewer && !s.list.some((x) => x.id === msg.id)) {
      s.list.push(msg);
      if (S.view === 'chat' && S.current === msg.cid && C.list) appendMessage(msg);
    }
    conv.lastMsgAt = msg.ts;
    if (msg.uid !== S.me.id && msg.kind !== 'system') {
      const looking = !document.hidden && S.view === 'chat' && S.current === msg.cid && C.stick !== false;
      if (looking) markConvRead(msg.cid);
      else {
        conv.unread++;
        if (conv.type === 'dm' || mentionsUser(msg.text, S.me)) conv.mentions++;
      }
    } else if (msg.uid === S.me.id) {
      conv.lastRead = Math.max(conv.lastRead, msg.id);
    }
    // 내가 보낸 메시지가 오면 '새 메시지' 구분선 제거
    if (msg.uid === S.me.id && S.current === msg.cid) { S.openLastRead = null; C.list?.querySelector('.new-divider')?.remove(); }
    typingStop(msg.cid, msg.parentId, msg.uid);
    renderSidebar();
    notify(msg, conv);
  });

  socket.on('msg.updated', ({ msg, parent }) => {
    updateCachedMessage(msg);
    if (parent) updateCachedMessage(parent);
  });

  socket.on('typing', ({ cid, uid, parentId }) => {
    const k = typingKey(cid, parentId);
    if (!S.typing.has(k)) S.typing.set(k, new Map());
    const map = S.typing.get(k);
    clearTimeout(map.get(uid));
    map.set(uid, setTimeout(() => typingStop(cid, parentId, uid), 6000));
    renderTyping();
  });

  socket.on('read', ({ cid, mid }) => {
    const conv = S.convs.get(cid);
    if (!conv) return;
    conv.lastRead = Math.max(conv.lastRead, mid);
    conv.unread = 0;
    conv.mentions = 0;
    renderSidebar();
  });

  const upsertConv = ({ conv }) => {
    const old = S.convs.get(conv.id);
    S.convs.set(conv.id, conv);
    if (old && S.current === conv.id) { conv.unread = 0; conv.mentions = 0; }
    renderSidebar();
    if (S.current === conv.id && S.view === 'chat') {
      if (old && old.isMember !== conv.isMember) renderChat();
      else renderChatHeader();
      if (S.panel === 'details') openDetails(S.detailsTab);
    }
  };
  socket.on('conv.new', upsertConv);
  socket.on('conv.updated', upsertConv);
  socket.on('conv.removed', ({ cid }) => {
    const conv = S.convs.get(cid);
    if (conv) { conv.isMember = false; if (conv.type !== 'channel') S.convs.delete(cid); }
    renderSidebar();
    if (S.current === cid) {
      if (conv && conv.type === 'channel') renderChat();
      else { toast('대화방에서 나갔습니다.'); openDefault(); }
    }
  });
}

function typingStop(cid, parentId, uid) {
  const map = S.typing.get(typingKey(cid, parentId));
  if (map?.has(uid)) { clearTimeout(map.get(uid)); map.delete(uid); renderTyping(); }
}

function updateCachedMessage(msg) {
  const s = S.msgs.get(msg.cid);
  if (s) {
    const i = s.list.findIndex((x) => x.id === msg.id);
    if (i >= 0) s.list[i] = msg;
  }
  if (S.thread) {
    if (S.thread.parent?.id === msg.id) S.thread.parent = msg;
    const j = S.thread.replies.findIndex((x) => x.id === msg.id);
    if (j >= 0) S.thread.replies[j] = msg;
  }
  if (S.view === 'chat' && (S.current === msg.cid || S.thread?.cid === msg.cid)) {
    if (msg.deleted && !msg.parentId && !msg.replyCount && S.current === msg.cid) {
      C.list?.querySelector(`.msg[data-mid="${msg.id}"]`) && renderMessages({ keepScroll: 'same' });
      if (S.thread?.parentId === msg.id) closePanel();
    } else {
      refreshMessage(msg.id);
    }
  }
}

// =====================================================================
// 자리 비움 감지 / 단축키
// =====================================================================
function setupIdle() {
  let last = Date.now();
  let idle = false;
  const IDLE_MS = 10 * 60e3;
  const activity = () => {
    last = Date.now();
    if (idle) { idle = false; socket.send('idle', { idle: false }); }
  };
  for (const ev of ['mousemove', 'keydown', 'mousedown', 'touchstart', 'wheel']) addEventListener(ev, activity, { passive: true });
  setInterval(() => {
    if (!idle && Date.now() - last > IDLE_MS) { idle = true; socket.send('idle', { idle: true }); }
  }, 30e3);
  socket.on('$open', () => { if (idle) socket.send('idle', { idle: true }); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { activity(); if (S.current && C.stick !== false) markConvRead(S.current); }
  });
  addEventListener('focus', () => { if (S.current && C.stick !== false) markConvRead(S.current); });
}

function setupShortcuts() {
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSwitcher(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && e.shiftKey) { e.preventDefault(); $('#search')?.focus(); }
    if (e.key === 'Escape' && S.panel && !document.querySelector('.modal-overlay,.popover')) closePanel();
    if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const { starred, channels, dms } = sortedConvs();
      const all = [...starred, ...channels, ...dms];
      const i = all.findIndex((c) => c.id === S.current);
      const next = all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length];
      if (next) { e.preventDefault(); openConv(next.id); }
    }
  });
}

// =====================================================================
// 전역 동작 등록
// =====================================================================
Object.assign(A, {
  openConv, openDM, openProfile, callUser, editStatus,
});

const refreshTimes = debounce(() => { if (S.view === 'chat' && C.list) renderMessages({ keepScroll: 'same' }); }, 100);
// 자정이 지나면 '오늘/어제' 표시 갱신
setInterval(() => { if (new Date().getHours() === 0 && new Date().getMinutes() === 0) refreshTimes(); }, 60e3);

boot();
