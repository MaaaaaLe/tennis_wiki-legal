// 조직도 화면 + 프로필 패널
import { h, avatar, presenceLabel, fmtAgo, toast } from './util.js';
import { S, A, presenceOf, deptPath, deptName } from './state.js';

const UNASSIGNED = '__none__';

function tree() {
  const children = new Map();
  const roots = [];
  for (const d of S.depts.values()) {
    if (d.parentId && S.depts.has(d.parentId)) {
      if (!children.has(d.parentId)) children.set(d.parentId, []);
      children.get(d.parentId).push(d);
    } else roots.push(d);
  }
  const sort = (a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, 'ko');
  roots.sort(sort);
  for (const list of children.values()) list.sort(sort);
  return { roots, children };
}

function activeUsers() {
  return [...S.users.values()].filter((u) => u.active);
}

const PRES_ORDER = { online: 0, dnd: 1, away: 2, offline: 3 };
const userSort = (a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, 'ko');

export function renderOrg(container) {
  const { roots, children } = tree();
  const users = activeUsers();
  const byDept = new Map();
  for (const u of users) {
    const k = u.deptId && S.depts.has(u.deptId) ? u.deptId : UNASSIGNED;
    if (!byDept.has(k)) byDept.set(k, []);
    byDept.get(k).push(u);
  }
  // 하위 부서 포함 인원 수
  const subtree = new Map();
  const collect = (id) => {
    if (subtree.has(id)) return subtree.get(id);
    let list = [...(byDept.get(id) || [])];
    for (const c of children.get(id) || []) list = list.concat(collect(c.id));
    subtree.set(id, list);
    return list;
  };
  for (const r of roots) collect(r.id);

  const st = S.orgState || (S.orgState = { sel: null, open: new Set(roots.map((r) => r.id)), q: '', onlineOnly: false });
  const listEl = h('div', { class: 'org-members' });
  const treeEl = h('div', { class: 'org-tree' });

  const onlineCount = (list) => list.filter((u) => presenceOf(u.id) !== 'offline').length;

  const node = (d, depth) => {
    const kids = children.get(d.id) || [];
    const list = subtree.get(d.id) || collect(d.id);
    const open = st.open.has(d.id);
    const row = h('div', {
      class: `org-node ${st.sel === d.id ? 'active' : ''}`, style: { paddingLeft: `${8 + depth * 14}px` },
      onclick: () => { st.sel = d.id; st.q = ''; search.value = ''; if (kids.length) st.open.add(d.id); renderTree(); renderList(); },
    },
    h('span', {
      class: `caret ${kids.length ? '' : 'empty'}`,
      onclick: (e) => { e.stopPropagation(); open ? st.open.delete(d.id) : st.open.add(d.id); renderTree(); },
    }, kids.length ? h('span', { class: `chev ${open ? 'open' : ''}` }) : ''),
    h('span', { class: 'org-node-name' }, d.name),
    h('span', { class: 'org-count' }, `${onlineCount(list)}/${list.length}`));
    const out = [row];
    if (open) for (const k of kids) out.push(...node(k, depth + 1));
    return out;
  };

  const renderTree = () => {
    const all = h('div', {
      class: `org-node ${st.sel === null ? 'active' : ''}`, onclick: () => { st.sel = null; renderTree(); renderList(); },
    }, h('span', { class: 'caret empty' }), h('span', { class: 'org-node-name' }, '전체'), h('span', { class: 'org-count' }, `${onlineCount(users)}/${users.length}`));
    const nodes = [all];
    for (const r of roots) nodes.push(...node(r, 0));
    if (byDept.has(UNASSIGNED)) {
      const l = byDept.get(UNASSIGNED);
      nodes.push(h('div', { class: `org-node ${st.sel === UNASSIGNED ? 'active' : ''}`, onclick: () => { st.sel = UNASSIGNED; renderTree(); renderList(); } },
        h('span', { class: 'caret empty' }), h('span', { class: 'org-node-name muted' }, '부서 미지정'), h('span', { class: 'org-count' }, `${onlineCount(l)}/${l.length}`)));
    }
    treeEl.replaceChildren(...nodes);
  };

  const card = (u) => {
    const p = presenceOf(u.id);
    return h('div', { class: 'org-card', onclick: () => A.openProfile(u.id) },
      avatar(u, 44, p),
      h('div', { class: 'org-card-info' },
        h('div', { class: 'org-card-name' }, u.name, u.title ? h('span', { class: 'org-card-title' }, u.title) : null),
        h('div', { class: 'org-card-sub' }, deptName(u.deptId) || '부서 미지정', u.ext ? ` · ☎ ${u.ext}` : ''),
        u.statusText || u.statusEmoji ? h('div', { class: 'org-card-status' }, `${u.statusEmoji} ${u.statusText}`.trim()) : h('div', { class: `org-card-status p-text-${p}`, dataset: { presenceTextUid: u.id } }, presenceLabel(p))),
      h('div', { class: 'org-card-actions' },
        h('button', { class: 'icon-btn', title: '메시지 보내기', onclick: (e) => { e.stopPropagation(); A.openDM([u.id]); } }, '💬'),
        u.id !== S.me.id ? h('button', { class: 'icon-btn', title: '음성 통화', onclick: (e) => { e.stopPropagation(); A.callUser(u.id, 'audio'); } }, '📞') : null));
  };

  const filter = (list) => {
    let out = list;
    if (st.onlineOnly) out = out.filter((u) => presenceOf(u.id) !== 'offline');
    return out.sort((a, b) => userSort(a, b));
  };

  const renderList = () => {
    const q = st.q.trim().toLowerCase();
    const sections = [];
    if (q) {
      const found = filter(users.filter((u) => `${u.name} ${u.username} ${u.title} ${deptPath(u.deptId)} ${u.ext} ${u.phone} ${u.email} ${u.empNo}`.toLowerCase().includes(q)));
      sections.push(h('div', { class: 'org-section-title' }, `검색 결과 ${found.length}명`));
      sections.push(h('div', { class: 'org-grid' }, found.slice(0, 300).map(card)));
    } else if (st.sel === null) {
      // 전체: 최상위 부서별로 묶어서 표시
      for (const r of roots) {
        const l = filter(collect(r.id).slice());
        if (!l.length) continue;
        sections.push(h('div', { class: 'org-section-title' }, r.name, h('span', { class: 'muted' }, ` ${l.length}명`)));
        sections.push(h('div', { class: 'org-grid' }, l.slice(0, 200).map(card)));
      }
      const none = filter((byDept.get(UNASSIGNED) || []).slice());
      if (none.length) {
        sections.push(h('div', { class: 'org-section-title' }, '부서 미지정', h('span', { class: 'muted' }, ` ${none.length}명`)));
        sections.push(h('div', { class: 'org-grid' }, none.map(card)));
      }
    } else if (st.sel === UNASSIGNED) {
      const l = filter((byDept.get(UNASSIGNED) || []).slice());
      sections.push(h('div', { class: 'org-section-title' }, '부서 미지정'), h('div', { class: 'org-grid' }, l.map(card)));
    } else {
      // 선택 부서 + 하위 부서 섹션
      const walk = (id, depth) => {
        const d = S.depts.get(id);
        const l = filter((byDept.get(id) || []).slice());
        if (l.length || depth === 0) {
          sections.push(h('div', { class: 'org-section-title' }, depth === 0 ? deptPath(id) : d.name, h('span', { class: 'muted' }, ` ${l.length}명`)));
          sections.push(l.length ? h('div', { class: 'org-grid' }, l.map(card)) : h('div', { class: 'muted pad' }, '소속 인원이 없습니다.'));
        }
        for (const c of children.get(id) || []) walk(c.id, depth + 1);
      };
      walk(st.sel, 0);
    }
    if (!sections.length) sections.push(h('div', { class: 'empty-state' }, '표시할 임직원이 없습니다. 관리자 메뉴에서 조직도를 가져오세요.'));
    listEl.replaceChildren(...sections);
  };

  const search = h('input', {
    class: 'input', type: 'search', placeholder: '이름, 부서, 직급, 내선번호로 검색', value: st.q,
    oninput: (e) => { st.q = e.target.value; renderList(); },
  });
  const online = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.onlineOnly, onchange: (e) => { st.onlineOnly = e.target.checked; renderTree(); renderList(); } }), ' 접속 중인 사람만');

  container.replaceChildren(
    h('div', { class: 'view-head' },
      h('div', { class: 'view-title' }, '📇 조직도'),
      h('div', { class: 'view-sub muted' }, `임직원 ${users.length}명 · 접속 ${onlineCount(users)}명`)),
    h('div', { class: 'org-toolbar' }, search, online),
    h('div', { class: 'org-layout' }, treeEl, listEl));
  renderTree();
  renderList();
  // 실시간 상태 반영을 위해 외부에서 다시 그릴 수 있도록
  S.orgRefresh = () => { renderTree(); renderList(); };
}

