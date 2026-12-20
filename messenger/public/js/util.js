// 공통 DOM/포맷 유틸리티

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 시간 ----------
const pad = (n) => String(n).padStart(2, '0');
export function fmtTime(ts) {
  const d = new Date(ts);
  const hr = d.getHours();
  return `${hr < 12 ? '오전' : '오후'} ${hr % 12 || 12}:${pad(d.getMinutes())}`;
}
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
export function sameDay(a, b) {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
export function fmtDay(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (sameDay(d, now)) return '오늘';
  if (sameDay(d, now.getTime() - 86400e3)) return '어제';
  const base = `${d.getMonth() + 1}월 ${d.getDate()}일 (${DAYS[d.getDay()]})`;
  return d.getFullYear() === now.getFullYear() ? base : `${d.getFullYear()}년 ${base}`;
}
export function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${fmtTime(ts)}`;
}
export function fmtShort(ts) {
  return sameDay(ts, Date.now()) ? fmtTime(ts) : fmtDay(ts).replace(/ \(.\)$/, '');
}
export function fmtAgo(ts) {
  if (!ts) return '';
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}일 전`;
  return fmtDateTime(ts).slice(0, 10);
}
export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${m}:${pad(sec)}`;
}
export function fmtDurationKo(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return [h && `${h}시간`, m && `${m}분`, `${sec}초`].filter(Boolean).join(' ');
}
export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

// ---------- 아바타 ----------
export function initials(name) {
  name = String(name || '?').trim();
  if (/^[가-힣]{3,4}$/.test(name)) return name.slice(-2);
  if (/^[가-힣]/.test(name)) return name.slice(0, 2);
  const parts = name.split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
}

export function avatar(user, size = 36, presence) {
  const el = h('div', {
    class: 'avatar', style: { width: `${size}px`, height: `${size}px`, background: user?.color || '#888', fontSize: `${Math.round(size * 0.38)}px` },
    title: user?.name || '',
  }, initials(user?.name));
  if (presence !== undefined && user) {
    el.append(h('span', { class: `presence-dot p-${presence}`, dataset: { presenceUid: user.id } }));
  }
  return el;
}

export function presenceLabel(p) {
  return { online: '대화 가능', away: '자리 비움', dnd: '방해 금지', offline: '오프라인' }[p] || '오프라인';
}

// ---------- 토스트 ----------
export function toast(msg, type = 'info', ms = 3500) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: `toast toast-${type}` }, msg);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

// ---------- 모달 ----------
export function modal({ title, body, actions = [], width = 520, onClose, className = '' }) {
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const footer = actions.length
    ? h('div', { class: 'modal-foot' }, actions.map((a) => h('button', {
      class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}`,
      onclick: async (e) => {
        if (!a.onClick) return close();
        e.currentTarget.disabled = true;
        try { const r = await a.onClick(close); if (r !== false) close(); } catch (err) { toast(err.message, 'error'); }
        finally { if (e.currentTarget) e.currentTarget.disabled = false; }
      },
    }, a.label)))
    : null;
  const box = h('div', { class: `modal ${className}`, style: { width: `min(${width}px, 94vw)` }, role: 'dialog' },
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'icon-btn', title: '닫기', onclick: close }, '✕')),
    h('div', { class: 'modal-body' }, body),
    footer);
  const overlay = h('div', { class: 'modal-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, box);
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => box.querySelector('input:not([type=checkbox]),textarea')?.focus(), 30);
  return { close, el: box };
}

export function confirmDialog(title, message, { okLabel = '확인', danger = false } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    modal({
      title, body: h('p', null, message), width: 420,
      actions: [{ label: '취소' }, { label: okLabel, primary: !danger, danger, onClick: () => { ok = true; } }],
      onClose: () => resolve(ok),
    });
  });
}

// ---------- 팝오버 메뉴 ----------
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
export function popover(anchor, content, { align = 'left', className = '', above = false } = {}) {
  closeMenu();
  const el = h('div', { class: `popover ${className}` }, content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth, hgt = el.offsetHeight;
  let left = align === 'right' ? r.right - w : r.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  let top = above ? r.top - hgt - 6 : r.bottom + 6;
  if (top + hgt > innerHeight - 8) top = Math.max(8, r.top - hgt - 6);
  if (top < 8) top = 8;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  openMenu = el;
  setTimeout(() => {
    const off = (e) => {
      if (!el.isConnected) return document.removeEventListener('mousedown', off, true);
      if (!el.contains(e.target)) { closeMenu(); document.removeEventListener('mousedown', off, true); }
    };
    document.addEventListener('mousedown', off, true);
  });
  return el;
}

export function menu(anchor, items, opts) {
  const el = popover(anchor, items.filter(Boolean).map((it) => it === '-'
    ? h('div', { class: 'menu-sep' })
    : h('button', {
      class: `menu-item ${it.danger ? 'danger' : ''} ${it.checked ? 'checked' : ''}`,
      onclick: () => { closeMenu(); it.onClick(); },
    }, it.icon ? h('span', { class: 'menu-icon' }, it.icon) : null, h('span', null, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null)), { ...opts, className: 'menu' });
  return el;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function fileIcon(mime = '', name = '') {
  const ext = name.split('.').pop().toLowerCase();
  if (mime.startsWith('image/')) return '🖼️';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('audio/')) return '🎵';
  if (mime === 'application/pdf' || ext === 'pdf') return '📕';
  if (['xls', 'xlsx', 'csv', 'cell'].includes(ext)) return '📗';
  if (['doc', 'docx', 'hwp', 'hwpx', 'txt', 'rtf'].includes(ext)) return '📘';
  if (['ppt', 'pptx', 'show'].includes(ext)) return '📙';
  if (['zip', '7z', 'rar', 'tar', 'gz', 'alz', 'egg'].includes(ext)) return '🗜️';
  return '📄';
}
