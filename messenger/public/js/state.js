// 앱 전역 상태 + 공용 헬퍼
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem('messenger.prefs')) || {}; } catch { return {}; }
}

export const S = {
  me: null,
  config: {},
  users: new Map(),
  depts: new Map(),
  convs: new Map(),
  presence: new Map(),
  calls: new Map(),
  msgs: new Map(),
  typing: new Map(),
  drafts: new Map(),
  current: null,
  view: 'chat',
  panel: null,
  thread: null,
  prefs: loadPrefs(),
  savePrefs() { localStorage.setItem('messenger.prefs', JSON.stringify(this.prefs)); },
};

// main.js에서 채워 넣는 동작 모음 (모듈 간 순환 참조 방지)
export const A = {};

export const presenceOf = (uid) => S.presence.get(uid) || 'offline';

let nameIndex = null;
export function userByName(name) {
  if (!nameIndex) {
    nameIndex = new Map();
    for (const u of S.users.values()) nameIndex.set(u.username.toLowerCase(), u);
  }
  return nameIndex.get(String(name).toLowerCase()) || null;
}
export function resetUserIndex() { nameIndex = null; }

export function dmOthers(conv) {
  return conv.members.filter((id) => id !== S.me.id);
}

export function convTitle(cid) {
  const c = S.convs.get(cid);
  if (!c) return '';
  if (c.type !== 'dm') return `#${c.name}`;
  const others = dmOthers(c);
  if (!others.length) return `${S.me.name} (나)`;
  return others.map((id) => S.users.get(id)?.name || '알 수 없음').join(', ');
}

export function deptPath(deptId) {
  const parts = [];
  let d = S.depts.get(deptId);
  const seen = new Set();
  while (d && !seen.has(d.id)) {
    seen.add(d.id);
    parts.unshift(d.name);
    d = S.depts.get(d.parentId);
  }
  return parts.join(' › ');
}

export function deptName(deptId) {
  return S.depts.get(deptId)?.name || '';
}

export const mdCtx = () => ({ userByName, me: S.me });
