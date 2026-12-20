'use strict';
// 실시간 처리: 접속/상태(presence), 메시지, 채널, 통화 시그널링
const crypto = require('node:crypto');
const db = require('./db');
const M = require('./model');

const { fail, UserError } = M;

const conns = new Map();   // connId -> conn
const byUser = new Map();  // uid -> Set<conn>
const lastPresence = new Map();
const calls = new Map();   // callId -> call
let connSeq = 0;

// ---------------- 전송 ----------------
function sendConn(c, obj) { c.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
function sendUser(uid, obj) {
  const set = byUser.get(uid);
  if (!set) return;
  const s = JSON.stringify(obj);
  for (const c of set) sendConn(c, s);
}
function sendUsers(uids, obj) {
  const s = JSON.stringify(obj);
  for (const uid of uids) for (const c of byUser.get(uid) || []) sendConn(c, s);
}
function sendConv(cid, obj) { sendUsers(M.memberIds(cid), obj); }
function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const c of conns.values()) sendConn(c, s);
}

// ---------------- 상태 ----------------
function presenceOf(uid) {
  const set = byUser.get(uid);
  if (!set || !set.size) return 'offline';
  const u = M.getUser(uid);
  if (u && u.presence_pref === 'dnd') return 'dnd';
  if (u && u.presence_pref === 'away') return 'away';
  for (const c of set) if (!c.idle) return 'online';
  return 'away';
}

function updatePresence(uid) {
  const p = presenceOf(uid);
  if (lastPresence.get(uid) === p) return;
  lastPresence.set(uid, p);
  const now = Date.now();
  if (p === 'offline') db.run('UPDATE users SET last_seen = ? WHERE id = ?', now, uid);
  broadcast({ t: 'presence', uid, p, lastSeen: now });
}

function presenceMap() {
  const out = {};
  for (const [uid, p] of lastPresence) if (p !== 'offline') out[uid] = p;
  return out;
}

// 다른 창/끊긴 연결에서 참여 중인 통화는 정리하고, 같은 연결에서 참여 중이면 거부
function releaseOtherCalls(c, exceptCallId) {
  for (const call of [...calls.values()]) {
    const p = call.participants.get(c.uid);
    if (!p || call.id === exceptCallId) continue;
    if (p.connId === c.id) fail('이미 다른 통화에 참여 중입니다.');
    const old = conns.get(p.connId);
    if (old) sendConn(old, { t: 'call.ended', callId: call.id, reason: '다른 창에서 새 통화를 시작했습니다.' });
    leaveCall(call, c.uid);
  }
}

// ---------------- 접속 ----------------
function attach(ws, user) {
  const c = { id: ++connSeq, uid: user.id, ws, idle: false };
  conns.set(c.id, c);
  if (!byUser.has(user.id)) byUser.set(user.id, new Set());
  byUser.get(user.id).add(c);

  ws.on('message', (raw) => handle(c, raw));
  ws.on('close', () => {
    conns.delete(c.id);
    byUser.get(c.uid)?.delete(c);
    for (const call of [...calls.values()]) {
      const p = call.participants.get(c.uid);
      if (p && p.connId === c.id) leaveCall(call, c.uid);
    }
    updatePresence(c.uid);
  });

  sendConn(c, { t: 'hello', connId: c.id, presence: presenceMap(), calls: activeCallsFor(user.id) });
  updatePresence(user.id);
}

function disconnectUser(uid) {
  for (const c of [...(byUser.get(uid) || [])]) c.ws.close(4001);
}

async function handle(c, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (!m || typeof m.t !== 'string') return;
  const fn = handlers[m.t];
  try {
    const user = M.getUser(c.uid);
    if (!user || !user.active) { c.ws.close(4001); return; }
    if (!fn) fail('알 수 없는 요청');
    const data = await fn(c, m, user);
    if (m.rid) sendConn(c, { t: 'ack', rid: m.rid, ok: true, data: data ?? null });
  } catch (e) {
    if (!(e instanceof UserError)) console.error('[ws]', m.t, e);
    if (m.rid) sendConn(c, { t: 'ack', rid: m.rid, ok: false, error: e instanceof UserError ? e.message : '서버 오류가 발생했습니다.' });
  }
}