export function profileView(uid) {
  const u = S.users.get(uid);
  if (!u) return h('div', { class: 'pad' }, '사용자를 찾을 수 없습니다.');
  const p = presenceOf(uid);
  const me = uid === S.me.id;
  const row = (label, value, href) => value ? h('div', { class: 'prof-row' }, h('div', { class: 'prof-label' }, label), href ? h('a', { href }, value) : h('div', null, value)) : null;
  return h('div', { class: 'profile' },
    h('div', { class: 'prof-avatar' }, avatar(u, 160)),
    h('div', { class: 'prof-name' }, u.name, u.isAdmin ? h('span', { class: 'badge' }, '관리자') : null),
    h('div', { class: 'prof-title' }, [u.title, deptName(u.deptId)].filter(Boolean).join(' · ')),
    h('div', { class: 'prof-presence' }, h('span', { class: `presence-dot inline p-${p}`, dataset: { presenceUid: uid } }), h('span', { dataset: { presenceTextUid: uid } }, presenceLabel(p)),
      p === 'offline' && u.lastSeen ? h('span', { class: 'muted' }, ` · ${fmtAgo(u.lastSeen)} 접속`) : null),
    u.statusText || u.statusEmoji ? h('div', { class: 'prof-status' }, `${u.statusEmoji} ${u.statusText}`.trim()) : null,
    h('div', { class: 'prof-actions' },
      h('button', { class: 'btn', onclick: () => A.openDM([uid]) }, me ? '📝 나에게 메모' : '💬 메시지'),
      me ? h('button', { class: 'btn', onclick: () => A.editStatus() }, '😀 상태 설정') : [
        h('button', { class: 'btn', onclick: () => A.callUser(uid, 'audio') }, '📞 음성'),
        h('button', { class: 'btn', onclick: () => A.callUser(uid, 'video') }, '📹 영상'),
      ]),
    h('div', { class: 'prof-section' },
      row('부서', deptPath(u.deptId)),
      row('직급/직책', u.title),
      row('아이디', `@${u.username}`),
      row('사번', u.empNo),
      row('이메일', u.email, u.email ? `mailto:${u.email}` : null),
      row('휴대폰', u.phone, u.phone ? `tel:${u.phone}` : null),
      row('내선번호', u.ext)),
    !u.active ? h('div', { class: 'warn' }, '비활성화된 계정입니다.') : null,
    h('button', { class: 'link-btn', onclick: () => { navigator.clipboard?.writeText(`@${u.username}`); toast('멘션을 복사했습니다.'); } }, '멘션 복사'));
}
