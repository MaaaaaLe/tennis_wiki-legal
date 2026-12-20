// 관리자 화면: 조직도 가져오기, 사용자 관리, 현황
import { h, modal, toast, avatar, fmtSize, confirmDialog } from './util.js';
import { api } from './api.js';

const SAMPLE_CSV = `username,name,department,title,email,phone,ext,emp_no
kim.cs,김철수,경영지원본부/인사팀,팀장,kim.cs@corp.local,010-1234-5678,1201,20150001
lee.yh,이영희,경영지원본부/인사팀,대리,lee.yh@corp.local,,1202,20190012`;

export function openAdmin(S) {
  const tabs = h('div', { class: 'tabs' });
  const body = h('div', { class: 'admin-body' });
  const pages = { import: importPage, users: usersPage, stats: statsPage };
  const names = { import: '조직도 가져오기', users: '사용자 관리', stats: '현황' };
  const show = (k) => {
    [...tabs.children].forEach((b) => b.classList.toggle('active', b.dataset.k === k));
    body.replaceChildren(pages[k](S));
  };
  for (const k of Object.keys(pages)) tabs.append(h('button', { class: 'tab', dataset: { k }, onclick: () => show(k) }, names[k]));
  modal({ title: '관리자', width: 820, body: h('div', null, tabs, body) });
  show('import');
}

function importPage() {
  const ta = h('textarea', { class: 'input mono', rows: 12, placeholder: 'CSV 또는 JSON 내용을 붙여넣거나 파일을 선택하세요.' });
  const file = h('input', {
    type: 'file', accept: '.csv,.json,.txt',
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const buf = await f.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      // 엑셀에서 저장한 CP949(EUC-KR) CSV 대응
      if (text.includes('\uFFFD')) {
        try { text = new TextDecoder('euc-kr').decode(buf); } catch { /* ignore */ }
      }
      ta.value = text;
    },
  });
  const deact = h('input', { type: 'checkbox' });
  const result = h('div', { class: 'admin-result' });
  const run = async () => {
    if (!ta.value.trim()) return toast('가져올 내용을 입력하세요.', 'error');
    if (deact.checked && !(await confirmDialog('퇴사자 비활성화', '목록에 없는 사용자(관리자 제외)를 모두 비활성화합니다. 계속할까요?', { danger: true, okLabel: '계속' }))) return;
    try {
      const { summary } = await api('/api/admin/import', { method: 'POST', body: { text: ta.value, deactivateMissing: deact.checked } });
      result.replaceChildren(h('div', null,
        h('div', { class: 'ok' }, `완료: 신규 ${summary.created}명, 갱신 ${summary.updated}명, 비활성 ${summary.deactivated}명, 부서 ${summary.departments}개 처리`),
        summary.errors.length ? h('ul', { class: 'errors' }, summary.errors.slice(0, 50).map((e) => h('li', null, e))) : null));
      toast('조직도를 반영했습니다.');
    } catch (e) {
      result.replaceChildren(h('div', { class: 'err' }, e.message));
    }
  };
  return h('div', { class: 'stack' },
    h('p', { class: 'muted' }, '인사 시스템에서 내보낸 CSV(엑셀) 또는 JSON으로 부서/임직원을 일괄 등록·갱신합니다. 아이디(username)를 기준으로 기존 사용자를 갱신하며, 새 사용자는 기본 비밀번호로 생성되어 첫 로그인 시 변경해야 합니다.'),
    h('details', null, h('summary', null, 'CSV 형식 예시'), h('pre', { class: 'code-block' }, SAMPLE_CSV),
      h('p', { class: 'muted' }, 'department 열은 "본부/팀/파트"처럼 / 로 구분하면 부서 트리가 자동 생성됩니다. 헤더는 한글(아이디, 이름, 부서, 직급, 이메일, 휴대폰, 내선, 사번)도 인식합니다. 서버 설정(org.syncFile / org.syncUrl)으로 자동 동기화도 가능합니다.')),
    file, ta,
    h('label', { class: 'check' }, deact, ' 목록에 없는 사용자는 비활성화 (퇴사자 처리)'),
    h('div', null, h('button', { class: 'btn btn-primary', onclick: run }, '가져오기 실행')),
    result);
}