// ---------------- 공통 동작 ----------------
const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(Number).filter((x) => Number.isInteger(x) && x > 0))] : []);

function requireConv(cid, uid, { write = false } = {}) {
  const conv = M.getConv(Number(cid));
  if (!conv) fail('대화방을 찾을 수 없습니다.');
  const mem = M.getMember(conv.id, uid);
  if (!mem && !(conv.type === 'channel' && !write)) fail('대화방 멤버가 아닙니다.');
  return { conv, mem };
}

function postMessage({ cid, uid, text = '', parentId = null, kind = 'text', meta = null, fileIds = [] }) {
  const now = Date.now();
  const id = db.tx(() => {
    const r = db.run('INSERT INTO messages (conv_id, user_id, parent_id, kind, text, meta, created_at) VALUES (?,?,?,?,?,?,?)',
      cid, uid ?? null, parentId ?? null, kind, text, meta ? JSON.stringify(meta) : null, now);
    const mid = Number(r.lastInsertRowid);
    for (const fid of fileIds) {
      const res = db.run('UPDATE files SET message_id = ? WHERE id = ? AND uploader_id = ? AND message_id IS NULL', mid, fid, uid);
      if (!res.changes) fail('첨부 파일을 찾을 수 없습니다.');
    }
    if (uid && !parentId) db.run('UPDATE members SET last_read = ? WHERE conv_id = ? AND user_id = ?', mid, cid, uid);
    return mid;
  });

  // 숨긴 DM은 새 메시지가 오면 다시 표시
  const hidden = db.all('SELECT user_id FROM members WHERE conv_id = ? AND hidden = 1', cid).map((r) => r.user_id);
  if (hidden.length) {
    db.run('UPDATE members SET hidden = 0 WHERE conv_id = ?', cid);
    const conv = M.getConv(cid);
    for (const u of hidden) sendUser(u, { t: 'conv.new', conv: M.convView(conv, u) });
  }

  const msg = M.messageById(id);
  const parent = parentId ? M.messageById(parentId) : null;
  sendConv(cid, { t: 'msg.new', msg, parent });
  return msg;
}

function systemMessage(cid, uid, text, meta) {
  return postMessage({ cid, uid, text, kind: 'system', meta });
}

function pushConvToMembers(conv, extraUids = []) {
  for (const uid of new Set([...M.memberIds(conv.id), ...extraUids])) {
    sendUser(uid, { t: 'conv.updated', conv: M.convView(conv, uid) });
  }
}

