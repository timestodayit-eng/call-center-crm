// পাসওয়ার্ড, অনুমতি আর "কে কাকে চালাতে পারবে" এর নিয়ম
const crypto = require('crypto');
const session = require('express-session');
const dbm = require('./db');
const time = require('./time');
const { ROLE, PERMISSIONS, PERM_KEYS, DEFAULTS, rank } = require('./roles');

// ---------- পাসওয়ার্ড (scrypt, বাইরের প্যাকেজ লাগে না) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(pw, stored) {
  const [kind, saltHex, hashHex] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const got = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, got);
}

// লগইন না থাকা ইউজারনেমের জন্যও একই সময় লাগুক, যাতে বাইরে থেকে বোঝা না যায় কোন নাম আছে
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

function passwordProblem(pw) {
  const s = String(pw || '');
  if (s.length < 8) return 'পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে';
  if (s.length > 200) return 'পাসওয়ার্ড খুব লম্বা';
  return null;
}

// ---------- অনুমতি ----------
function roleDefault(role, perm) {
  if (role === 'super_admin') return true;
  const row = dbm.get().prepare('SELECT allowed FROM role_permissions WHERE role = ? AND perm = ?').get(role, perm);
  if (row) return !!row.allowed;
  return (DEFAULTS[role] || []).includes(perm);
}

function overrides(user) {
  try {
    const o = JSON.parse(user.perms_json || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

function can(user, perm) {
  if (!user || !user.active) return false;
  if (user.role === 'super_admin') return true;
  const o = overrides(user);
  if (perm in o) return !!o[perm];
  return roleDefault(user.role, perm);
}

function permissionMap(user) {
  return Object.fromEntries(PERMISSIONS.map((p) => [p.key, can(user, p.key)]));
}

// ---------- কে কাকে চালাতে পারবে ----------
function assignableRoles(actor) {
  if (actor.role === 'super_admin') return Object.keys(ROLE);
  if (!can(actor, 'users.manage')) return [];
  return Object.keys(ROLE).filter((r) => rank(r) < rank(actor.role));
}

function canManageUser(actor, target) {
  if (!actor || !target) return false;
  if (actor.role === 'super_admin') return true;
  return can(actor, 'users.manage') && rank(target.role) < rank(actor.role);
}

// কেউ নিজের যা নেই সেটা অন্যকে দিতে পারবে না
function canGrant(actor, perm) {
  return PERM_KEYS.has(perm) && can(actor, perm);
}

function activeSuperAdmins() {
  return dbm.get().prepare("SELECT COUNT(*) c FROM users WHERE role = 'super_admin' AND active = 1").get().c;
}

// ---------- সেশন ডেটাবেসে রাখা (সার্ভার রিস্টার্টে কেউ লগআউট হবে না) ----------
class SqliteStore extends session.Store {
  constructor() {
    super();
    this.timer = setInterval(() => {
      try {
        dbm.get().prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
      } catch {
        /* ডেটাবেস বন্ধ থাকলে পরে আবার */
      }
    }, 15 * 60 * 1000);
    this.timer.unref();
  }

  get(sid, cb) {
    try {
      const row = dbm.get().prepare('SELECT data, expires FROM sessions WHERE sid = ?').get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.data));
    } catch (e) {
      cb(e);
    }
  }

  set(sid, sess, cb) {
    try {
      const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 12 * 3600 * 1000;
      dbm.get()
        .prepare('INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires')
        .run(sid, JSON.stringify(sess), exp);
      cb && cb(null);
    } catch (e) {
      cb && cb(e);
    }
  }

  destroy(sid, cb) {
    try {
      dbm.get().prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      cb && cb(null);
    } catch (e) {
      cb && cb(e);
    }
  }

  touch(sid, sess, cb) {
    this.set(sid, sess, cb);
  }
}

// প্রথমবার চালু হলে .env থেকে সুপার অ্যাডমিন বানানো (কোনো ইউজার না থাকলেই শুধু)
function bootstrap() {
  const d = dbm.get();
  if (d.prepare('SELECT COUNT(*) c FROM users').get().c > 0) return null;
  const username = String(process.env.INITIAL_ADMIN_USER || '').trim();
  const password = String(process.env.INITIAL_ADMIN_PASSWORD || '');
  if (!username || !password) return null;
  const info = d
    .prepare(
      `INSERT INTO users (username, name, password_hash, role, must_change_password, created_at)
       VALUES (?, ?, ?, 'super_admin', 1, ?)`
    )
    .run(username, 'সুপার অ্যাডমিন', hashPassword(password), time.now());
  dbm.audit(null, 'প্রথম সুপার অ্যাডমিন তৈরি', username);
  return info.lastInsertRowid;
}

module.exports = {
  hashPassword,
  verifyPassword,
  DUMMY_HASH,
  passwordProblem,
  roleDefault,
  overrides,
  can,
  permissionMap,
  assignableRoles,
  canManageUser,
  canGrant,
  activeSuperAdmins,
  SqliteStore,
  bootstrap,
};
