'use strict';
// node 내장 SQLite (Node 22.13+). 외부 패키지 불필요.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

fs.mkdirSync(config.uploadDir, { recursive: true });

const conn = new DatabaseSync(path.join(config.dataDir, 'messenger.db'));

conn.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT,
  sort INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  dept_id TEXT,
  title TEXT DEFAULT '',
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  ext TEXT DEFAULT '',
  emp_no TEXT DEFAULT '',
  pw_hash TEXT,
  must_change INTEGER DEFAULT 1,
  is_admin INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  status_text TEXT DEFAULT '',
  status_emoji TEXT DEFAULT '',
  presence_pref TEXT DEFAULT 'auto',
  color TEXT,
  last_seen INTEGER,
  sort INTEGER DEFAULT 0,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,            -- channel(공개) | private(비공개) | dm(1:1/그룹 DM)
  name TEXT,
  topic TEXT DEFAULT '',
  created_by INTEGER,
  created_at INTEGER,
  dm_key TEXT UNIQUE,
  is_default INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS members (
  conv_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  joined_at INTEGER,
  last_read INTEGER DEFAULT 0,
  muted INTEGER DEFAULT 0,
  starred INTEGER DEFAULT 0,
  hidden INTEGER DEFAULT 0,
  PRIMARY KEY (conv_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conv_id INTEGER NOT NULL,
  user_id INTEGER,
  parent_id INTEGER,
  kind TEXT DEFAULT 'text',      -- text | system | call
  text TEXT DEFAULT '',
  meta TEXT,
  created_at INTEGER,
  edited_at INTEGER,
  deleted INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv_id, parent_id, id);
CREATE INDEX IF NOT EXISTS idx_msg_parent ON messages(parent_id, id);

CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  uploader_id INTEGER NOT NULL,
  message_id INTEGER,
  name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  stored TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_files_msg ON files(message_id);
`);

// 마이그레이션: 이전 버전 DB에 없는 열 추가
const userCols = new Set(conn.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
if (!userCols.has('auth_source')) conn.exec("ALTER TABLE users ADD COLUMN auth_source TEXT DEFAULT 'local'");

const cache = new Map();
function st(sql) {
  let s = cache.get(sql);
  if (!s) {
    if (cache.size > 400) cache.clear();
    s = conn.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

function tx(fn) {
  conn.exec('BEGIN');
  try {
    const r = fn();
    conn.exec('COMMIT');
    return r;
  } catch (e) {
    conn.exec('ROLLBACK');
    throw e;
  }
}

const marks = (n) => new Array(n).fill('?').join(',');

module.exports = {
  get: (sql, ...p) => st(sql).get(...p),
  all: (sql, ...p) => st(sql).all(...p),
  run: (sql, ...p) => st(sql).run(...p),
  exec: (sql) => conn.exec(sql),
  tx,
  marks,
  raw: conn,
};
