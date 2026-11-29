require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const dbm = require('./db');
const auth = require('./auth');
const time = require('./time');
const { ROLES, ROLE, PERMISSIONS, DEFAULTS, roleLabel, rank } = require('./roles');
const { esc, bn, icon, stat, initials, layout, rolePill, pageHead, field, options } = require('./views');

const AGENT_ROLES = ['team_leader', 'agent'];
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;

function createApp() {
  const db = dbm.get();
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(
    session({
      store: new auth.SqliteStore(),
      name: 'crm.sid',
      secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', maxAge: 12 * 3600 * 1000 },
    })
  );

  // অন্য সাইট থেকে ফর্ম জমা ঠেকানো
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) return res.status(403).send('Forbidden');
      } catch {
        return res.status(403).send('Forbidden');
      }
    }
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // ---------- লগইন করা ইউজার ----------
  function decorate(u) {
    const r = ROLE[u.role] || { label: u.role, panel: 'agent' };
    return { ...u, roleLabel: r.label, panel: r.panel, panelLabel: r.panel === 'central' ? 'মাদার প্যানেল' : 'এজেন্ট প্যানেল' };
  }
  app.use((req, res, next) => {
    if (!req.session.uid) return next();
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.uid);
    if (!u || !u.active || u.session_version !== req.session.sv) {
      return req.session.regenerate(() => {
        req.session.flash = { type: 'err', text: 'আপনার সেশন শেষ হয়েছে, আবার লগইন করুন' };
        res.redirect('/login');
      });
    }
    req.user = decorate(u);
    next();
  });

  const can = (req, perm) => auth.can(req.user, perm);
  const flash = (req, type, text) => (req.session.flash = { type, text });
  const audit = (req, action, details) => dbm.audit(req.user, action, details, req.ip);

  function navFor(req, active) {
    const u = req.user;
    const n = [{ href: '/', label: 'ড্যাশবোর্ড', icon: 'dashboard', on: active === 'dash' }];
    if (u.panel === 'agent') {
      n.push({ section: 'আমার কাজ' });
      n.push({ label: 'আমার কল', icon: 'phone', soon: true });
      n.push({ label: 'আমার মিসড কল', icon: 'phoneMissed', soon: true });
      n.push({ label: 'কাস্টমার', icon: 'contact', soon: true });
      n.push({ label: 'ফলো-আপ', icon: 'clock', soon: true });
      if (can(req, 'team.view') && u.team_id) n.push({ href: '/team', label: 'আমার টিম', icon: 'team', on: active === 'team' });
    } else {
      n.push({ section: 'কল সেন্টার' });
      n.push({ label: 'কল ও মিসড কল', icon: 'phoneMissed', soon: true });
      n.push({ label: 'কাস্টমার', icon: 'contact', soon: true });
      n.push({ label: 'SMS', icon: 'message', soon: true });
      n.push({ label: 'রিপোর্ট', icon: 'bar', soon: true });
    }
    const admin = [];
    if (can(req, 'users.view')) admin.push({ href: '/users', label: 'ইউজার ও এজেন্ট', icon: 'users', on: active === 'users' });
    if (can(req, 'teams.manage') || (u.panel === 'central' && can(req, 'users.view')))
      admin.push({ href: '/teams', label: 'টিম', icon: 'team', on: active === 'teams' });
    if (u.role === 'super_admin') admin.push({ href: '/roles', label: 'রোল ও অনুমতি', icon: 'shield', on: active === 'roles' });
    if (can(req, 'audit.view')) admin.push({ href: '/audit', label: 'অডিট লগ', icon: 'list', on: active === 'audit' });
    if (admin.length) n.push({ section: 'ব্যবস্থাপনা' }, ...admin);
    return n;
  }

  const render = (req, res, title, body, opts = {}) => {
    const fl = req.session.flash;
    delete req.session.flash;
    const nav = req.user && !req.user.must_change_password ? navFor(req, opts.active) : null;
    res.status(opts.status || 200).send(layout({ title, body, flash: fl, user: req.user, nav }));
  };

  const forbidden = (req, res) =>
    render(req, res, 'অনুমতি নেই', `<div class="card"><h2>${icon('lock')}এই পেজ দেখার অনুমতি আপনার নেই</h2><p class="muted">দরকার হলে অ্যাডমিনকে বলুন আপনার অ্যাকাউন্টে অনুমতি চালু করে দিতে।</p><a class="btn ghost" href="/">${icon('back')}ড্যাশবোর্ডে ফিরুন</a></div>`, { status: 403 });

  const need = (...perms) => (req, res, next) => (perms.some((p) => can(req, p)) ? next() : forbidden(req, res));
  const superOnly = (req, res, next) => (req.user.role === 'super_admin' ? next() : forbidden(req, res));

  // ---------- লগইন ----------
  const attempts = new Map(); // key -> { n, until }
  function blocked(key) {
    const a = attempts.get(key);
    return a && a.until > Date.now();
  }
  function fail(key) {
    const a = attempts.get(key) || { n: 0, until: 0 };
    a.n++;
    if (a.n >= 5) Object.assign(a, { n: 0, until: Date.now() + 15 * 60 * 1000 });
    attempts.set(key, a);
  }

  app.get('/login', (req, res) => {
    if (req.user) return res.redirect('/');
    const noUsers = db.prepare('SELECT COUNT(*) c FROM users').get().c === 0;
    const note = noUsers
      ? `<div class="warn">এখনো কোনো ইউজার নেই। সার্ভারের .env ফাইলে INITIAL_ADMIN_USER আর INITIAL_ADMIN_PASSWORD দিয়ে প্যানেল আবার চালু করুন।</div>`
      : '';
    render(req, res, 'লগইন', `${note}<div class="login card"><h2>প্যানেলে লগইন</h2><p class="sub">আপনার ইউজারনেম আর পাসওয়ার্ড দিন</p>
<form method="post" action="/login"><label class="f"><span>ইউজারনেম</span><input type="text" name="username" autocomplete="username" autofocus required></label>
<label class="f"><span>পাসওয়ার্ড</span><input type="password" name="password" autocomplete="current-password" required></label><button class="btn">লগইন ${icon('arrow')}</button></form></div>`);
  });

  app.post('/login', (req, res) => {
    const username = String(req.body.username || '').trim();
    const ipKey = `ip:${req.ip}`;
    const userKey = `u:${username.toLowerCase()}`;
    if (blocked(ipKey) || blocked(userKey)) {
      flash(req, 'err', 'অনেকবার ভুল হয়েছে, ১৫ মিনিট পরে চেষ্টা করুন');
      return res.redirect('/login');
    }
    const u = username ? db.prepare('SELECT * FROM users WHERE username = ?').get(username) : null;
    const ok = auth.verifyPassword(req.body.password || '', u ? u.password_hash : auth.DUMMY_HASH) && u;
    if (!ok || !u.active) {
      fail(ipKey);
      fail(userKey);
      if (u) dbm.audit(u, 'লগইন ব্যর্থ', u.active ? 'ভুল পাসওয়ার্ড' : 'বন্ধ অ্যাকাউন্ট', req.ip);
      flash(req, 'err', u && ok && !u.active ? 'এই অ্যাকাউন্ট বন্ধ করা আছে' : 'ইউজারনেম বা পাসওয়ার্ড ভুল');
      return res.redirect('/login');
    }
    attempts.delete(ipKey);
    attempts.delete(userKey);
    req.session.regenerate(() => {
      req.session.uid = u.id;
      req.session.sv = u.session_version;
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(time.now(), u.id);
      dbm.audit(u, 'লগইন', null, req.ip);
      res.redirect('/');
    });
  });

  app.post('/logout', (req, res) => {
    if (req.user) audit(req, 'লগআউট');
    req.session.destroy(() => res.redirect('/login'));
  });

  app.use((req, res, next) => (req.user ? next() : res.redirect('/login')));

  // প্রথম লগইনে বা রিসেটের পরে নিজের পাসওয়ার্ড বদলাতে হবে
  const passwordForm = (forced) => `<div class="${forced ? 'login ' : ''}card"><h2>${icon('key')}${forced ? 'নতুন পাসওয়ার্ড দিন' : 'পাসওয়ার্ড বদলান'}</h2>
${forced ? '<p class="sub">নিরাপত্তার জন্য প্রথমবার লগইনে নিজের পাসওয়ার্ড ঠিক করে নিতে হবে</p>' : ''}
<form method="post" action="/password">
${field('বর্তমান পাসওয়ার্ড', '<input type="password" name="current" autocomplete="current-password" required>')}
${field('নতুন পাসওয়ার্ড', '<input type="password" name="next" autocomplete="new-password" minlength="8" required>', 'অন্তত ৮ অক্ষর')}
${field('নতুন পাসওয়ার্ড আবার', '<input type="password" name="confirm" autocomplete="new-password" minlength="8" required>')}
<button class="btn">${icon('check')}সেভ করুন</button></form></div>`;

  app.get('/password', (req, res) => render(req, res, 'পাসওয়ার্ড', passwordForm(!!req.user.must_change_password)));
  app.post('/password', (req, res) => {
    const u = req.user;
    const back = u.must_change_password ? '/password' : '/profile';
    if (!auth.verifyPassword(req.body.current || '', u.password_hash)) {
      flash(req, 'err', 'বর্তমান পাসওয়ার্ড ভুল');
      return res.redirect(back);
    }
    const problem = auth.passwordProblem(req.body.next);
    if (problem) {
      flash(req, 'err', problem);
      return res.redirect(back);
    }
    if (req.body.next !== req.body.confirm) {
      flash(req, 'err', 'দুইবার লেখা নতুন পাসওয়ার্ড মেলেনি');
      return res.redirect(back);
    }
    if (req.body.next === req.body.current) {
      flash(req, 'err', 'নতুন পাসওয়ার্ড আগেরটার চেয়ে আলাদা হতে হবে');
      return res.redirect(back);
    }
    const sv = u.session_version + 1;
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, session_version = ? WHERE id = ?').run(auth.hashPassword(req.body.next), sv, u.id);
    req.session.sv = sv; // অন্য ডিভাইসের সেশন বাতিল, এটা চালু থাকবে
    audit(req, 'নিজের পাসওয়ার্ড বদল');
    flash(req, 'ok', 'পাসওয়ার্ড বদলানো হয়েছে');
    res.redirect('/');
  });

  app.use((req, res, next) => (req.user.must_change_password ? res.redirect('/password') : next()));

  // ---------- সাহায্যকারী ----------
  const teamsList = () => db.prepare('SELECT * FROM teams ORDER BY name').all();
  const teamName = (id) => (id ? (db.prepare('SELECT name FROM teams WHERE id = ?').get(id) || {}).name || '' : '');
  const activePill = (u) => (u.active ? '<span class="pill green">চালু</span>' : '<span class="pill gray">বন্ধ</span>');
  const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  const randomPassword = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    return Array.from(crypto.randomBytes(10), (b) => chars[b % chars.length]).join('');
  };
  const teamMembers = (teamId) =>
    db.prepare('SELECT * FROM users WHERE team_id = ? ORDER BY CASE role WHEN \'team_leader\' THEN 0 ELSE 1 END, name').all(teamId);

  function userTable(rows, req, { showTeam = true } = {}) {
    if (!rows.length) return '<div class="empty">কেউ নেই</div>';
    const trs = rows
      .map((u) => {
        const nameCell = can(req, 'users.view') || req.user.role === 'super_admin' ? `<a href="/users/${u.id}"><b>${esc(u.name)}</b></a>` : `<b>${esc(u.name)}</b>`;
        return `<tr><td><div class="row" style="gap:10px;flex-wrap:nowrap"><div class="avatar sm">${initials(u.name)}</div><div>${nameCell}<div class="muted" style="font-size:13px">${esc(u.username)}</div></div></div></td>
<td>${rolePill(u.role, roleLabel(u.role))}</td>${showTeam ? `<td>${esc(teamName(u.team_id)) || '<span class="muted">—</span>'}</td>` : ''}
<td class="mono">${esc(u.phone) || '<span class="muted">—</span>'}</td><td class="mono">${esc(u.sip_extension) || '<span class="muted">—</span>'}</td>
<td>${activePill(u)}</td><td class="muted nowrap">${u.last_login_at ? esc(u.last_login_at.slice(0, 16)) : 'কখনো না'}</td></tr>`;
      })
      .join('');
    return `<div class="scroll"><table><tr><th>নাম</th><th>রোল</th>${showTeam ? '<th>টিম</th>' : ''}<th>ফোন</th><th>SIP এক্সটেনশন</th><th>অবস্থা</th><th>শেষ লগইন</th></tr>${trs}</table></div>`;
  }

  // ---------- ড্যাশবোর্ড ----------
  app.get('/', (req, res) => {
    const u = req.user;
    const hello = `<h1>স্বাগতম, ${esc(u.name)}</h1><p class="sub">${esc(u.roleLabel)} · ${esc(u.panelLabel)}${u.team_id ? ` · টিম: ${esc(teamName(u.team_id))}` : ''}</p>`;
    let body;
    if (u.panel === 'agent') {
      const comingNote = `<div class="status-line">${icon('clock')}<div>কল আর মিসড কলের সংখ্যা পরের ধাপে (mConnex যুক্ত হলে) এখানে দেখা যাবে।</div></div>`;
      let team = '';
      if (u.role === 'team_leader' && u.team_id && can(req, 'team.view')) {
        const members = teamMembers(u.team_id).filter((m) => m.id !== u.id);
        team = `<div class="card flush"><div class="card-head"><h2>${icon('team')}আমার টিম (${bn(members.length)} জন)</h2><a class="link-more" href="/team">সব দেখুন ${icon('arrow')}</a></div>${userTable(members, req, { showTeam: false })}</div>`;
      }
      body = `${hello}<div class="grid stats">${stat('phone', bn(0), 'আজ আমার কল')}${stat('phoneMissed', bn(0), 'আমাকে দেওয়া মিসড কল', 'amber')}${stat('check', bn(0), 'আজ কথা হয়েছে', 'green')}${stat('clock', bn(0), 'আজকের ফলো-আপ', 'blue')}</div>${comingNote}${team}`;
    } else {
      const count = (sql, ...p) => db.prepare(sql).get(...p).c;
      const agents = count("SELECT COUNT(*) c FROM users WHERE role IN ('agent','team_leader') AND active = 1");
      const leaders = count("SELECT COUNT(*) c FROM users WHERE role = 'team_leader' AND active = 1");
      const teams = count('SELECT COUNT(*) c FROM teams');
      const staff = count("SELECT COUNT(*) c FROM users WHERE role NOT IN ('agent','team_leader') AND active = 1");
      const noTeam = count("SELECT COUNT(*) c FROM users WHERE role IN ('agent','team_leader') AND active = 1 AND team_id IS NULL");
      const today = time.now().slice(0, 10);
      const loggedToday = count('SELECT COUNT(*) c FROM users WHERE active = 1 AND last_login_at >= ?', `${today} 00:00:00`);
      const warn = noTeam ? `<div class="warn">${bn(noTeam)} জন এজেন্ট কোনো টিমে নেই। <a href="/users?team=none">দেখুন</a></div>` : '';
      const roadmap = [
        ['phoneMissed', 'ধাপ ২: কল ও কাস্টমার', 'mConnex থেকে কল, কাস্টমার প্রোফাইল, মিসড কল এজেন্টদের ভাগ করা, নোট ও ফলো-আপ'],
        ['message', 'ধাপ ৩: SMS', 'এজেন্টের SMS রিকোয়েস্ট, অনুমোদন, টেমপ্লেট, অটো-SMS'],
        ['headset', 'ধাপ ৪: SIP কলিং', 'প্যানেল থেকে কল দেওয়া ও ধরা, কল রেকর্ডিং'],
        ['bar', 'ধাপ ৫: রিপোর্ট', 'লাইভ ড্যাশবোর্ড, পারফরম্যান্স, কলের মান যাচাই, ভয়েস কল'],
      ]
        .map(([ic, t, d]) => `<div class="card soon-card"><h2>${icon(ic)}${t}</h2><p class="muted" style="margin:0">${d}</p></div>`)
        .join('');
      let recent = '';
      if (can(req, 'audit.view')) {
        const rows = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 8').all();
        recent = `<div class="card flush"><div class="card-head"><h2>${icon('activity')}সাম্প্রতিক কাজ</h2><a class="link-more" href="/audit">সব দেখুন ${icon('arrow')}</a></div>${auditTable(rows)}</div>`;
      }
      const actions = auth.assignableRoles(u).length ? `<a class="btn" href="/users/new">${icon('userPlus')}নতুন ইউজার</a>` : '';
      body = `<div class="page-head" style="justify-content:space-between"><div>${hello}</div>${actions}</div>${warn}
<div class="grid stats">${stat('headset', bn(agents), 'চালু এজেন্ট')}${stat('team', bn(teams), 'টিম', 'blue')}${stat('users', bn(leaders), 'টিম লিডার', 'green')}${stat('shield', bn(staff), 'মাদার প্যানেলের ইউজার', 'violet')}${stat('check', bn(loggedToday), 'আজ লগইন করেছেন', 'amber')}</div>
${recent}<h2 style="margin-top:8px">${icon('clock')}পরের ধাপে যা আসছে</h2><div class="cols">${roadmap}</div>`;
    }
    render(req, res, 'ড্যাশবোর্ড', body, { active: 'dash' });
  });

  // ---------- প্রোফাইল ----------
  app.get('/profile', (req, res) => {
    const u = req.user;
    const perms = PERMISSIONS.filter((p) => auth.can(u, p.key));
    const list = perms.length ? `<ul style="margin:0;padding-left:20px">${perms.map((p) => `<li>${esc(p.label)}</li>`).join('')}</ul>` : '<p class="muted">কোনো বিশেষ অনুমতি নেই</p>';
    const body = `${pageHead('আমার প্রোফাইল')}<div class="cols"><div class="card"><div class="row" style="gap:14px;margin-bottom:16px"><div class="avatar">${initials(u.name)}</div><div><h2 style="margin:0">${esc(u.name)}</h2><div class="title-pills">${rolePill(u.role, u.roleLabel)}</div></div></div>
<table><tr><th>ইউজারনেম</th><td>${esc(u.username)}</td></tr><tr><th>টিম</th><td>${esc(teamName(u.team_id)) || '—'}</td></tr><tr><th>ফোন</th><td>${esc(u.phone) || '—'}</td></tr><tr><th>SIP এক্সটেনশন</th><td>${esc(u.sip_extension) || '—'}</td></tr></table></div>
${passwordForm(false)}</div><div class="card"><h2>${icon('shield')}আমি যা যা করতে পারি</h2>${list}</div>`;
    render(req, res, 'প্রোফাইল', body);
  });

  // ---------- আমার টিম (টিম লিডার) ----------
  app.get('/team', need('team.view'), (req, res) => {
    if (!req.user.team_id) return res.redirect('/');
    const members = teamMembers(req.user.team_id);
    render(req, res, 'আমার টিম', `${pageHead(`আমার টিম: ${teamName(req.user.team_id)}`, `${bn(members.length)} জন সদস্য`)}<div class="card flush">${userTable(members, req, { showTeam: false })}</div>`, { active: 'team' });
  });

  // ---------- ইউজার ও এজেন্ট ----------
  app.get('/users', need('users.view'), (req, res) => {
    const where = [];
    const params = [];
    const { role = '', team = '', status = 'active', q = '' } = req.query;
    if (ROLE[role]) {
      where.push('role = ?');
      params.push(role);
    } else if (role === 'agents') where.push("role IN ('agent','team_leader')");
    else if (role === 'central') where.push("role NOT IN ('agent','team_leader')");
    if (team === 'none') where.push("team_id IS NULL AND role IN ('agent','team_leader')");
    else if (team) {
      where.push('team_id = ?');
      params.push(Number(team));
    }
    if (status === 'active') where.push('active = 1');
    else if (status === 'inactive') where.push('active = 0');
    if (String(q).trim()) {
      where.push('(name LIKE ? OR username LIKE ? OR phone LIKE ? OR sip_extension LIKE ?)');
      const like = `%${String(q).trim()}%`;
      params.push(like, like, like, like);
    }
    const sql = `SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY active DESC, CASE role ${ROLES.map((r, i) => `WHEN '${r.key}' THEN ${i}`).join(' ')} END, name`;
    const rows = db.prepare(sql).all(...params);
    const roleOpts = [['', 'সব রোল'], ['agents', 'সব এজেন্ট ও টিম লিডার'], ['central', 'মাদার প্যানেলের সবাই'], ...ROLES.map((r) => [r.key, r.label])];
    const teamOpts = [['', 'সব টিম'], ['none', 'টিম নেই'], ...teamsList().map((t) => [t.id, t.name])];
    const statusOpts = [['active', 'শুধু চালু'], ['inactive', 'শুধু বন্ধ'], ['all', 'সবাই']];
    const filters = `<form class="filters" method="get" action="/users">
<label><span>খুঁজুন</span><input type="search" name="q" value="${esc(q)}" placeholder="নাম, ইউজারনেম, ফোন"></label>
<label><span>রোল</span><select name="role">${options(roleOpts, role)}</select></label>
<label><span>টিম</span><select name="team">${options(teamOpts, team)}</select></label>
<label><span>অবস্থা</span><select name="status">${options(statusOpts, status)}</select></label>
<button class="btn ghost">${icon('search')}দেখান</button></form>`;
    const actions = auth.assignableRoles(req.user).length ? `<a class="btn" href="/users/new">${icon('userPlus')}নতুন ইউজার</a>` : '';
    render(req, res, 'ইউজার ও এজেন্ট', `${pageHead('ইউজার ও এজেন্ট', `${bn(rows.length)} জন`, actions)}${filters}<div class="card flush">${userTable(rows, req)}</div>`, { active: 'users' });
  });

  function userForm(req, u, isNew) {
    const roles = auth.assignableRoles(req.user);
    const self = u && u.id === req.user.id;
    const roleSelect = self
      ? `<select disabled>${options([[u.role, roleLabel(u.role)]], u.role)}</select><input type="hidden" name="role" value="${esc(u.role)}">`
      : `<select name="role" required>${options(roles.map((r) => [r, roleLabel(r)]), u ? u.role : 'agent')}</select>`;
    const teamOpts = [['', '— টিম নেই —'], ...teamsList().map((t) => [t.id, t.name])];
    return `<div class="form-grid">
${field('পুরো নাম', `<input type="text" name="name" value="${esc(u ? u.name : '')}" required maxlength="80">`)}
${isNew ? field('ইউজারনেম', '<input type="text" name="username" required pattern="[a-zA-Z0-9._-]{3,40}" autocomplete="off">', 'ইংরেজি অক্ষর, সংখ্যা, . _ - (৩ থেকে ৪০ অক্ষর)') : field('ইউজারনেম', `<input type="text" value="${esc(u.username)}" disabled>`)}
${field('রোল', roleSelect, self ? 'নিজের রোল নিজে বদলানো যায় না' : 'আপনি শুধু নিজের চেয়ে নিচের রোল দিতে পারবেন')}
${field('টিম', `<select name="team_id">${options(teamOpts, u ? u.team_id : '')}</select>`, 'শুধু টিম লিডার আর এজেন্টের জন্য')}
${field('ফোন নাম্বার', `<input type="text" name="phone" value="${esc(u ? u.phone : '')}" maxlength="20" inputmode="tel">`, 'এজেন্টের অফিসিয়াল নাম্বার')}
${field('SIP এক্সটেনশন', `<input type="text" name="sip_extension" value="${esc(u ? u.sip_extension : '')}" maxlength="20">`, 'ধাপ ৪ এ প্যানেল থেকে কল দেওয়ার জন্য লাগবে, এখন খালি রাখা যায়')}
${isNew ? field('পাসওয়ার্ড', '<input type="text" name="password" autocomplete="off" placeholder="খালি রাখলে নিজে থেকে তৈরি হবে">', 'প্রথম লগইনে ইউজারকে নিজের পাসওয়ার্ড বদলাতে হবে') : ''}
</div>`;
  }

  // ফর্ম থেকে আসা তথ্য যাচাই; ভুল থাকলে লেখা ফেরত দেয়
  function readUserForm(req, target) {
    const name = String(req.body.name || '').trim().slice(0, 80);
    const role = String(req.body.role || '');
    const phone = String(req.body.phone || '').trim().slice(0, 20);
    const ext = String(req.body.sip_extension || '').trim().slice(0, 20);
    let teamId = req.body.team_id ? Number(req.body.team_id) : null;
    if (!name) return { error: 'নাম দিতে হবে' };
    if (!ROLE[role]) return { error: 'রোল বেছে নিন' };
    const self = target && target.id === req.user.id;
    if (self && role !== target.role) return { error: 'নিজের রোল নিজে বদলানো যায় না' };
    if (!self && !auth.assignableRoles(req.user).includes(role)) return { error: 'এই রোল দেওয়ার অনুমতি আপনার নেই' };
    if (!AGENT_ROLES.includes(role)) teamId = null;
    if (teamId && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(teamId)) return { error: 'টিম পাওয়া যায়নি' };
    if (ext) {
      const clash = db.prepare('SELECT name FROM users WHERE sip_extension = ? AND id != ?').get(ext, target ? target.id : 0);
      if (clash) return { error: `এই SIP এক্সটেনশন আগে থেকেই ${clash.name} এর` };
    }
    return { name, role, phone, ext, teamId };
  }

  app.get('/users/new', (req, res) => {
    if (!auth.assignableRoles(req.user).length) return forbidden(req, res);
    render(req, res, 'নতুন ইউজার', `<a href="/users" class="crumb">${icon('back')}ইউজার ও এজেন্ট</a>${pageHead('নতুন ইউজার')}
<form method="post" action="/users" class="card">${userForm(req, null, true)}<button class="btn">${icon('userPlus')}ইউজার তৈরি করুন</button></form>`, { active: 'users' });
  });

  app.post('/users', (req, res) => {
    if (!auth.assignableRoles(req.user).length) return forbidden(req, res);
    const f = readUserForm(req, null);
    const username = String(req.body.username || '').trim();
    if (!f.error && !USERNAME_RE.test(username)) f.error = 'ইউজারনেম ঠিক নেই (ইংরেজি অক্ষর, সংখ্যা, . _ -, ৩ থেকে ৪০ অক্ষর)';
    if (!f.error && db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) f.error = 'এই ইউজারনেম আগে থেকেই আছে';
    let password = String(req.body.password || '');
    const generated = !password;
    if (generated) password = randomPassword();
    if (!f.error) f.error = auth.passwordProblem(password);
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect('/users/new');
    }
    const info = db
      .prepare(
        `INSERT INTO users (username, name, password_hash, role, team_id, phone, sip_extension, must_change_password, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(username, f.name, auth.hashPassword(password), f.role, f.teamId, f.phone, f.ext, req.user.id, time.now());
    audit(req, 'ইউজার তৈরি', `${f.name} (${username}) — ${roleLabel(f.role)}`);
    flash(req, 'ok', `${f.name} এর অ্যাকাউন্ট তৈরি হয়েছে। ইউজারনেম: ${username}${generated ? `, অস্থায়ী পাসওয়ার্ড: ${password} (এখনই লিখে রাখুন, আর দেখা যাবে না)` : ''}`);
    res.redirect(`/users/${info.lastInsertRowid}`);
  });

  function loadTarget(req, res, next) {
    const t = getUser(req.params.id);
    if (!t) return res.redirect('/users');
    req.target = t;
    next();
  }
  const manageTarget = (req, res, next) => (auth.canManageUser(req.user, req.target) ? next() : forbidden(req, res));

  app.get('/users/:id', loadTarget, (req, res) => {
    const t = req.target;
    const actor = req.user;
    const sameTeam = actor.team_id && t.team_id === actor.team_id && can(req, 'team.view');
    if (t.id === actor.id) return res.redirect('/profile');
    if (!can(req, 'users.view') && !sameTeam) return forbidden(req, res);
    const manage = auth.canManageUser(actor, t);
    const head = `<a href="/users" class="crumb">${icon('back')}ইউজার ও এজেন্ট</a>
<div class="page-head"><div class="avatar">${initials(t.name)}</div><div><h1>${esc(t.name)}</h1><div class="title-pills">${rolePill(t.role, roleLabel(t.role))}${activePill(t)}${t.team_id ? `<span class="pill gray">${esc(teamName(t.team_id))}</span>` : ''}</div></div></div>`;
    if (!manage) {
      const body = `${head}<div class="card"><table><tr><th>ইউজারনেম</th><td>${esc(t.username)}</td></tr><tr><th>ফোন</th><td>${esc(t.phone) || '—'}</td></tr><tr><th>SIP এক্সটেনশন</th><td>${esc(t.sip_extension) || '—'}</td></tr><tr><th>শেষ লগইন</th><td>${esc(t.last_login_at || 'কখনো না')}</td></tr></table></div>`;
      return render(req, res, t.name, body, { active: 'users' });
    }
    const info = `<form method="post" action="/users/${t.id}" class="card setting-card"><h2><span class="ic-box">${icon('contact')}</span>তথ্য</h2>${userForm(req, t, false)}<button class="btn">${icon('check')}সেভ করুন</button></form>`;
    const account = `<div class="card setting-card"><h2><span class="ic-box">${icon('key')}</span>অ্যাকাউন্ট</h2>
<p class="help">শেষ লগইন: ${esc(t.last_login_at || 'কখনো না')} · তৈরি: ${esc(t.created_at.slice(0, 16))}</p>
<div class="row"><form method="post" action="/users/${t.id}/reset-password"><button class="btn ghost">${icon('key')}নতুন অস্থায়ী পাসওয়ার্ড</button></form>
<form method="post" action="/users/${t.id}/active"><button class="btn ${t.active ? 'danger' : ''}">${icon('power')}${t.active ? 'অ্যাকাউন্ট বন্ধ করুন' : 'অ্যাকাউন্ট চালু করুন'}</button></form></div>
<p class="help" style="margin-top:10px">বন্ধ করলে বা পাসওয়ার্ড রিসেট করলে সে সাথে সাথে লগআউট হয়ে যাবে। তার সব কাজের রেকর্ড থেকে যাবে।</p></div>`;
    render(req, res, t.name, `${head}${info}${account}${permissionCard(req, t)}`, { active: 'users' });
  });

  app.post('/users/:id', loadTarget, manageTarget, (req, res) => {
    const t = req.target;
    const f = readUserForm(req, t);
    if (!f.error && t.role === 'super_admin' && f.role !== 'super_admin' && t.active && auth.activeSuperAdmins() <= 1) {
      f.error = 'শেষ সুপার অ্যাডমিনের রোল বদলানো যায় না';
    }
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect(`/users/${t.id}`);
    }
    const roleChanged = f.role !== t.role;
    db.prepare('UPDATE users SET name = ?, role = ?, team_id = ?, phone = ?, sip_extension = ?, session_version = session_version + ? WHERE id = ?').run(
      f.name, f.role, f.teamId, f.phone, f.ext, roleChanged ? 1 : 0, t.id
    );
    // টিম লিডার আর টিম লিডার না থাকলে বা অন্য টিমে গেলে, আগের টিমের লিডার পদ খালি
    if (t.role === 'team_leader' && (f.role !== 'team_leader' || f.teamId !== t.team_id)) {
      db.prepare('UPDATE teams SET leader_id = NULL WHERE leader_id = ?').run(t.id);
    }
    const changes = [];
    if (f.name !== t.name) changes.push(`নাম: ${t.name} → ${f.name}`);
    if (roleChanged) changes.push(`রোল: ${roleLabel(t.role)} → ${roleLabel(f.role)}`);
    if ((f.teamId || null) !== (t.team_id || null)) changes.push(`টিম: ${teamName(t.team_id) || 'নেই'} → ${teamName(f.teamId) || 'নেই'}`);
    if (f.phone !== t.phone) changes.push('ফোন বদল');
    if (f.ext !== t.sip_extension) changes.push(`SIP: ${f.ext || 'নেই'}`);
    if (changes.length) audit(req, 'ইউজার বদল', `${f.name}: ${changes.join(', ')}`);
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect(`/users/${t.id}`);
  });

  app.post('/users/:id/active', loadTarget, manageTarget, (req, res) => {
    const t = req.target;
    if (t.id === req.user.id) {
      flash(req, 'err', 'নিজের অ্যাকাউন্ট নিজে বন্ধ করা যায় না');
      return res.redirect(`/users/${t.id}`);
    }
    if (t.active && t.role === 'super_admin' && auth.activeSuperAdmins() <= 1) {
      flash(req, 'err', 'শেষ সুপার অ্যাডমিন বন্ধ করা যায় না');
      return res.redirect(`/users/${t.id}`);
    }
    db.prepare('UPDATE users SET active = ?, session_version = session_version + 1 WHERE id = ?').run(t.active ? 0 : 1, t.id);
    audit(req, t.active ? 'অ্যাকাউন্ট বন্ধ' : 'অ্যাকাউন্ট চালু', t.name);
    flash(req, 'ok', t.active ? `${t.name} এর অ্যাকাউন্ট বন্ধ করা হয়েছে` : `${t.name} এর অ্যাকাউন্ট চালু করা হয়েছে`);
    res.redirect(`/users/${t.id}`);
  });

  app.post('/users/:id/reset-password', loadTarget, manageTarget, (req, res) => {
    const t = req.target;
    const pw = randomPassword();
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?').run(auth.hashPassword(pw), t.id);
    audit(req, 'পাসওয়ার্ড রিসেট', t.name);
    flash(req, 'ok', `${t.name} এর নতুন অস্থায়ী পাসওয়ার্ড: ${pw} (এখনই লিখে রাখুন, আর দেখা যাবে না)`);
    res.redirect(`/users/${t.id}`);
  });

  // প্রতিটা অনুমতি তিনভাবে: রোল অনুযায়ী / চালু / বন্ধ
  function permissionCard(req, t) {
    if (t.role === 'super_admin') {
      return `<div class="card setting-card"><h2><span class="ic-box">${icon('shield')}</span>অনুমতি</h2><p class="muted" style="margin:0">সুপার অ্যাডমিন সবসময় সবকিছু করতে পারেন।</p></div>`;
    }
    const o = auth.overrides(t);
    let group = '';
    const rows = PERMISSIONS.map((p) => {
      let g = '';
      if (p.group !== group) {
        group = p.group;
        g = `<tr class="perm-group"><td colspan="2">${esc(group)}</td></tr>`;
      }
      const def = auth.roleDefault(t.role, p.key);
      const cur = p.key in o ? (o[p.key] ? '1' : '0') : 'd';
      const editable = auth.canGrant(req.user, p.key);
      const dis = editable ? '' : 'disabled';
      const radio = (v, label, cls = '') =>
        `<label class="${cls} ${editable ? '' : 'dis'}"><input type="radio" name="p_${p.key}" value="${v}" ${cur === v ? 'checked' : ''} ${dis}>${label}</label>`;
      const effective = p.key in o ? !!o[p.key] : def;
      return `${g}<tr><td>${esc(p.label)}${p.phase > 1 ? `<span class="phase">ধাপ ${bn(p.phase)}</span>` : ''}</td>
<td class="nowrap"><span class="tri">${radio('d', `রোল অনুযায়ী (${def ? 'হ্যাঁ' : 'না'})`)}${radio('1', 'চালু')}${radio('0', 'বন্ধ', 'no')}</span>
<span class="pill ${effective ? 'green' : 'gray'}" style="margin-left:8px">${effective ? 'পারবে' : 'পারবে না'}</span></td></tr>`;
    }).join('');
    return `<form method="post" action="/users/${t.id}/permissions" class="card flush setting-card"><div class="card-head"><h2><span class="ic-box">${icon('shield')}</span>${esc(t.name)} এর আলাদা অনুমতি</h2></div>
<p class="help" style="padding:0 20px">"রোল অনুযায়ী" থাকলে ${esc(roleLabel(t.role))} রোলের যা নিয়ম তাই চলবে। এই ইউজারের জন্য আলাদা করে চালু বা বন্ধ করতে পারেন। আপনার নিজের যে অনুমতি নেই সেটা অন্যকে দেওয়া যায় না।</p>
<div class="scroll"><table class="perm-table">${rows}</table></div><div class="card-foot"><span class="muted">"ধাপ" লেখা অনুমতিগুলো সেই ধাপের কাজ চালু হলে কাজ করবে</span><button class="btn">${icon('check')}অনুমতি সেভ করুন</button></div></form>`;
  }

  app.post('/users/:id/permissions', loadTarget, manageTarget, (req, res) => {
    const t = req.target;
    const o = auth.overrides(t);
    const changed = [];
    for (const p of PERMISSIONS) {
      if (!auth.canGrant(req.user, p.key)) continue; // যেটা নিজের নেই সেটা ছোঁয়া যাবে না
      const v = req.body[`p_${p.key}`];
      const before = p.key in o ? String(Number(o[p.key])) : 'd';
      if (v === 'd') delete o[p.key];
      else if (v === '1') o[p.key] = 1;
      else if (v === '0') o[p.key] = 0;
      else continue;
      if (before !== v) changed.push(`${p.label}: ${v === 'd' ? 'রোল অনুযায়ী' : v === '1' ? 'চালু' : 'বন্ধ'}`);
    }
    db.prepare('UPDATE users SET perms_json = ? WHERE id = ?').run(JSON.stringify(o), t.id);
    if (changed.length) audit(req, 'অনুমতি বদল', `${t.name}: ${changed.join('; ')}`);
    flash(req, 'ok', changed.length ? 'অনুমতি সেভ হয়েছে' : 'কিছু বদলায়নি');
    res.redirect(`/users/${t.id}`);
  });

  // ---------- টিম ----------
  const teamsView = (req, res, next) => (can(req, 'teams.manage') || (req.user.panel === 'central' && can(req, 'users.view')) ? next() : forbidden(req, res));

  app.get('/teams', teamsView, (req, res) => {
    const teams = db
      .prepare(
        `SELECT t.*, l.name AS leader_name, l.id AS lid,
           (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id AND u.active = 1) AS members
         FROM teams t LEFT JOIN users l ON l.id = t.leader_id ORDER BY t.name`
      )
      .all();
    const manage = can(req, 'teams.manage');
    const rows = teams.length
      ? `<div class="scroll"><table><tr><th>টিম</th><th>টিম লিডার</th><th>চালু সদস্য</th></tr>${teams
          .map((t) => `<tr><td><a href="/teams/${t.id}"><b>${esc(t.name)}</b></a></td><td>${t.leader_name ? esc(t.leader_name) : '<span class="muted">ঠিক করা নেই</span>'}</td><td class="mono">${bn(t.members)}</td></tr>`)
          .join('')}</table></div>`
      : '<div class="empty">এখনো কোনো টিম নেই</div>';
    const create = manage
      ? `<form method="post" action="/teams" class="card"><h2>${icon('plus')}নতুন টিম</h2><div class="row" style="flex-wrap:nowrap"><input type="text" name="name" placeholder="টিমের নাম, যেমন: টিম ঢাকা" required maxlength="60"><button class="btn">তৈরি করুন</button></div></form>`
      : '';
    render(req, res, 'টিম', `${pageHead('টিম', `${bn(teams.length)}টি টিম`)}${create}<div class="card flush">${rows}</div>`, { active: 'teams' });
  });

  app.post('/teams', need('teams.manage'), (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (!name) {
      flash(req, 'err', 'টিমের নাম দিন');
      return res.redirect('/teams');
    }
    if (db.prepare('SELECT 1 FROM teams WHERE name = ?').get(name)) {
      flash(req, 'err', 'এই নামে টিম আগে থেকেই আছে');
      return res.redirect('/teams');
    }
    const info = db.prepare('INSERT INTO teams (name, created_at) VALUES (?, ?)').run(name, time.now());
    audit(req, 'টিম তৈরি', name);
    flash(req, 'ok', `"${name}" টিম তৈরি হয়েছে। এখন টিম লিডার আর সদস্য যোগ করুন।`);
    res.redirect(`/teams/${info.lastInsertRowid}`);
  });

  function loadTeam(req, res, next) {
    const t = db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(req.params.id));
    if (!t) return res.redirect('/teams');
    req.team = t;
    next();
  }

  app.get('/teams/:id', teamsView, loadTeam, (req, res) => {
    const t = req.team;
    const manage = can(req, 'teams.manage');
    const members = teamMembers(t.id);
    const leaders = db.prepare("SELECT id, name, team_id FROM users WHERE role = 'team_leader' AND active = 1 ORDER BY name").all();
    const candidates = db
      .prepare("SELECT id, name, role, team_id FROM users WHERE role IN ('agent','team_leader') AND active = 1 AND (team_id IS NULL OR team_id != ?) ORDER BY team_id IS NOT NULL, name")
      .all(t.id);
    const memberRows = members.length
      ? `<div class="scroll"><table><tr><th>নাম</th><th>রোল</th><th>অবস্থা</th>${manage ? '<th></th>' : ''}</tr>${members
          .map(
            (m) => `<tr><td><a href="/users/${m.id}"><b>${esc(m.name)}</b></a>${m.id === t.leader_id ? ' <span class="pill green">লিডার</span>' : ''}</td><td>${rolePill(m.role, roleLabel(m.role))}</td><td>${activePill(m)}</td>
${manage ? `<td style="text-align:right"><form method="post" action="/teams/${t.id}/remove"><input type="hidden" name="user_id" value="${m.id}"><button class="btn ghost small">${icon('x')}বাদ দিন</button></form></td>` : ''}</tr>`
          )
          .join('')}</table></div>`
      : '<div class="empty">এই টিমে এখনো কেউ নেই</div>';
    let manageCards = '';
    if (manage) {
      const leaderOpts = [['', '— কেউ না —'], ...leaders.map((l) => [l.id, l.name + (l.team_id && l.team_id !== t.id ? ` (এখন ${teamName(l.team_id)})` : '')])];
      const candOpts = candidates.map((c) => [c.id, `${c.name} — ${roleLabel(c.role)}${c.team_id ? ` (এখন ${teamName(c.team_id)})` : ''}`]);
      manageCards = `<div class="cols"><form method="post" action="/teams/${t.id}" class="card"><h2>${icon('settings')}টিমের নাম ও লিডার</h2>
${field('টিমের নাম', `<input type="text" name="name" value="${esc(t.name)}" required maxlength="60">`)}
${field('টিম লিডার', `<select name="leader_id">${options(leaderOpts, t.leader_id)}</select>`, 'শুধু "টিম লিডার" রোলের ইউজার এখানে আসবে। অন্য টিমের লিডার বেছে নিলে তিনি এই টিমে চলে আসবেন।')}
<button class="btn">${icon('check')}সেভ করুন</button></form>
<form method="post" action="/teams/${t.id}/add" class="card"><h2>${icon('userPlus')}সদস্য যোগ করুন</h2>
${candOpts.length ? `${field('এজেন্ট বেছে নিন', `<select name="user_ids" multiple size="8" style="height:auto">${options(candOpts, '')}</select>`, 'Ctrl (মোবাইলে চেপে ধরে) দিয়ে একসাথে কয়েকজন বাছা যায়। অন্য টিমে থাকলে সেখান থেকে সরে এখানে আসবে।')}<button class="btn">${icon('plus')}যোগ করুন</button>` : '<p class="muted">যোগ করার মতো চালু এজেন্ট নেই। আগে <a href="/users/new">নতুন এজেন্ট</a> তৈরি করুন।</p>'}</form></div>`;
    }
    const danger = manage
      ? `<form method="post" action="/teams/${t.id}/delete" class="card danger-zone" onsubmit="return confirm('টিমটা মুছে ফেলবেন? সদস্যরা কোনো টিমে থাকবে না।')"><h2>${icon('trash')}টিম মুছে ফেলা</h2><p class="help">সদস্যদের অ্যাকাউন্ট থাকবে, শুধু তারা কোনো টিমে থাকবে না।</p><button class="btn danger small">${icon('trash')}টিম মুছুন</button></form>`
      : '';
    const leader = t.leader_id ? getUser(t.leader_id) : null;
    render(req, res, t.name, `<a href="/teams" class="crumb">${icon('back')}সব টিম</a>${pageHead(t.name, `টিম লিডার: ${leader ? leader.name : 'ঠিক করা নেই'} · ${bn(members.length)} জন সদস্য`)}
${manageCards}<div class="card flush"><div class="card-head"><h2>${icon('team')}সদস্য</h2></div>${memberRows}</div>${danger}`, { active: 'teams' });
  });

  app.post('/teams/:id', need('teams.manage'), loadTeam, (req, res) => {
    const t = req.team;
    const name = String(req.body.name || '').trim().slice(0, 60);
    const leaderId = req.body.leader_id ? Number(req.body.leader_id) : null;
    if (!name) {
      flash(req, 'err', 'টিমের নাম দিন');
      return res.redirect(`/teams/${t.id}`);
    }
    if (db.prepare('SELECT 1 FROM teams WHERE name = ? AND id != ?').get(name, t.id)) {
      flash(req, 'err', 'এই নামে আরেকটা টিম আছে');
      return res.redirect(`/teams/${t.id}`);
    }
    let leader = null;
    if (leaderId) {
      leader = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'team_leader' AND active = 1").get(leaderId);
      if (!leader) {
        flash(req, 'err', 'টিম লিডার পাওয়া যায়নি (রোল "টিম লিডার" আর চালু থাকতে হবে)');
        return res.redirect(`/teams/${t.id}`);
      }
    }
    db.transaction(() => {
      db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(name, t.id);
      if (leader) {
        db.prepare('UPDATE teams SET leader_id = NULL WHERE leader_id = ? AND id != ?').run(leader.id, t.id);
        db.prepare('UPDATE users SET team_id = ? WHERE id = ?').run(t.id, leader.id);
      }
      db.prepare('UPDATE teams SET leader_id = ? WHERE id = ?').run(leader ? leader.id : null, t.id);
    })();
    audit(req, 'টিম বদল', `${name}: লিডার ${leader ? leader.name : 'নেই'}`);
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/add', need('teams.manage'), loadTeam, (req, res) => {
    const t = req.team;
    const ids = [].concat(req.body.user_ids || []).map(Number).filter(Boolean);
    const names = [];
    db.transaction(() => {
      for (const id of ids) {
        const u = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('agent','team_leader')").get(id);
        if (!u || u.team_id === t.id) continue;
        if (u.role === 'team_leader') db.prepare('UPDATE teams SET leader_id = NULL WHERE leader_id = ?').run(u.id);
        db.prepare('UPDATE users SET team_id = ? WHERE id = ?').run(t.id, u.id);
        names.push(u.name);
      }
    })();
    if (names.length) audit(req, 'টিমে সদস্য যোগ', `${t.name}: ${names.join(', ')}`);
    flash(req, names.length ? 'ok' : 'err', names.length ? `${bn(names.length)} জন যোগ হয়েছে` : 'কাউকে বাছা হয়নি');
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/remove', need('teams.manage'), loadTeam, (req, res) => {
    const t = req.team;
    const u = getUser(req.body.user_id);
    if (u && u.team_id === t.id) {
      db.prepare('UPDATE users SET team_id = NULL WHERE id = ?').run(u.id);
      if (t.leader_id === u.id) db.prepare('UPDATE teams SET leader_id = NULL WHERE id = ?').run(t.id);
      audit(req, 'টিম থেকে বাদ', `${t.name}: ${u.name}`);
      flash(req, 'ok', `${u.name} কে টিম থেকে বাদ দেওয়া হয়েছে`);
    }
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/delete', need('teams.manage'), loadTeam, (req, res) => {
    const t = req.team;
    db.transaction(() => {
      db.prepare('UPDATE users SET team_id = NULL WHERE team_id = ?').run(t.id);
      db.prepare('DELETE FROM teams WHERE id = ?').run(t.id);
    })();
    audit(req, 'টিম মুছে ফেলা', t.name);
    flash(req, 'ok', `"${t.name}" টিম মুছে ফেলা হয়েছে`);
    res.redirect('/teams');
  });

  // ---------- রোল ও অনুমতি (শুধু সুপার অ্যাডমিন) ----------
  const EDIT_ROLES = ROLES.filter((r) => r.key !== 'super_admin');
  app.get('/roles', superOnly, (req, res) => {
    let group = '';
    const rows = PERMISSIONS.map((p) => {
      let g = '';
      if (p.group !== group) {
        group = p.group;
        g = `<tr class="perm-group"><td colspan="${ROLES.length + 1}">${esc(group)}</td></tr>`;
      }
      const cells = EDIT_ROLES.map((r) => `<td class="c"><input type="checkbox" name="${r.key}__${p.key}" value="1" ${auth.roleDefault(r.key, p.key) ? 'checked' : ''} aria-label="${esc(r.label)}: ${esc(p.label)}"></td>`).join('');
      return `${g}<tr><td>${esc(p.label)}${p.phase > 1 ? `<span class="phase">ধাপ ${bn(p.phase)}</span>` : ''}</td><td class="c"><input type="checkbox" checked disabled></td>${cells}</tr>`;
    }).join('');
    const body = `${pageHead('রোল ও অনুমতি', 'কোন রোল কী করতে পারবে। প্রতিটা ইউজারের জন্য আলাদা করে বদলাতে চাইলে সেই ইউজারের পেজে যান।')}
<form method="post" action="/roles" class="card flush"><div class="scroll"><table class="perm-table"><tr><th>অনুমতি</th><th class="c">${esc(ROLE.super_admin.label)}</th>${EDIT_ROLES.map((r) => `<th class="c">${esc(r.label)}</th>`).join('')}</tr>${rows}</table></div>
<div class="card-foot"><span class="muted">সুপার অ্যাডমিন সবসময় সবকিছু পারেন</span><button class="btn">${icon('check')}সেভ করুন</button></div></form>
<form method="post" action="/roles/reset" onsubmit="return confirm('সব রোলের অনুমতি শুরুর মানে ফিরিয়ে নেবেন?')"><button class="btn ghost small">${icon('refresh')}শুরুর মানে ফিরিয়ে নিন</button></form>`;
    render(req, res, 'রোল ও অনুমতি', body, { active: 'roles' });
  });

  app.post('/roles', superOnly, (req, res) => {
    const up = db.prepare('INSERT INTO role_permissions (role, perm, allowed) VALUES (?, ?, ?) ON CONFLICT(role, perm) DO UPDATE SET allowed = excluded.allowed');
    const changed = [];
    db.transaction(() => {
      for (const r of EDIT_ROLES) {
        for (const p of PERMISSIONS) {
          const v = req.body[`${r.key}__${p.key}`] === '1' ? 1 : 0;
          if (!!v !== auth.roleDefault(r.key, p.key)) changed.push(`${r.label} — ${p.label}: ${v ? 'চালু' : 'বন্ধ'}`);
          up.run(r.key, p.key, v);
        }
      }
    })();
    if (changed.length) audit(req, 'রোলের অনুমতি বদল', changed.join('; '));
    flash(req, 'ok', changed.length ? `${bn(changed.length)}টি অনুমতি বদলানো হয়েছে` : 'কিছু বদলায়নি');
    res.redirect('/roles');
  });

  app.post('/roles/reset', superOnly, (req, res) => {
    db.prepare('DELETE FROM role_permissions').run();
    audit(req, 'রোলের অনুমতি শুরুর মানে ফেরত');
    flash(req, 'ok', 'সব রোলের অনুমতি শুরুর মানে ফিরিয়ে নেওয়া হয়েছে');
    res.redirect('/roles');
  });

  // ---------- অডিট লগ ----------
  function auditTable(rows) {
    if (!rows.length) return '<div class="empty">এখনো কিছু নেই</div>';
    return `<div class="scroll"><table><tr><th>সময়</th><th>কে</th><th>কী করলেন</th><th>বিস্তারিত</th></tr>${rows
      .map((r) => `<tr><td class="nowrap muted">${esc(r.created_at.slice(0, 16))}</td><td class="nowrap">${esc(r.user_name || 'সিস্টেম')}</td><td class="nowrap"><b>${esc(r.action)}</b></td><td class="msg">${esc(r.details || '')}</td></tr>`)
      .join('')}</table></div>`;
  }

  app.get('/audit', need('audit.view'), (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const per = 100;
    const q = String(req.query.q || '').trim();
    const where = q ? 'WHERE user_name LIKE ? OR action LIKE ? OR details LIKE ?' : '';
    const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const total = db.prepare(`SELECT COUNT(*) c FROM audit_log ${where}`).get(...params).c;
    const rows = db.prepare(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, per, (page - 1) * per);
    const pages = Math.max(1, Math.ceil(total / per));
    const qs = (p) => `/audit?page=${p}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
    const nav = `<div class="card-foot"><span class="muted">পেজ ${bn(page)} / ${bn(pages)} · মোট ${bn(total)}</span><div class="row">${page > 1 ? `<a class="btn ghost small" href="${qs(page - 1)}">আগের</a>` : ''}${page < pages ? `<a class="btn ghost small" href="${qs(page + 1)}">পরের</a>` : ''}</div></div>`;
    const filter = `<form class="filters" method="get" action="/audit"><label><span>খুঁজুন</span><input type="search" name="q" value="${esc(q)}" placeholder="নাম বা কাজ"></label><button class="btn ghost">${icon('search')}খুঁজুন</button></form>`;
    render(req, res, 'অডিট লগ', `${pageHead('অডিট লগ', 'কে কখন কী করলেন')}${filter}<div class="card flush">${auditTable(rows)}${nav}</div>`, { active: 'audit' });
  });

  app.use((req, res) => render(req, res, 'পাওয়া যায়নি', `<div class="card"><h2>পেজটা পাওয়া যায়নি</h2><a class="btn ghost" href="/">${icon('back')}ড্যাশবোর্ডে ফিরুন</a></div>`, { status: 404 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).send('কিছু একটা ভুল হয়েছে। আবার চেষ্টা করুন।');
  });

  return app;
}

if (require.main === module) {
  dbm.init();
  const created = auth.bootstrap();
  if (created) console.log('প্রথম সুপার অ্যাডমিন তৈরি হয়েছে — প্রথম লগইনে পাসওয়ার্ড বদলাতে হবে');
  if (!process.env.SESSION_SECRET) console.warn('সতর্কতা: .env এ SESSION_SECRET নেই — প্রতিবার রিস্টার্টে সবাই লগআউট হবে');
  const port = Number(process.env.PORT) || 3200;
  createApp().listen(port, process.env.HOST || '127.0.0.1', () => console.log(`কল সেন্টার CRM চলছে: http://127.0.0.1:${port}`));
}

module.exports = { createApp, DEFAULTS };