function usersPage(S) {
  const q = h('input', { class: 'input', placeholder: '이름/아이디/부서 검색' });
  const list = h('div', { class: 'admin-users' });
  const deptName = (id) => S.depts.get(id)?.name || '';
  const render = () => {
    const term = q.value.trim().toLowerCase();
    const users = [...S.users.values()].filter((u) => !term || `${u.name} ${u.username} ${deptName(u.deptId)} ${u.title}`.toLowerCase().includes(term)).slice(0, 200);
    list.replaceChildren(...users.map((u) => h('div', { class: `admin-user ${u.active ? '' : 'inactive'}` },
      avatar(u, 32),
      h('div', { class: 'grow' }, h('b', null, u.name), ` @${u.username}`, h('div', { class: 'muted small' }, [deptName(u.deptId), u.title].filter(Boolean).join(' · '), u.active ? '' : ' · 비활성', u.isAdmin ? ' · 관리자' : '')),
      h('button', {
        class: 'btn btn-sm', onclick: async () => {
          if (!(await confirmDialog('비밀번호 초기화', `${u.name} 님의 비밀번호를 임시 비밀번호로 초기화할까요?`))) return;
          try {
            const r = await api(`/api/admin/users/${u.id}`, { method: 'POST', body: { resetPassword: true } });
            modal({ title: '임시 비밀번호', width: 400, body: h('div', null, h('p', null, `${u.name} 님의 임시 비밀번호입니다. 첫 로그인 시 변경해야 합니다.`), h('pre', { class: 'code-block big' }, r.password)), actions: [{ label: '확인', primary: true }] });
          } catch (e) { toast(e.message, 'error'); }
        },
      }, '비밀번호 초기화'),
      h('button', {
        class: 'btn btn-sm', onclick: async () => {
          try { await api(`/api/admin/users/${u.id}`, { method: 'POST', body: { isAdmin: !u.isAdmin } }); u.isAdmin = !u.isAdmin; render(); } catch (e) { toast(e.message, 'error'); }
        },
      }, u.isAdmin ? '관리자 해제' : '관리자 지정'),
      h('button', {
        class: `btn btn-sm ${u.active ? 'btn-danger-outline' : ''}`, onclick: async () => {
          if (u.active && !(await confirmDialog('계정 비활성화', `${u.name} 님의 계정을 비활성화할까요? 즉시 로그아웃됩니다.`, { danger: true }))) return;
          try { await api(`/api/admin/users/${u.id}`, { method: 'POST', body: { active: !u.active } }); u.active = !u.active; render(); } catch (e) { toast(e.message, 'error'); }
        },
      }, u.active ? '비활성화' : '활성화'))));
  };
  q.addEventListener('input', render);
  render();
  return h('div', { class: 'stack' }, q, list);
}

function statsPage() {
  const box = h('div', { class: 'stats-grid' }, '불러오는 중…');
  api('/api/admin/stats').then((s) => {
    const card = (label, value) => h('div', { class: 'stat-card' }, h('div', { class: 'stat-value' }, value), h('div', { class: 'stat-label' }, label));
    box.replaceChildren(
      card('활성 사용자', s.users.toLocaleString()),
      card('현재 접속자', s.onlineUsers.toLocaleString()),
      card('접속 세션', s.connections.toLocaleString()),
      card('진행 중 통화', s.activeCalls.toLocaleString()),
      card('채널', s.channels.toLocaleString()),
      card('메시지', s.messages.toLocaleString()),
      card('파일', `${s.files.c.toLocaleString()}개 / ${fmtSize(s.files.s)}`),
    );
  }).catch((e) => box.replaceChildren(e.message));
  return box;
}
