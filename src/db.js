// সেন্ট্রাল CRM ডেটাবেস (data/crm.db)।
// mConnex থেকে আসা কাঁচা কলের ডাটা পরের ধাপে আলাদা ফাইলে (data/mconnex.db) থাকবে।
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const time = require('./time');

let db;

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 5000');
  return d;
}

function init(dbPath) {
  db = open(dbPath || process.env.DB_PATH || './data/crm.db');
  db.exec(`
    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      leader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      phone TEXT NOT NULL DEFAULT '',
      sip_extension TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      perms_json TEXT NOT NULL DEFAULT '{}',
      session_version INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_users_team ON users(team_id);
    CREATE TABLE IF NOT EXISTS role_permissions (
      role TEXT NOT NULL,
      perm TEXT NOT NULL,
      allowed INTEGER NOT NULL,
      PRIMARY KEY (role, perm)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_name TEXT,
      action TEXT NOT NULL,
      details TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(created_at);
    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- প্যানেলের ফোন থেকে হওয়া প্রতিটা কল
    CREATE TABLE IF NOT EXISTS call_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      direction TEXT NOT NULL,
      number TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'calling',
      cause TEXT,
      started_at TEXT NOT NULL,
      answered_at TEXT,
      ended_at TEXT,
      duration INTEGER NOT NULL DEFAULT 0,
      lead_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_call_log_user ON call_log(user_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_call_log_number ON call_log(number, started_at);
  `);
  // পুরনো ডেটাবেসে নতুন কলাম যোগ
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!cols.has('sip_password_enc')) db.exec("ALTER TABLE users ADD COLUMN sip_password_enc TEXT NOT NULL DEFAULT ''");
  if (!cols.has('sip_auth_id')) db.exec("ALTER TABLE users ADD COLUMN sip_auth_id TEXT NOT NULL DEFAULT ''");
  return db;
}

function get() {
  if (!db) throw new Error('DB not initialised');
  return db;
}

function audit(user, action, details, ip) {
  get()
    .prepare('INSERT INTO audit_log (user_id, user_name, action, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(user ? user.id : null, user ? user.name : null, action, details ? String(details).slice(0, 1000) : null, ip || null, time.now());
}

function setting(key, def = '') {
  const row = get().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : def;
}

function setSetting(key, value) {
  get().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value ?? ''));
}

module.exports = { init, get, open, audit, setting, setSetting };