function validName(name) {
  name = str(name, 80).trim().replace(/^#/, '').replace(/\s+/g, '-');
  if (!name) fail('채널 이름을 입력하세요.');
  if (/[<>"'`]/.test(name)) fail('채널 이름에 사용할 수 없는 문자가 있습니다.');
  return name;
}

// ---------------- 통화 ----------------
function callView(call) {
  return {
    id: call.id, cid: call.cid, kind: call.kind, startedBy: call.startedBy, startedAt: call.startedAt,
    participants: [...call.participants.keys()], media: Object.fromEntries(call.media),
  };
}

function activeCallsFor(uid) {
  const out = [];
  for (const call of calls.values()) {
    const conv = M.getConv(call.cid);
    if (conv && M.canRead(conv, uid)) out.push(callView(call));
  }
  return out;
}

function updateCallMessage(call, patch) {
  const row = db.get('SELECT meta FROM messages WHERE id = ?', call.messageId);
  if (!row) return;
  const meta = { ...JSON.parse(row.meta || '{}'), ...patch };
  db.run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify(meta), call.messageId);
  sendConv(call.cid, { t: 'msg.updated', msg: M.messageById(call.messageId) });
}

function endCall(call, status) {
  if (!calls.has(call.id)) return;
  calls.delete(call.id);
  clearTimeout(call.ringTimer);
  const endedAt = Date.now();
  const answered = call.everJoined.size > 1;
  updateCallMessage(call, {
    status: status || (answered ? 'ended' : 'missed'), endedAt,
    duration: answered ? endedAt - (call.answeredAt || call.startedAt) : 0,
    participants: [...call.everJoined],
  });
  for (const uid of call.participants.keys()) sendUser(uid, { t: 'call.ended', callId: call.id });
  sendConv(call.cid, { t: 'call.ended', callId: call.id, cid: call.cid });
}

function leaveCall(call, uid) {
  if (!call.participants.delete(uid)) return;
  call.media.delete(uid);
  const conv = M.getConv(call.cid);
  const n = call.participants.size;
  if (n === 0 || (conv && conv.type === 'dm' && n === 1 && call.everJoined.size > 1)) {
    endCall(call);
    return;
  }
  sendConv(call.cid, { t: 'call.update', call: callView(call) });
}

function joinCall(c, call) {
  const prev = call.participants.get(c.uid);
  if (prev && prev.connId !== c.id) {
    const old = conns.get(prev.connId);
    if (old) sendConn(old, { t: 'call.ended', callId: call.id, reason: '다른 창에서 통화에 참여했습니다.' });
  }
  const others = [...call.participants.keys()].filter((u) => u !== c.uid);
  call.participants.set(c.uid, { connId: c.id, joinedAt: Date.now() });
  call.everJoined.add(c.uid);
  if (call.everJoined.size > 1 && !call.answeredAt) {
    call.answeredAt = Date.now();
    clearTimeout(call.ringTimer);
    updateCallMessage(call, { status: 'ongoing', answeredAt: call.answeredAt });
  }
  sendConv(call.cid, { t: 'call.update', call: callView(call) });
  return { call: callView(call), peers: others };
}

// ---------------- 핸들러 ----------------
const handlers = {
  ping: () => ({ now: Date.now() }),

  'msg.send': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: false });
    if (!M.getMember(conv.id, user.id)) {
      if (conv.type !== 'channel') fail('대화방 멤버가 아닙니다.');
      M.addMember(conv.id, user.id);
      sendUser(user.id, { t: 'conv.new', conv: M.convView(conv, user.id) });
    }
    const text = str(m.text, 40000).replace(/\s+$/, '');
    const fileIds = ids(m.fileIds).slice(0, 20);
    if (!text.trim() && !fileIds.length) fail('내용을 입력하세요.');
    let parentId = null;
    if (m.parentId) {
      const p = db.get('SELECT * FROM messages WHERE id = ?', Number(m.parentId));
      if (!p || p.conv_id !== conv.id || p.parent_id) fail('원본 메시지를 찾을 수 없습니다.');
      parentId = p.id;
    }
    return { msg: postMessage({ cid: conv.id, uid: user.id, text, parentId, fileIds }) };
  },

  'msg.edit': (c, m, user) => {
    const row = db.get('SELECT * FROM messages WHERE id = ?', Number(m.id));
    if (!row || row.deleted || row.kind !== 'text') fail('메시지를 찾을 수 없습니다.');
    if (row.user_id !== user.id) fail('본인 메시지만 수정할 수 있습니다.');
    const text = str(m.text, 40000).replace(/\s+$/, '');
    if (!text.trim()) fail('내용을 입력하세요.');
    db.run('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?', text, Date.now(), row.id);
    const msg = M.messageById(row.id);
    sendConv(row.conv_id, { t: 'msg.updated', msg });
    return { msg };
  },

  'msg.delete': (c, m, user) => {
    const row = db.get('SELECT * FROM messages WHERE id = ?', Number(m.id));
    if (!row || row.deleted) fail('메시지를 찾을 수 없습니다.');
    if (row.user_id !== user.id && !user.is_admin) fail('본인 메시지만 삭제할 수 있습니다.');
    db.tx(() => {
      db.run("UPDATE messages SET deleted = 1, text = '' WHERE id = ?", row.id);
      db.run('DELETE FROM reactions WHERE message_id = ?', row.id);
    });
    const msg = M.messageById(row.id);
    const parent = row.parent_id ? M.messageById(row.parent_id) : null;
    sendConv(row.conv_id, { t: 'msg.updated', msg, parent });
    return null;
  },

  react: (c, m, user) => {
    const row = db.get('SELECT * FROM messages WHERE id = ?', Number(m.id));
    if (!row || row.deleted) fail('메시지를 찾을 수 없습니다.');
    requireConv(row.conv_id, user.id);
    const emoji = str(m.emoji, 32);
    if (!emoji) fail('이모지가 없습니다.');
    const has = db.get('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', row.id, user.id, emoji);
    if (has) db.run('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', row.id, user.id, emoji);
    else {
      const n = db.get('SELECT COUNT(DISTINCT emoji) AS c FROM reactions WHERE message_id = ?', row.id).c;
      if (n >= 40) fail('반응이 너무 많습니다.');
      db.run('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)', row.id, user.id, emoji, Date.now());
    }
    sendConv(row.conv_id, { t: 'msg.updated', msg: M.messageById(row.id) });
    return null;
  },

  typing: (c, m, user) => {
    const cid = Number(m.cid);
    if (!M.getMember(cid, user.id)) return null;
    const s = JSON.stringify({ t: 'typing', cid, uid: user.id, parentId: m.parentId || null });
    for (const uid of M.memberIds(cid)) if (uid !== user.id) for (const x of byUser.get(uid) || []) sendConn(x, s);
    return null;
  },

  read: (c, m, user) => {
    const cid = Number(m.cid);
    const maxId = db.get('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conv_id = ?', cid).id;
    const mid = m.latest ? maxId : Math.min(Number(m.mid) || 0, maxId);
    const mem = M.getMember(cid, user.id);
    if (!mem || mid <= mem.last_read) return null;
    db.run('UPDATE members SET last_read = ? WHERE conv_id = ? AND user_id = ?', mid, cid, user.id);
    sendUser(user.id, { t: 'read', cid, mid });
    return null;
  },

  'conv.create': (c, m, user) => {
    const name = validName(m.name);
    if (db.get("SELECT 1 FROM conversations WHERE type != 'dm' AND lower(name) = lower(?)", name)) fail('같은 이름의 채널이 이미 있습니다.');
    const type = m.private ? 'private' : 'channel';
    const topic = str(m.topic, 250);
    const r = db.run('INSERT INTO conversations (type, name, topic, created_by, created_at) VALUES (?,?,?,?,?)',
      type, name, topic, user.id, Date.now());
    const cid = Number(r.lastInsertRowid);
    const members = [user.id, ...ids(m.members).filter((u) => db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', u))];
    for (const u of new Set(members)) M.addMember(cid, u);
    const conv = M.getConv(cid);
    for (const u of M.memberIds(cid)) sendUser(u, { t: 'conv.new', conv: M.convView(conv, u) });
    systemMessage(cid, user.id, `님이 ${type === 'private' ? '비공개 ' : ''}채널 #${name}을(를) 만들었습니다.`);
    return { conv: M.convView(conv, user.id) };
  },

  'conv.dm': (c, m, user) => {
    const others = ids(m.userIds).filter((u) => u !== user.id);
    if (others.length > 30) fail('그룹 DM은 최대 31명까지 가능합니다.');
    for (const u of others) if (!db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', u)) fail('사용자를 찾을 수 없습니다.');
    const all = [user.id, ...others].sort((a, b) => a - b);
    const key = all.join(',');
    let conv = db.get('SELECT * FROM conversations WHERE dm_key = ?', key);
    if (!conv) {
      const r = db.run("INSERT INTO conversations (type, created_by, created_at, dm_key) VALUES ('dm',?,?,?)", user.id, Date.now(), key);
      for (const u of all) M.addMember(Number(r.lastInsertRowid), u);
      conv = M.getConv(Number(r.lastInsertRowid));
    }
    db.run('UPDATE members SET hidden = 0 WHERE conv_id = ? AND user_id = ?', conv.id, user.id);
    const view = M.convView(conv, user.id);
    sendUser(user.id, { t: 'conv.new', conv: view });
    return { conv: view };
  },

  'conv.join': (c, m, user) => {
    const conv = M.getConv(Number(m.cid));
    if (!conv || conv.type !== 'channel') fail('공개 채널만 참여할 수 있습니다.');
    if (!M.getMember(conv.id, user.id)) {
      M.addMember(conv.id, user.id);
      systemMessage(conv.id, user.id, '님이 채널에 참여했습니다.');
      pushConvToMembers(conv);
    }
    return { conv: M.convView(conv, user.id) };
  },

  'conv.leave': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: true });
    if (conv.type === 'dm') fail('DM은 나갈 수 없습니다. (숨기기를 이용하세요)');
    if (conv.is_default) fail('기본 채널은 나갈 수 없습니다.');
    systemMessage(conv.id, user.id, '님이 채널에서 나갔습니다.');
    db.run('DELETE FROM members WHERE conv_id = ? AND user_id = ?', conv.id, user.id);
    sendUser(user.id, { t: 'conv.removed', cid: conv.id });
    pushConvToMembers(conv);
    return null;
  },

  'conv.invite': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: true });
    if (conv.type === 'dm') fail('DM에는 초대할 수 없습니다. 새 그룹 DM을 만드세요.');
    const added = [];
    for (const u of ids(m.userIds)) {
      if (M.getMember(conv.id, u) || !db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', u)) continue;
      M.addMember(conv.id, u);
      added.push(u);
    }
    if (added.length) {
      const names = added.map((u) => M.getUser(u).name).join(', ');
      systemMessage(conv.id, user.id, `님이 ${names} 님을 초대했습니다.`, { invited: added });
      pushConvToMembers(conv);
    }
    return { added };
  },

  'conv.kick': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: true });
    if (conv.type === 'dm' || conv.is_default) fail('이 대화방에서는 내보낼 수 없습니다.');
    if (conv.created_by !== user.id && !user.is_admin) fail('채널 생성자 또는 관리자만 내보낼 수 있습니다.');
    const target = Number(m.userId);
    if (!M.getMember(conv.id, target)) return null;
    db.run('DELETE FROM members WHERE conv_id = ? AND user_id = ?', conv.id, target);
    systemMessage(conv.id, user.id, `님이 ${M.getUser(target).name} 님을 내보냈습니다.`);
    sendUser(target, { t: 'conv.removed', cid: conv.id });
    pushConvToMembers(conv);
    return null;
  },

  'conv.update': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: true });
    if (conv.type === 'dm') fail('DM은 수정할 수 없습니다.');
    if (m.name !== undefined) {
      const name = validName(m.name);
      if (name !== conv.name) {
        if (db.get("SELECT 1 FROM conversations WHERE type != 'dm' AND lower(name) = lower(?) AND id != ?", name, conv.id)) fail('같은 이름의 채널이 이미 있습니다.');
        db.run('UPDATE conversations SET name = ? WHERE id = ?', name, conv.id);
        systemMessage(conv.id, user.id, `님이 채널 이름을 #${name}(으)로 변경했습니다.`);
      }
    }
    if (m.topic !== undefined) {
      const topic = str(m.topic, 250);
      if (topic !== conv.topic) {
        db.run('UPDATE conversations SET topic = ? WHERE id = ?', topic, conv.id);
        systemMessage(conv.id, user.id, topic ? `님이 채널 주제를 "${topic}"(으)로 설정했습니다.` : '님이 채널 주제를 지웠습니다.');
      }
    }
    pushConvToMembers(M.getConv(conv.id));
    return null;
  },

  'conv.pref': (c, m, user) => {
    const mem = M.getMember(Number(m.cid), user.id);
    if (!mem) fail('대화방 멤버가 아닙니다.');
    if (m.starred !== undefined) db.run('UPDATE members SET starred = ? WHERE conv_id = ? AND user_id = ?', m.starred ? 1 : 0, mem.conv_id, user.id);
    if (m.muted !== undefined) db.run('UPDATE members SET muted = ? WHERE conv_id = ? AND user_id = ?', m.muted ? 1 : 0, mem.conv_id, user.id);
    if (m.hidden !== undefined) db.run('UPDATE members SET hidden = ? WHERE conv_id = ? AND user_id = ?', m.hidden ? 1 : 0, mem.conv_id, user.id);
    sendUser(user.id, { t: 'conv.updated', conv: M.convView(M.getConv(mem.conv_id), user.id) });
    return null;
  },

  idle: (c, m) => {
    c.idle = !!m.idle;
    updatePresence(c.uid);
    return null;
  },

  'presence.set': (c, m, user) => {
    const pref = ['auto', 'away', 'dnd'].includes(m.pref) ? m.pref : 'auto';
    db.run('UPDATE users SET presence_pref = ? WHERE id = ?', pref, user.id);
    sendUser(user.id, { t: 'me.pref', pref });
    updatePresence(user.id);
    return null;
  },

  'status.set': (c, m, user) => {
    const text = str(m.text, 100).trim();
    const emoji = str(m.emoji, 16);
    db.run('UPDATE users SET status_text = ?, status_emoji = ? WHERE id = ?', text, text || emoji ? emoji : '', user.id);
    broadcast({ t: 'user.updated', user: M.publicUser(M.getUser(user.id)) });
    return null;
  },

  // ----- 통화 -----
  'call.start': (c, m, user) => {
    const { conv } = requireConv(m.cid, user.id, { write: true });
    const existing = [...calls.values()].find((x) => x.cid === conv.id);
    releaseOtherCalls(c, existing?.id);
    for (const call of calls.values()) {
      if (call.cid === conv.id) return joinCall(c, call);
    }
    const kind = m.kind === 'video' ? 'video' : 'audio';
    const call = {
      id: crypto.randomUUID(), cid: conv.id, kind, startedBy: user.id, startedAt: Date.now(),
      participants: new Map(), everJoined: new Set(), media: new Map(), answeredAt: null,
    };
    calls.set(call.id, call);
    const msg = postMessage({ cid: conv.id, uid: user.id, kind: 'call', meta: { callId: call.id, kind, status: 'ringing', startedAt: call.startedAt } });
    call.messageId = msg.id;
    const res = joinCall(c, call);
    const others = M.memberIds(conv.id).filter((u) => u !== user.id);
    if (conv.type === 'dm') {
      sendUsers(others, { t: 'call.ring', call: callView(call), from: user.id, cid: conv.id });
      call.ringTimer = setTimeout(() => {
        if (calls.has(call.id) && call.everJoined.size <= 1) endCall(call, 'missed');
      }, 45e3);
    }
    return res;
  },

  'call.join': (c, m, user) => {
    const call = calls.get(String(m.callId));
    if (!call) fail('통화가 종료되었습니다.');
    requireConv(call.cid, user.id, { write: true });
    releaseOtherCalls(c, call.id);
    sendUser(user.id, { t: 'call.ring.stop', callId: call.id });
    return joinCall(c, call);
  },

  'call.decline': (c, m, user) => {
    const call = calls.get(String(m.callId));
    if (!call) return null;
    sendUser(user.id, { t: 'call.ring.stop', callId: call.id });
    const conv = M.getConv(call.cid);
    for (const uid of call.participants.keys()) sendUser(uid, { t: 'call.declined', callId: call.id, uid: user.id });
    if (conv.type === 'dm') {
      call.declined = call.declined || new Set();
      call.declined.add(user.id);
      const others = M.memberIds(conv.id).filter((u) => u !== call.startedBy);
      if (call.everJoined.size <= 1 && others.every((u) => call.declined.has(u))) endCall(call, 'declined');
    }
    return null;
  },

  'call.leave': (c, m, user) => {
    const call = calls.get(String(m.callId));
    if (call) leaveCall(call, user.id);
    return null;
  },

  'call.media': (c, m, user) => {
    const call = calls.get(String(m.callId));
    if (!call || !call.participants.has(user.id)) return null;
    call.media.set(user.id, { audio: !!m.audio, video: !!m.video, screen: !!m.screen });
    for (const uid of call.participants.keys()) sendUser(uid, { t: 'call.media', callId: call.id, uid: user.id, media: call.media.get(user.id) });
    return null;
  },

  'rtc.signal': (c, m, user) => {
    const call = calls.get(String(m.callId));
    if (!call || !call.participants.has(user.id)) return null;
    const target = call.participants.get(Number(m.to));
    if (!target) return null;
    const tc = conns.get(target.connId);
    if (tc) sendConn(tc, { t: 'rtc.signal', callId: call.id, from: user.id, data: m.data });
    return null;
  },
};

function onOrgChanged() {
  broadcast({ t: 'org.updated' });
}

function onUserChanged(uid) {
  broadcast({ t: 'user.updated', user: M.publicUser(M.getUser(uid)) });
}

// 연결 유지 확인
setInterval(() => {
  for (const c of conns.values()) {
    if (!c.ws.alive) { c.ws.close(1001); continue; }
    c.ws.alive = false;
    c.ws.ping();
  }
}, 30e3).unref();

module.exports = {
  attach, presenceMap, activeCallsFor, onOrgChanged, onUserChanged, disconnectUser, sendUser, postMessage, systemMessage,
  stats: () => ({ connections: conns.size, onlineUsers: byUser.size ? [...byUser.values()].filter((s) => s.size).length : 0, activeCalls: calls.size }),
};
