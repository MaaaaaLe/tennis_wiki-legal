'use strict';
// 데이터 접근/직렬화 공통 함수
const db = require('./db');

const COLORS = ['#e8912d', '#2bac76', '#1264a3', '#e01e5a', '#4a154b', '#36c5f0', '#9c27b0',
  '#00897b', '#5d4037', '#3949ab', '#c2185b', '#7cb342', '#f4511e', '#546e7a'];

function colorFor(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

function publicUser(u) {
  return {
    id: u.id, username: u.username, name: u.name, deptId: u.dept_id, title: u.title || '',
    email: u.email || '', phone: u.phone || '', ext: u.ext || '', empNo: u.emp_no || '',
    color: u.color || colorFor(u.username), statusText: u.status_text || '', statusEmoji: u.status_emoji || '',
    active: !!u.active, isAdmin: !!u.is_admin, lastSeen: u.last_seen || null, sort: u.sort || 0,
    authSource: u.auth_source || 'local',
  };
}

function departments() {
  return db.all('SELECT * FROM departments ORDER BY sort, name')
    .map((d) => ({ id: d.id, name: d.name, parentId: d.parent_id, sort: d.sort }));
}

function getUser(id) { return db.get('SELECT * FROM users WHERE id = ?', id); }
function getConv(id) { return db.get('SELECT * FROM conversations WHERE id = ?', id); }
function getMember(cid, uid) { return db.get('SELECT * FROM members WHERE conv_id = ? AND user_id = ?', cid, uid); }
function memberIds(cid) { return db.all('SELECT user_id FROM members WHERE conv_id = ?', cid).map((r) => r.user_id); }
function canRead(conv, uid) { return !!conv && (conv.type === 'channel' || !!getMember(conv.id, uid)); }

function convView(conv, uid) {
  const m = getMember(conv.id, uid);
  const lastRead = m ? m.last_read : 0;
  const stats = db.get(
    `SELECT COUNT(*) AS c FROM messages
     WHERE conv_id = ? AND id > ? AND parent_id IS NULL AND deleted = 0 AND kind != 'system'
       AND (user_id IS NULL OR user_id != ?)`, conv.id, lastRead, uid);
  let mentions = 0;
  if (stats.c > 0) {
    const me = getUser(uid);
    mentions = db.get(
      `SELECT COUNT(*) AS c FROM messages
       WHERE conv_id = ? AND id > ? AND deleted = 0 AND (user_id IS NULL OR user_id != ?)
         AND (text LIKE ? OR text LIKE '%@channel%' OR text LIKE '%@here%' OR text LIKE '%@전체%')`,
      conv.id, lastRead, uid, `%@${me.username}%`).c;
  }
  const last = db.get('SELECT MAX(created_at) AS t FROM messages WHERE conv_id = ? AND deleted = 0', conv.id);
  return {
    id: conv.id, type: conv.type, name: conv.name || '', topic: conv.topic || '',
    createdBy: conv.created_by, createdAt: conv.created_at, isDefault: !!conv.is_default,
    members: memberIds(conv.id), isMember: !!m, lastRead,
    unread: stats.c, mentions: conv.type === 'dm' ? stats.c : mentions,
    starred: !!(m && m.starred), muted: !!(m && m.muted), hidden: !!(m && m.hidden),
    lastMsgAt: last.t || conv.created_at,
  };
}

function fileView(f) {
  return { id: f.id, name: f.name, mime: f.mime, size: f.size, width: f.width, height: f.height, createdAt: f.created_at, uploaderId: f.uploader_id, messageId: f.message_id };
}

function serializeMessages(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const qs = db.marks(ids.length);
  const reacts = db.all(`SELECT message_id, emoji, user_id FROM reactions WHERE message_id IN (${qs}) ORDER BY created_at`, ...ids);
  const files = db.all(`SELECT * FROM files WHERE message_id IN (${qs}) ORDER BY id`, ...ids);
  const replies = db.all(
    `SELECT parent_id, COUNT(*) AS c, MAX(created_at) AS last FROM messages
     WHERE parent_id IN (${qs}) AND deleted = 0 GROUP BY parent_id`, ...ids);
  const replyUsers = db.all(
    `SELECT parent_id, user_id, MAX(id) AS mx FROM messages WHERE parent_id IN (${qs}) AND deleted = 0
     GROUP BY parent_id, user_id ORDER BY mx DESC`, ...ids);

  const byId = new Map();
  for (const r of rows) {
    byId.set(r.id, {
      id: r.id, cid: r.conv_id, uid: r.user_id, parentId: r.parent_id, kind: r.kind,
      text: r.deleted ? '' : r.text, meta: r.meta ? JSON.parse(r.meta) : null,
      ts: r.created_at, editedTs: r.edited_at, deleted: !!r.deleted,
      replyCount: 0, lastReplyTs: null, replyUsers: [], reactions: [], files: [],
    });
  }
  for (const r of reacts) {
    const m = byId.get(r.message_id);
    let g = m.reactions.find((x) => x.emoji === r.emoji);
    if (!g) { g = { emoji: r.emoji, users: [] }; m.reactions.push(g); }
    g.users.push(r.user_id);
  }
  for (const f of files) {
    const m = byId.get(f.message_id);
    if (!m.deleted) m.files.push(fileView(f));
  }
  for (const r of replies) {
    const m = byId.get(r.parent_id);
    m.replyCount = r.c; m.lastReplyTs = r.last;
  }
  for (const r of replyUsers) {
    const m = byId.get(r.parent_id);
    if (m.replyUsers.length < 5) m.replyUsers.push(r.user_id);
  }
  return rows.map((r) => byId.get(r.id));
}

function messageById(id) {
  const r = db.get('SELECT * FROM messages WHERE id = ?', id);
  return r ? serializeMessages([r])[0] : null;
}

function addMember(cid, uid) {
  db.run('INSERT OR IGNORE INTO members (conv_id, user_id, joined_at, last_read) VALUES (?,?,?,(SELECT COALESCE(MAX(id),0) FROM messages WHERE conv_id = ?))',
    cid, uid, Date.now(), cid);
}

function joinDefaultChannels(uid) {
  for (const c of db.all('SELECT id FROM conversations WHERE is_default = 1')) addMember(c.id, uid);
}

module.exports = {
  colorFor, UserError, fail, publicUser, departments, getUser, getConv, getMember, memberIds,
  canRead, convView, serializeMessages, messageById, fileView, addMember, joinDefaultChannels,
};
