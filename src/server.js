require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const dbm = require('./db');
const auth = require('./auth');
const time = require('./time');
const { ROLES, ROLE, PERMISSIONS, DEFAULTS, roleLabel, rank } = require('./roles');
const path = require('path');
const secret = require('./secret');
const leads = require('./leads');
const hotline = require('./hotline');
const { esc, bn, icon, stat, initials, layout, rolePill, pageHead, field, options, callButton } = require('./views');

const AGENT_ROLES = ['team_leader', 'agent'];
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;

function createApp() {
  const db = dbm.get();
  const app = express();
  // async হ্যান্ডলারের এরর যেন এরর পেজে যায় (Express 4 নিজে থেকে ধরে না)
  for (const m of ['use', 'get', 'post', 'patch']) {
    const orig = app[m].bind(app);
    app[m] = (...args) =>
      orig(...args.map((h) => (typeof h === 'function' && h.length < 4 && !h.handle ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h)));
  }
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use('/api', express.json({ limit: '50kb' }));
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h', index: false }));
  app.use(async (req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(
    session({
      store: new auth.DbStore(),
      name: 'crm.sid',
      secret: process.env.SESSION_SECRET || secret.derived('session') || crypto.randomBytes(32).toString('hex'),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', maxAge: 12 * 3600 * 1000 },
    })
  );

  // অন্য সাইট থেকে ফর্ম জমা ঠেকানো
  app.use(async (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) return res.status(403).send('Forbidden');
      } catch {
        return res.status(403).send('Forbidden');
      }
    }
    next();
  });

  app.get('/healthz', async (req, res) => res.json({ ok: !!(await db.one('SELECT 1 AS ok')) }));

  // ---------- লগইন করা ইউজার ----------
  function decorate(u) {
    const r = ROLE[u.role] || { label: u.role, panel: 'agent' };
    return { ...u, roleLabel: r.label, panel: r.panel, panelLabel: r.panel === 'central' ? 'মাদার প্যানেল' : 'এজেন্ট প্যানেল' };
  }
  app.use(async (req, res, next) => {
    if (!req.session.uid) return next();
    await dbm.refreshCache();
    const u = (await db.one('SELECT * FROM users WHERE id = ?', req.session.uid));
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
      n.push({ href: '/calls', label: 'আমার কল', icon: 'phone', on: active === 'calls' });
      n.push({ href: '/missed', label: can(req, 'calls.view_team') && u.team_id ? 'টিমের মিসড কল' : 'আমার মিসড কল', icon: 'phoneMissed', on: active === 'missed' });
      if (can(req, 'leads.own') || can(req, 'leads.view_team')) {
        n.push({ href: '/leads', label: can(req, 'leads.view_team') && u.team_id ? 'টিমের লিড' : 'আমার লিড', icon: 'contact', on: active === 'leads' });
        n.push({ href: '/leads?fu=today', label: 'আজকের ফলো-আপ', icon: 'clock' });
      }
      if (can(req, 'team.view') && u.team_id) n.push({ href: '/team', label: 'আমার টিম', icon: 'team', on: active === 'team' });
    } else {
      n.push({ section: 'কল সেন্টার' });
      if (can(req, 'calls.view_all') || can(req, 'calls.view_team') || can(req, 'calls.make')) n.push({ href: '/calls', label: 'কল', icon: 'phone', on: active === 'calls' });
      if (can(req, 'calls.view_all')) n.push({ href: '/hotline', label: 'হটলাইনের কল', icon: 'headset', on: active === 'hotline' });
      n.push({ href: '/missed', label: 'মিসড কল', icon: 'phoneMissed', on: active === 'missed' });
      if (can(req, 'leads.view_all') || can(req, 'leads.own')) n.push({ href: '/leads', label: 'লিড সেন্টার', icon: 'contact', on: active === 'leads' });
      n.push({ label: 'SMS', icon: 'message', soon: true });
      n.push({ label: 'রিপোর্ট', icon: 'bar', soon: true });
    }
    const admin = [];
    if (can(req, 'users.view')) admin.push({ href: '/users', label: 'ইউজার ও এজেন্ট', icon: 'users', on: active === 'users' });
    if (can(req, 'teams.manage') || (u.panel === 'central' && can(req, 'users.view')))
      admin.push({ href: '/teams', label: 'টিম', icon: 'team', on: active === 'teams' });
    if (u.role === 'super_admin') admin.push({ href: '/roles', label: 'রোল ও অনুমতি', icon: 'shield', on: active === 'roles' });
    if (u.role === 'super_admin') admin.push({ href: '/settings', label: 'সেটিংস', icon: 'settings', on: active === 'settings' });
    if (can(req, 'audit.view')) admin.push({ href: '/audit', label: 'অডিট লগ', icon: 'list', on: active === 'audit' });
    if (admin.length) n.push({ section: 'ব্যবস্থাপনা' }, ...admin);
    return n;
  }

  const render = (req, res, title, body, opts = {}) => {
    const fl = req.session.flash;
    delete req.session.flash;
    const nav = req.user && !req.user.must_change_password ? navFor(req, opts.active) : null;
    const phone = !!nav && can(req, 'calls.make');
    res.status(opts.status || 200).send(layout({ title, body, flash: fl, user: req.user, nav, phone }));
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
  // একই ইউজারনেমে ৫ বার ভুল হলে ১৫ মিনিট বন্ধ। পুরো অফিস সাধারণত একই IP থেকে আসে,
  // তাই IP এর সীমা অনেক বেশি — একজনের ভুলে বাকিরা আটকাবে না।
  function fail(key, limit) {
    const a = attempts.get(key) || { n: 0, until: 0 };
    a.n++;
    if (a.n >= limit) Object.assign(a, { n: 0, until: Date.now() + 15 * 60 * 1000 });
    attempts.set(key, a);
  }

  app.get('/login', async (req, res) => {
    if (req.user) return res.redirect('/');
    const noUsers = (await db.one('SELECT COUNT(*) c FROM users')).c === 0;
    const note = noUsers
      ? `<div class="warn">এখনো কোনো ইউজার নেই। সার্ভারের .env ফাইলে INITIAL_ADMIN_USER আর INITIAL_ADMIN_PASSWORD দিয়ে প্যানেল আবার চালু করুন।</div>`
      : '';
    render(req, res, 'লগইন', `${note}<div class="login card"><h2>প্যানেলে লগইন</h2><p class="sub">আপনার ইউজারনেম আর পাসওয়ার্ড দিন</p>
<form method="post" action="/login"><label class="f"><span>ইউজারনেম</span><input type="text" name="username" autocomplete="username" autofocus required></label>
<label class="f"><span>পাসওয়ার্ড</span><input type="password" name="password" autocomplete="current-password" required></label><button class="btn">লগইন ${icon('arrow')}</button></form></div>`);
  });

  app.post('/login', async (req, res) => {
    const username = String(req.body.username || '').trim();
    const ipKey = `ip:${req.ip}`;
    const userKey = `u:${username.toLowerCase()}`;
    if (blocked(ipKey) || blocked(userKey)) {
      flash(req, 'err', 'অনেকবার ভুল হয়েছে, ১৫ মিনিট পরে চেষ্টা করুন');
      return res.redirect('/login');
    }
    const u = username ? (await db.one('SELECT * FROM users WHERE lower(username) = lower(?)', username)) : null;
    const ok = auth.verifyPassword(req.body.password || '', u ? u.password_hash : auth.DUMMY_HASH) && u;
    if (!ok || !u.active) {
      fail(ipKey, 50);
      fail(userKey, 5);
      if (u) await dbm.audit(u, 'লগইন ব্যর্থ', u.active ? 'ভুল পাসওয়ার্ড' : 'বন্ধ অ্যাকাউন্ট', req.ip);
      flash(req, 'err', u && ok && !u.active ? 'এই অ্যাকাউন্ট বন্ধ করা আছে' : 'ইউজারনেম বা পাসওয়ার্ড ভুল');
      return res.redirect('/login');
    }
    attempts.delete(ipKey);
    attempts.delete(userKey);
    await new Promise((done, bad) => req.session.regenerate((e) => (e ? bad(e) : done())));
    {
      req.session.uid = u.id;
      req.session.sv = u.session_version;
      await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', time.now(), u.id);
      await dbm.audit(u, 'লগইন', null, req.ip);
      res.redirect('/');
    }
  });

  app.post('/logout', async (req, res) => {
    if (req.user) await audit(req, 'লগআউট');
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
  app.post('/password', async (req, res) => {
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
    await db.run('UPDATE users SET password_hash = ?, must_change_password = 0, session_version = ? WHERE id = ?', auth.hashPassword(req.body.next), sv, u.id);
    req.session.sv = sv; // অন্য ডিভাইসের সেশন বাতিল, এটা চালু থাকবে
    await audit(req, 'নিজের পাসওয়ার্ড বদল');
    flash(req, 'ok', 'পাসওয়ার্ড বদলানো হয়েছে');
    res.redirect('/');
  });

  app.use((req, res, next) => (req.user.must_change_password ? res.redirect('/password') : next()));

  // ---------- সাহায্যকারী ----------
  const teamsList = () => dbm.teams();
  const teamName = (id) => (id ? (dbm.teams().find((t) => t.id === Number(id)) || {}).name || '' : '');
  const activePill = (u) => (u.active ? '<span class="pill green">চালু</span>' : '<span class="pill gray">বন্ধ</span>');
  const getUser = async (id) => (await db.one('SELECT * FROM users WHERE id = ?', Number(id)));
  const randomPassword = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    return Array.from(crypto.randomBytes(10), (b) => chars[b % chars.length]).join('');
  };
  const teamMembers = async (teamId) =>
    await db.all('SELECT * FROM users WHERE team_id = ? ORDER BY CASE role WHEN \'team_leader\' THEN 0 ELSE 1 END, name', teamId);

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
    return `<div class="scroll"><table><tr><th>নাম</th><th>রোল</th>${showTeam ? '<th>টিম</th>' : ''}<th>ফোন</th><th>SIP নাম্বার</th><th>অবস্থা</th><th>শেষ লগইন</th></tr>${trs}</table></div>`;
  }

  // ---------- ড্যাশবোর্ড ----------
  app.get('/', async (req, res) => {
    const u = req.user;
    const hello = `<h1>স্বাগতম, ${esc(u.name)}</h1><p class="sub">${esc(u.roleLabel)} · ${esc(u.panelLabel)}${u.team_id ? ` · টিম: ${esc(teamName(u.team_id))}` : ''}</p>`;
    let body;
    if (u.panel === 'agent') {
      const comingNote = `<div class="status-line">${icon('clock')}<div>হটলাইনে কেউ কল করে না পেলে সেই মিসড কল এখানে আপনার নামে আসবে।</div></div>`;
      let team = '';
      if (u.role === 'team_leader' && u.team_id && can(req, 'team.view')) {
        const members = (await teamMembers(u.team_id)).filter((m) => m.id !== u.id);
        team = `<div class="card flush"><div class="card-head"><h2>${icon('team')}আমার টিম (${bn(members.length)} জন)</h2><a class="link-more" href="/team">সব দেখুন ${icon('arrow')}</a></div>${userTable(members, req, { showTeam: false })}</div>`;
      }
      const dayStart = `${time.now().slice(0, 10)} 00:00:00`;
      const mine = await db.one("SELECT COUNT(*) total, COUNT(*) FILTER (WHERE status = 'answered') answered FROM call_log WHERE user_id = ? AND started_at >= ?", u.id, dayStart);
      const myMissed = await hotline.myOpenCount(u.id);
      const lc = can(req, 'leads.own') ? await leads.countsFor(u.id) : { open: 0, today: 0, overdue: 0 };
      const late = lc.overdue ? `<div class="warn">${bn(lc.overdue)}টি ফলো-আপের সময় পেরিয়ে গেছে। <a href="/leads?fu=overdue">দেখুন</a></div>` : '';
      body = `${hello}${late}<div class="grid stats">${stat('phone', bn(mine.total), 'আজ আমার কল')}${stat('phoneMissed', bn(myMissed), 'আমাকে দেওয়া মিসড কল', 'amber')}${stat('check', bn(mine.answered), 'আজ কথা হয়েছে', 'green')}${stat('contact', bn(lc.open), 'আমার চালু লিড', 'violet')}${stat('clock', bn(lc.today), 'আজকের ফলো-আপ', 'blue')}</div>${comingNote}${team}`;
    } else {
      const count = async (sql, ...p) => (await db.one(sql, ...p)).c;
      const agents = await count("SELECT COUNT(*) c FROM users WHERE role IN ('agent','team_leader') AND active = 1");
      const leaders = await count("SELECT COUNT(*) c FROM users WHERE role = 'team_leader' AND active = 1");
      const teams = await count('SELECT COUNT(*) c FROM teams');
      const staff = await count("SELECT COUNT(*) c FROM users WHERE role NOT IN ('agent','team_leader') AND active = 1");
      const noTeam = await count("SELECT COUNT(*) c FROM users WHERE role IN ('agent','team_leader') AND active = 1 AND team_id IS NULL");
      const today = time.now().slice(0, 10);
      const loggedToday = await count('SELECT COUNT(*) c FROM users WHERE active = 1 AND last_login_at >= ?', `${today} 00:00:00`);
      const openMissed = can(req, 'missed.assign') ? await hotline.unassignedCount() : 0;
      const missedWarn = openMissed ? `<div class="warn">${bn(openMissed)}টি মিসড কল এখনো কাউকে দেওয়া হয়নি। <a href="/missed?tab=open">দেখুন</a></div>` : '';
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
        const rows = (await db.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 8'));
        recent = `<div class="card flush"><div class="card-head"><h2>${icon('activity')}সাম্প্রতিক কাজ</h2><a class="link-more" href="/audit">সব দেখুন ${icon('arrow')}</a></div>${auditTable(rows)}</div>`;
      }
      const actions = auth.assignableRoles(u).length ? `<a class="btn" href="/users/new">${icon('userPlus')}নতুন ইউজার</a>` : '';
      body = `<div class="page-head" style="justify-content:space-between"><div>${hello}</div>${actions}</div>${warn}${missedWarn}
<div class="grid stats">${stat('headset', bn(agents), 'চালু এজেন্ট')}${stat('team', bn(teams), 'টিম', 'blue')}${stat('users', bn(leaders), 'টিম লিডার', 'green')}${stat('shield', bn(staff), 'মাদার প্যানেলের ইউজার', 'violet')}${stat('check', bn(loggedToday), 'আজ লগইন করেছেন', 'amber')}</div>
${recent}<h2 style="margin-top:8px">${icon('clock')}পরের ধাপে যা আসছে</h2><div class="cols">${roadmap}</div>`;
    }
    render(req, res, 'ড্যাশবোর্ড', body, { active: 'dash' });
  });

  // ---------- প্রোফাইল ----------
  app.get('/profile', async (req, res) => {
    const u = req.user;
    const perms = PERMISSIONS.filter((p) => auth.can(u, p.key));
    const list = perms.length ? `<ul style="margin:0;padding-left:20px">${perms.map((p) => `<li>${esc(p.label)}</li>`).join('')}</ul>` : '<p class="muted">কোনো বিশেষ অনুমতি নেই</p>';
    const body = `${pageHead('আমার প্রোফাইল')}<div class="cols"><div class="card"><div class="row" style="gap:14px;margin-bottom:16px"><div class="avatar">${initials(u.name)}</div><div><h2 style="margin:0">${esc(u.name)}</h2><div class="title-pills">${rolePill(u.role, u.roleLabel)}</div></div></div>
<table><tr><th>ইউজারনেম</th><td>${esc(u.username)}</td></tr><tr><th>টিম</th><td>${esc(teamName(u.team_id)) || '—'}</td></tr><tr><th>ফোন</th><td>${esc(u.phone) || '—'}</td></tr><tr><th>SIP নাম্বার</th><td>${esc(u.sip_extension) || '—'}</td></tr></table></div>
${passwordForm(false)}</div><div class="card"><h2>${icon('shield')}আমি যা যা করতে পারি</h2>${list}</div>`;
    render(req, res, 'প্রোফাইল', body);
  });

  // ---------- আমার টিম (টিম লিডার) ----------
  app.get('/team', need('team.view'), async (req, res) => {
    if (!req.user.team_id) return res.redirect('/');
    const members = await teamMembers(req.user.team_id);
    render(req, res, 'আমার টিম', `${pageHead(`আমার টিম: ${teamName(req.user.team_id)}`, `${bn(members.length)} জন সদস্য`)}<div class="card flush">${userTable(members, req, { showTeam: false })}</div>`, { active: 'team' });
  });

  // ---------- ইউজার ও এজেন্ট ----------
  app.get('/users', need('users.view'), async (req, res) => {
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
      where.push('(name ILIKE ? OR username ILIKE ? OR phone ILIKE ? OR sip_extension ILIKE ?)');
      const like = `%${String(q).trim()}%`;
      params.push(like, like, like, like);
    }
    const sql = `SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY active DESC, CASE role ${ROLES.map((r, i) => `WHEN '${r.key}' THEN ${i}`).join(' ')} END, name`;
    const rows = (await db.all(sql, ...params));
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
${field('SIP নাম্বার / ইউজারনেম', `<input type="text" name="sip_extension" value="${esc(u ? u.sip_extension : '')}" maxlength="40" autocomplete="off">`, 'এজেন্টের নিজের SIP নাম্বার — এটা দিয়েই প্যানেলের ফোন থেকে কল যাবে')}
${field('SIP পাসওয়ার্ড', `<input type="password" name="sip_password" autocomplete="new-password" placeholder="${u && u.sip_password_enc ? '•••••••• (রাখা আছে — বদলাতে নতুনটা লিখুন)' : 'দেওয়া নেই'}">`, 'এনক্রিপ্ট করে রাখা হয়, কেউ দেখতে পাবে না')}
${field('SIP Auth ID (ঐচ্ছিক)', `<input type="text" name="sip_auth_id" value="${esc(u ? u.sip_auth_id : '')}" maxlength="60" autocomplete="off">`, 'SIP কোম্পানি আলাদা Auth ID দিলে, না হলে খালি রাখুন')}
${u && u.sip_password_enc ? `<label class="f toggle-field"><span class="switch"><input type="checkbox" name="sip_clear" value="1"> SIP পাসওয়ার্ড মুছে ফেলুন</span></label>` : ''}
${isNew ? field('পাসওয়ার্ড', '<input type="text" name="password" autocomplete="off" placeholder="খালি রাখলে নিজে থেকে তৈরি হবে">', 'প্রথম লগইনে ইউজারকে নিজের পাসওয়ার্ড বদলাতে হবে') : ''}
</div>`;
  }

  // ফর্ম থেকে আসা তথ্য যাচাই; ভুল থাকলে লেখা ফেরত দেয়
  async function readUserForm(req, target) {
    const name = String(req.body.name || '').trim().slice(0, 80);
    const role = String(req.body.role || '');
    const phone = String(req.body.phone || '').trim().slice(0, 20);
    const ext = String(req.body.sip_extension || '').trim().slice(0, 40);
    const authId = String(req.body.sip_auth_id || '').trim().slice(0, 60);
    const sipPassword = String(req.body.sip_password || '');
    const sipClear = req.body.sip_clear === '1';
    let teamId = req.body.team_id ? Number(req.body.team_id) : null;
    if (!name) return { error: 'নাম দিতে হবে' };
    if (!ROLE[role]) return { error: 'রোল বেছে নিন' };
    const self = target && target.id === req.user.id;
    if (self && role !== target.role) return { error: 'নিজের রোল নিজে বদলানো যায় না' };
    if (!self && !auth.assignableRoles(req.user).includes(role)) return { error: 'এই রোল দেওয়ার অনুমতি আপনার নেই' };
    if (!AGENT_ROLES.includes(role)) teamId = null;
    if (teamId && !(await db.one('SELECT 1 FROM teams WHERE id = ?', teamId))) return { error: 'টিম পাওয়া যায়নি' };
    if (ext) {
      const clash = (await db.one('SELECT name FROM users WHERE sip_extension = ? AND id != ?', ext, target ? target.id : 0));
      if (clash) return { error: `এই SIP নাম্বার আগে থেকেই ${clash.name} এর` };
    }
    if (sipPassword && !secret.available()) return { error: 'SIP পাসওয়ার্ড রাখা যায়নি — সার্ভারের data ফোল্ডারে লেখার অনুমতি দেখুন' };
    if (sipPassword.length > 200) return { error: 'SIP পাসওয়ার্ড খুব লম্বা' };
    return { name, role, phone, ext, teamId, authId, sipPassword, sipClear };
  }

  app.get('/users/new', async (req, res) => {
    if (!auth.assignableRoles(req.user).length) return forbidden(req, res);
    render(req, res, 'নতুন ইউজার', `<a href="/users" class="crumb">${icon('back')}ইউজার ও এজেন্ট</a>${pageHead('নতুন ইউজার')}
<form method="post" action="/users" class="card">${userForm(req, null, true)}<button class="btn">${icon('userPlus')}ইউজার তৈরি করুন</button></form>`, { active: 'users' });
  });

  app.post('/users', async (req, res) => {
    if (!auth.assignableRoles(req.user).length) return forbidden(req, res);
    const f = await readUserForm(req, null);
    const username = String(req.body.username || '').trim();
    if (!f.error && !USERNAME_RE.test(username)) f.error = 'ইউজারনেম ঠিক নেই (ইংরেজি অক্ষর, সংখ্যা, . _ -, ৩ থেকে ৪০ অক্ষর)';
    if (!f.error && (await db.one('SELECT 1 FROM users WHERE lower(username) = lower(?)', username))) f.error = 'এই ইউজারনেম আগে থেকেই আছে';
    let password = String(req.body.password || '');
    const generated = !password;
    if (generated) password = randomPassword();
    if (!f.error) f.error = auth.passwordProblem(password);
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect('/users/new');
    }
    const newId = (await db.insert(`INSERT INTO users (username, name, password_hash, role, team_id, phone, sip_extension, sip_auth_id, sip_password_enc, must_change_password, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`, username, f.name, auth.hashPassword(password), f.role, f.teamId, f.phone, f.ext, f.authId, f.sipPassword ? secret.encrypt(f.sipPassword) : '', req.user.id, time.now()));
    await audit(req, 'ইউজার তৈরি', `${f.name} (${username}) — ${roleLabel(f.role)}`);
    flash(req, 'ok', `${f.name} এর অ্যাকাউন্ট তৈরি হয়েছে। ইউজারনেম: ${username}${generated ? `, অস্থায়ী পাসওয়ার্ড: ${password} (এখনই লিখে রাখুন, আর দেখা যাবে না)` : ''}`);
    res.redirect(`/users/${newId}`);
  });

  async function loadTarget(req, res, next) {
    const t = await getUser(req.params.id);
    if (!t) return res.redirect('/users');
    req.target = t;
    next();
  }
  const manageTarget = (req, res, next) => (auth.canManageUser(req.user, req.target) ? next() : forbidden(req, res));

  app.get('/users/:id', loadTarget, async (req, res) => {
    const t = req.target;
    const actor = req.user;
    const sameTeam = actor.team_id && t.team_id === actor.team_id && can(req, 'team.view');
    if (t.id === actor.id) return res.redirect('/profile');
    if (!can(req, 'users.view') && !sameTeam) return forbidden(req, res);
    const manage = auth.canManageUser(actor, t);
    const head = `<a href="/users" class="crumb">${icon('back')}ইউজার ও এজেন্ট</a>
<div class="page-head"><div class="avatar">${initials(t.name)}</div><div><h1>${esc(t.name)}</h1><div class="title-pills">${rolePill(t.role, roleLabel(t.role))}${activePill(t)}${t.team_id ? `<span class="pill gray">${esc(teamName(t.team_id))}</span>` : ''}</div></div></div>`;
    if (!manage) {
      const body = `${head}<div class="card"><table><tr><th>ইউজারনেম</th><td>${esc(t.username)}</td></tr><tr><th>ফোন</th><td>${esc(t.phone) || '—'}</td></tr><tr><th>SIP নাম্বার</th><td>${esc(t.sip_extension) || '—'}</td></tr><tr><th>শেষ লগইন</th><td>${esc(t.last_login_at || 'কখনো না')}</td></tr></table></div>`;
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

  app.post('/users/:id', loadTarget, manageTarget, async (req, res) => {
    const t = req.target;
    const f = await readUserForm(req, t);
    if (!f.error && t.role === 'super_admin' && f.role !== 'super_admin' && t.active && (await auth.activeSuperAdmins()) <= 1) {
      f.error = 'শেষ সুপার অ্যাডমিনের রোল বদলানো যায় না';
    }
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect(`/users/${t.id}`);
    }
    const roleChanged = f.role !== t.role;
    await db.run('UPDATE users SET name = ?, role = ?, team_id = ?, phone = ?, sip_extension = ?, sip_auth_id = ?, session_version = session_version + ? WHERE id = ?', f.name, f.role, f.teamId, f.phone, f.ext, f.authId, roleChanged ? 1 : 0, t.id);
    if (f.sipPassword) (await db.run('UPDATE users SET sip_password_enc = ? WHERE id = ?', secret.encrypt(f.sipPassword), t.id));
    else if (f.sipClear) (await db.run("UPDATE users SET sip_password_enc = '' WHERE id = ?", t.id));
    // টিম লিডার আর টিম লিডার না থাকলে বা অন্য টিমে গেলে, আগের টিমের লিডার পদ খালি
    if (t.role === 'team_leader' && (f.role !== 'team_leader' || f.teamId !== t.team_id)) {
      await db.run('UPDATE teams SET leader_id = NULL WHERE leader_id = ?', t.id);
    }
    const changes = [];
    if (f.name !== t.name) changes.push(`নাম: ${t.name} → ${f.name}`);
    if (roleChanged) changes.push(`রোল: ${roleLabel(t.role)} → ${roleLabel(f.role)}`);
    if ((f.teamId || null) !== (t.team_id || null)) changes.push(`টিম: ${teamName(t.team_id) || 'নেই'} → ${teamName(f.teamId) || 'নেই'}`);
    if (f.phone !== t.phone) changes.push('ফোন বদল');
    if (f.ext !== t.sip_extension) changes.push(`SIP নাম্বার: ${f.ext || 'নেই'}`);
    if (f.sipPassword) changes.push('SIP পাসওয়ার্ড বদল');
    else if (f.sipClear) changes.push('SIP পাসওয়ার্ড মুছে ফেলা');
    if (changes.length) await audit(req, 'ইউজার বদল', `${f.name}: ${changes.join(', ')}`);
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect(`/users/${t.id}`);
  });

  app.post('/users/:id/active', loadTarget, manageTarget, async (req, res) => {
    const t = req.target;
    if (t.id === req.user.id) {
      flash(req, 'err', 'নিজের অ্যাকাউন্ট নিজে বন্ধ করা যায় না');
      return res.redirect(`/users/${t.id}`);
    }
    if (t.active && t.role === 'super_admin' && (await auth.activeSuperAdmins()) <= 1) {
      flash(req, 'err', 'শেষ সুপার অ্যাডমিন বন্ধ করা যায় না');
      return res.redirect(`/users/${t.id}`);
    }
    await db.run('UPDATE users SET active = ?, session_version = session_version + 1 WHERE id = ?', t.active ? 0 : 1, t.id);
    await audit(req, t.active ? 'অ্যাকাউন্ট বন্ধ' : 'অ্যাকাউন্ট চালু', t.name);
    flash(req, 'ok', t.active ? `${t.name} এর অ্যাকাউন্ট বন্ধ করা হয়েছে` : `${t.name} এর অ্যাকাউন্ট চালু করা হয়েছে`);
    res.redirect(`/users/${t.id}`);
  });

  app.post('/users/:id/reset-password', loadTarget, manageTarget, async (req, res) => {
    const t = req.target;
    const pw = randomPassword();
    await db.run('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?', auth.hashPassword(pw), t.id);
    await audit(req, 'পাসওয়ার্ড রিসেট', t.name);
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

  app.post('/users/:id/permissions', loadTarget, manageTarget, async (req, res) => {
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
    await db.run('UPDATE users SET perms_json = ? WHERE id = ?', JSON.stringify(o), t.id);
    if (changed.length) await audit(req, 'অনুমতি বদল', `${t.name}: ${changed.join('; ')}`);
    flash(req, 'ok', changed.length ? 'অনুমতি সেভ হয়েছে' : 'কিছু বদলায়নি');
    res.redirect(`/users/${t.id}`);
  });

  // ---------- টিম ----------
  const teamsView = (req, res, next) => (can(req, 'teams.manage') || (req.user.panel === 'central' && can(req, 'users.view')) ? next() : forbidden(req, res));

  app.get('/teams', teamsView, async (req, res) => {
    const teams = (await db.all(`SELECT t.*, l.name AS leader_name, l.id AS lid,
           (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id AND u.active = 1) AS members
         FROM teams t LEFT JOIN users l ON l.id = t.leader_id ORDER BY t.name`));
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

  app.post('/teams', need('teams.manage'), async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (!name) {
      flash(req, 'err', 'টিমের নাম দিন');
      return res.redirect('/teams');
    }
    if ((await db.one('SELECT 1 FROM teams WHERE lower(name) = lower(?)', name))) {
      flash(req, 'err', 'এই নামে টিম আগে থেকেই আছে');
      return res.redirect('/teams');
    }
    const newId = (await db.insert('INSERT INTO teams (name, created_at) VALUES (?, ?)', name, time.now()));
    await audit(req, 'টিম তৈরি', name);
    flash(req, 'ok', `"${name}" টিম তৈরি হয়েছে। এখন টিম লিডার আর সদস্য যোগ করুন।`);
    res.redirect(`/teams/${newId}`);
  });

  async function loadTeam(req, res, next) {
    const t = (await db.one('SELECT * FROM teams WHERE id = ?', Number(req.params.id)));
    if (!t) return res.redirect('/teams');
    req.team = t;
    next();
  }

  app.get('/teams/:id', teamsView, loadTeam, async (req, res) => {
    const t = req.team;
    const manage = can(req, 'teams.manage');
    const members = await teamMembers(t.id);
    const leaders = (await db.all("SELECT id, name, team_id FROM users WHERE role = 'team_leader' AND active = 1 ORDER BY name"));
    const candidates = (await db.all("SELECT id, name, role, team_id FROM users WHERE role IN ('agent','team_leader') AND active = 1 AND (team_id IS NULL OR team_id != ?) ORDER BY team_id IS NOT NULL, name", t.id));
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
    const leader = t.leader_id ? await getUser(t.leader_id) : null;
    render(req, res, t.name, `<a href="/teams" class="crumb">${icon('back')}সব টিম</a>${pageHead(t.name, `টিম লিডার: ${leader ? leader.name : 'ঠিক করা নেই'} · ${bn(members.length)} জন সদস্য`)}
${manageCards}<div class="card flush"><div class="card-head"><h2>${icon('team')}সদস্য</h2></div>${memberRows}</div>${danger}`, { active: 'teams' });
  });

  app.post('/teams/:id', need('teams.manage'), loadTeam, async (req, res) => {
    const t = req.team;
    const name = String(req.body.name || '').trim().slice(0, 60);
    const leaderId = req.body.leader_id ? Number(req.body.leader_id) : null;
    if (!name) {
      flash(req, 'err', 'টিমের নাম দিন');
      return res.redirect(`/teams/${t.id}`);
    }
    if ((await db.one('SELECT 1 FROM teams WHERE lower(name) = lower(?) AND id != ?', name, t.id))) {
      flash(req, 'err', 'এই নামে আরেকটা টিম আছে');
      return res.redirect(`/teams/${t.id}`);
    }
    let leader = null;
    if (leaderId) {
      leader = (await db.one("SELECT * FROM users WHERE id = ? AND role = 'team_leader' AND active = 1", leaderId));
      if (!leader) {
        flash(req, 'err', 'টিম লিডার পাওয়া যায়নি (রোল "টিম লিডার" আর চালু থাকতে হবে)');
        return res.redirect(`/teams/${t.id}`);
      }
    }
    await db.tx(async (db) => {
      await db.run('UPDATE teams SET name = ? WHERE id = ?', name, t.id);
      if (leader) {
        await db.run('UPDATE teams SET leader_id = NULL WHERE leader_id = ? AND id != ?', leader.id, t.id);
        await db.run('UPDATE users SET team_id = ? WHERE id = ?', t.id, leader.id);
      }
      await db.run('UPDATE teams SET leader_id = ? WHERE id = ?', leader ? leader.id : null, t.id);
    });
    await audit(req, 'টিম বদল', `${name}: লিডার ${leader ? leader.name : 'নেই'}`);
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/add', need('teams.manage'), loadTeam, async (req, res) => {
    const t = req.team;
    const ids = [].concat(req.body.user_ids || []).map(Number).filter(Boolean);
    const names = [];
    await db.tx(async (db) => {
      for (const id of ids) {
        const u = (await db.one("SELECT * FROM users WHERE id = ? AND role IN ('agent','team_leader')", id));
        if (!u || u.team_id === t.id) continue;
        if (u.role === 'team_leader') (await db.run('UPDATE teams SET leader_id = NULL WHERE leader_id = ?', u.id));
        await db.run('UPDATE users SET team_id = ? WHERE id = ?', t.id, u.id);
        names.push(u.name);
      }
    });
    if (names.length) await audit(req, 'টিমে সদস্য যোগ', `${t.name}: ${names.join(', ')}`);
    flash(req, names.length ? 'ok' : 'err', names.length ? `${bn(names.length)} জন যোগ হয়েছে` : 'কাউকে বাছা হয়নি');
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/remove', need('teams.manage'), loadTeam, async (req, res) => {
    const t = req.team;
    const u = await getUser(req.body.user_id);
    if (u && u.team_id === t.id) {
      await db.run('UPDATE users SET team_id = NULL WHERE id = ?', u.id);
      if (t.leader_id === u.id) (await db.run('UPDATE teams SET leader_id = NULL WHERE id = ?', t.id));
      await audit(req, 'টিম থেকে বাদ', `${t.name}: ${u.name}`);
      flash(req, 'ok', `${u.name} কে টিম থেকে বাদ দেওয়া হয়েছে`);
    }
    res.redirect(`/teams/${t.id}`);
  });

  app.post('/teams/:id/delete', need('teams.manage'), loadTeam, async (req, res) => {
    const t = req.team;
    await db.tx(async (db) => {
      await db.run('UPDATE users SET team_id = NULL WHERE team_id = ?', t.id);
      await db.run('DELETE FROM teams WHERE id = ?', t.id);
    });
    await audit(req, 'টিম মুছে ফেলা', t.name);
    flash(req, 'ok', `"${t.name}" টিম মুছে ফেলা হয়েছে`);
    res.redirect('/teams');
  });

  // ---------- রোল ও অনুমতি (শুধু সুপার অ্যাডমিন) ----------
  const EDIT_ROLES = ROLES.filter((r) => r.key !== 'super_admin');
  app.get('/roles', superOnly, async (req, res) => {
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

  app.post('/roles', superOnly, async (req, res) => {
    const changed = [];
    await db.tx(async (db) => {
      for (const r of EDIT_ROLES) {
        for (const p of PERMISSIONS) {
          const v = req.body[`${r.key}__${p.key}`] === '1' ? 1 : 0;
          if (!!v !== auth.roleDefault(r.key, p.key)) changed.push(`${r.label} — ${p.label}: ${v ? 'চালু' : 'বন্ধ'}`);
          await db.run('INSERT INTO role_permissions (role, perm, allowed) VALUES (?, ?, ?) ON CONFLICT (role, perm) DO UPDATE SET allowed = excluded.allowed', r.key, p.key, v);
        }
      }
    });
    await dbm.refreshCache();
    if (changed.length) await audit(req, 'রোলের অনুমতি বদল', changed.join('; '));
    flash(req, 'ok', changed.length ? `${bn(changed.length)}টি অনুমতি বদলানো হয়েছে` : 'কিছু বদলায়নি');
    res.redirect('/roles');
  });

  app.post('/roles/reset', superOnly, async (req, res) => {
    await db.run('DELETE FROM role_permissions');
    await dbm.refreshCache();
    await audit(req, 'রোলের অনুমতি শুরুর মানে ফেরত');
    flash(req, 'ok', 'সব রোলের অনুমতি শুরুর মানে ফিরিয়ে নেওয়া হয়েছে');
    res.redirect('/roles');
  });

  // ---------- সেটিংস: SIP সার্ভার (শুধু সুপার অ্যাডমিন) ----------
  const SIP_SETTINGS = [
    { key: 'sip_wss_url', label: 'WebSocket (WSS) ঠিকানা', help: 'যেমন wss://sip.example.com:8089/ws — SIP কোম্পানি দিলে সেটা, না হলে আমাদের সার্ভারের ব্রিজের ঠিকানা', ph: 'wss://' },
    { key: 'sip_domain', label: 'SIP ডোমেইন / সার্ভার', help: 'যেমন sip.example.com বা সার্ভারের IP', ph: 'sip.example.com' },
    { key: 'sip_dial_prefix', label: 'বাইরে কল দিতে আগে যা লাগবে (ঐচ্ছিক)', help: 'যেমন 9 বা 88 — না লাগলে খালি রাখুন', ph: '' },
    { key: 'sip_stun', label: 'STUN সার্ভার (ঐচ্ছিক)', help: 'কমা দিয়ে একাধিক। যেমন stun:stun.l.google.com:19302', ph: 'stun:' },
    { key: 'sip_turn_url', label: 'TURN সার্ভার (ঐচ্ছিক)', help: 'অফিসের নেটওয়ার্কে কথা এক দিকে শোনা গেলে লাগে', ph: 'turn:' },
    { key: 'sip_turn_user', label: 'TURN ইউজারনেম', help: '', ph: '' },
  ];
  const wssOk = (v) => !v || /^wss?:\/\/[^\s]+$/i.test(v);

  app.get('/settings', superOnly, async (req, res) => {
    const fields = SIP_SETTINGS.map((f) => field(f.label, `<input type="text" name="${f.key}" value="${esc(dbm.setting(f.key))}" placeholder="${esc(f.ph)}" autocomplete="off">`, f.help)).join('');
    const turnPw = field('TURN পাসওয়ার্ড', `<input type="password" name="sip_turn_password" autocomplete="new-password" placeholder="${dbm.setting('sip_turn_password_enc') ? '•••••••• (রাখা আছে)' : 'দেওয়া নেই'}">`);
    const withSip = (await db.one("SELECT COUNT(*) c FROM users WHERE active = 1 AND sip_extension != '' AND sip_password_enc != ''")).c;
    const agents = (await db.one("SELECT COUNT(*) c FROM users WHERE active = 1 AND role IN ('agent','team_leader')")).c;
    const warn = secret.available() ? '' : '<div class="warn">গোপন চাবির ফাইল (data/secret.key) তৈরি করা যায়নি — data ফোল্ডারে লেখার অনুমতি দেখুন।</div>';
    const mother = `<div class="form-grid">
${field('মাদার SIP নাম্বার / ইউজারনেম', `<input type="text" name="mother_sip_user" value="${esc(dbm.setting('mother_sip_user'))}" autocomplete="off">`, 'মাদার প্যানেলের নিজস্ব নাম্বার — গণহারে কল/ব্রডকাস্ট এখান থেকে যাবে')}
${field('মাদার SIP পাসওয়ার্ড', `<input type="password" name="mother_sip_password" autocomplete="new-password" placeholder="${dbm.setting('mother_sip_password_enc') ? '•••••••• (রাখা আছে — বদলাতে নতুনটা লিখুন)' : 'দেওয়া নেই'}">`, 'এনক্রিপ্ট করে রাখা হয়')}
${field('মাদার SIP Auth ID (ঐচ্ছিক)', `<input type="text" name="mother_sip_auth_id" value="${esc(dbm.setting('mother_sip_auth_id'))}" autocomplete="off">`)}
</div>`;
    const body = `${pageHead('সেটিংস', 'প্যানেলের ফোনের SIP সার্ভার আর হটলাইনের mConnex সংযোগ')}${warn}
<form method="post" action="/settings" class="card setting-card"><h2><span class="ic-box">${icon('phone')}</span>SIP সার্ভার</h2>
<p class="help">সব এজেন্টের জন্য একই। প্রত্যেক এজেন্টের নিজের SIP নাম্বার আর পাসওয়ার্ড তার প্রোফাইলে (ইউজার ও এজেন্ট → এজেন্টের নাম) দিন।</p>
<div class="form-grid">${fields}${turnPw}</div>
<h2 style="margin-top:10px"><span class="ic-box">${icon('building')}</span>মাদার নাম্বার</h2>
<p class="help">মাদার প্যানেলের কারো নিজের SIP না থাকলে তাঁর প্যানেলের ফোন এই নাম্বার দিয়ে চলবে। পরের ধাপে কল ব্রডকাস্টও এখান থেকে যাবে।</p>
${mother}<button class="btn">${icon('check')}সেভ করুন</button></form>
<div class="status-line">${icon('users')}<div>SIP নাম্বার আর পাসওয়ার্ড দেওয়া আছে: <b>${bn(withSip)}</b> জন (চালু এজেন্ট ও টিম লিডার ${bn(agents)} জন)</div></div>${hotline.settingsCard()}`;
    render(req, res, 'সেটিংস', body, { active: 'settings' });
  });

  app.post('/settings', superOnly, async (req, res) => {
    const vals = Object.fromEntries(SIP_SETTINGS.map((f) => [f.key, String(req.body[f.key] || '').trim().slice(0, 300)]));
    if (!wssOk(vals.sip_wss_url)) {
      flash(req, 'err', 'WebSocket ঠিকানা wss:// দিয়ে শুরু হতে হবে');
      return res.redirect('/settings');
    }
    vals.sip_domain = vals.sip_domain.replace(/^sips?:/i, '').replace(/\/.*$/, '');
    for (const [k, v] of Object.entries(vals)) await dbm.setSetting(k, v);
    for (const k of ['mother_sip_user', 'mother_sip_auth_id']) await dbm.setSetting(k, String(req.body[k] || '').trim().slice(0, 60));
    for (const [field, keyName] of [['sip_turn_password', 'sip_turn_password_enc'], ['mother_sip_password', 'mother_sip_password_enc']]) {
      const v = String(req.body[field] || '');
      if (!v) continue;
      if (!secret.available()) {
        flash(req, 'err', 'পাসওয়ার্ড রাখা যায়নি — data ফোল্ডারে লেখার অনুমতি দেখুন');
        return res.redirect('/settings');
      }
      await dbm.setSetting(keyName, secret.encrypt(v.slice(0, 200)));
    }
    await audit(req, 'SIP সেটিংস বদল', `সার্ভার: ${vals.sip_domain || 'নেই'}`);
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect('/settings');
  });

  // ---------- ফোনের API ----------
  const apiNeed = (perm) => (req, res, next) => (can(req, perm) ? next() : res.status(403).json({ error: 'forbidden' }));

  app.get('/api/softphone/config', apiNeed('calls.make'), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const u = req.user;
    const wss = dbm.setting('sip_wss_url');
    const domain = dbm.setting('sip_domain');
    let sipUser = u.sip_extension;
    let authId = u.sip_auth_id || '';
    let password = secret.decrypt(u.sip_password_enc);
    let line = 'own';
    // মাদার প্যানেলের কারো নিজের SIP না থাকলে মাদার নাম্বার
    if ((!sipUser || !password) && u.panel === 'central' && dbm.setting('mother_sip_user')) {
      sipUser = dbm.setting('mother_sip_user');
      authId = dbm.setting('mother_sip_auth_id');
      password = secret.decrypt(dbm.setting('mother_sip_password_enc'));
      line = 'mother';
    }
    let reason = '';
    if (!wss || !domain) reason = 'SIP সার্ভারের সেটিংস এখনো দেওয়া হয়নি (সুপার অ্যাডমিন → সেটিংস)।';
    else if (!sipUser || !password) reason = 'আপনার SIP নাম্বার বা পাসওয়ার্ড এখনো সেট করা হয়নি। অ্যাডমিনকে বলুন।';
    const stun = dbm.setting('sip_stun').split(',').map((x) => x.trim()).filter(Boolean);
    const turnUrl = dbm.setting('sip_turn_url');
    const turn = turnUrl ? { urls: turnUrl, username: dbm.setting('sip_turn_user'), credential: secret.decrypt(dbm.setting('sip_turn_password_enc')) } : null;
    if (reason) return res.json({ ready: false, reason });
    res.json({ ready: true, line, wss, domain, user: sipUser, authId, password, displayName: line === 'mother' ? 'মাদার নাম্বার' : u.name, prefix: dbm.setting('sip_dial_prefix'), stun, turn });
  });

  const CALL_STATUSES = ['answered', 'missed', 'no_answer', 'busy', 'cancelled', 'rejected', 'failed'];
  const cleanNumber = (n) => String(n || '').replace(/[^\d*#+]/g, '').slice(0, 30);

  app.post('/api/calls', apiNeed('calls.make'), async (req, res) => {
    const direction = req.body && req.body.direction === 'in' ? 'in' : 'out';
    const number = cleanNumber(req.body && req.body.number);
    if (!number) return res.status(400).json({ error: 'number' });
    const newId = await db.insert('INSERT INTO call_log (user_id, direction, number, started_at, lead_id) VALUES (?, ?, ?, ?, ?)', req.user.id, direction, number, time.now(), await leads.leadIdForNumber(number));
    res.json({ id: newId });
  });

  app.patch('/api/calls/:id', apiNeed('calls.make'), async (req, res) => {
    const c = (await db.one('SELECT * FROM call_log WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id));
    if (!c) return res.status(404).json({ error: 'not found' });
    const ev = req.body && req.body.event;
    if (ev === 'answered' && !c.answered_at && !c.ended_at) {
      await db.run("UPDATE call_log SET answered_at = ?, status = 'talking' WHERE id = ?", time.now(), c.id);
    } else if (ev === 'ended' && !c.ended_at) {
      const now = time.now();
      let st = CALL_STATUSES.includes(req.body.status) ? req.body.status : 'failed';
      if (c.answered_at) st = 'answered';
      const dur = c.answered_at ? Math.max(0, Math.round((time.parse(now) - time.parse(c.answered_at)) / 1000)) : 0;
      await db.run('UPDATE call_log SET ended_at = ?, status = ?, cause = ?, duration = ? WHERE id = ?', now, st, String(req.body.cause || '').slice(0, 80) || null, dur, c.id);
      // কথা হয়ে থাকলে লিডের "শেষ যোগাযোগ" আপডেট
      if (c.lead_id && st === 'answered') await db.run('UPDATE leads SET last_contact_at = ? WHERE id = ?', now, c.lead_id);
      if (st === 'answered' && c.direction === 'out') await hotline.markReached(c.number, req.user);
    }
    res.json({ ok: true });
  });

  app.get('/api/calls/recent', apiNeed('calls.make'), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const calls = (await db.all('SELECT id, direction, number, status, started_at, duration FROM call_log WHERE user_id = ? ORDER BY id DESC LIMIT 8', req.user.id));
    res.json({ calls });
  });

  // ---------- কলের তালিকা ----------
  const CALL_LABEL = { answered: ['কথা হয়েছে', 'green'], talking: ['কথা চলছে', 'blue'], calling: ['চলছে', 'blue'], missed: ['মিসড', 'red'], no_answer: ['ধরেনি', 'amber'], busy: ['ব্যস্ত', 'amber'], cancelled: ['বাতিল', 'gray'], rejected: ['কেটে দিয়েছে', 'red'], failed: ['হয়নি', 'red'] };
  const fmtDur = (s) => (s ? `${bn(Math.floor(s / 60))}:${bn(String(s % 60).padStart(2, '0'))}` : '—');

  app.get('/calls', async (req, res) => {
    const u = req.user;
    let scope = 'own';
    if (can(req, 'calls.view_all')) scope = 'all';
    else if (can(req, 'calls.view_team') && u.team_id) scope = 'team';
    if (scope === 'own' && !can(req, 'calls.make')) return forbidden(req, res);
    const where = [];
    const params = [];
    if (scope === 'own') {
      where.push('c.user_id = ?');
      params.push(u.id);
    } else if (scope === 'team') {
      where.push('x.team_id = ?');
      params.push(u.team_id);
    }
    const { who = '', dir = '', st = '', q = '', day = '' } = req.query;
    if (who && scope !== 'own') {
      where.push('c.user_id = ?');
      params.push(Number(who));
    }
    if (dir === 'in' || dir === 'out') {
      where.push('c.direction = ?');
      params.push(dir);
    }
    if (st && CALL_LABEL[st]) {
      where.push('c.status = ?');
      params.push(st);
    }
    if (String(q).trim()) {
      where.push('c.number ILIKE ?');
      params.push(`%${cleanNumber(q)}%`);
    }
    const today = time.now().slice(0, 10);
    if (day === 'today' || !day) {
      where.push('c.started_at >= ?');
      params.push(`${today} 00:00:00`);
    } else if (day === '7') {
      where.push('c.started_at >= ?');
      params.push(time.daysAgo(7));
    }
    const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = (await db.all(`SELECT c.*, x.name AS agent FROM call_log c JOIN users x ON x.id = c.user_id ${sqlWhere} ORDER BY c.id DESC LIMIT 300`, ...params));
    const sum = (await db.one(`SELECT COUNT(*) total, COUNT(*) FILTER (WHERE c.status = 'answered') answered, COUNT(*) FILTER (WHERE c.direction = 'out') outgoing, COUNT(*) FILTER (WHERE c.direction = 'in') incoming, COALESCE(SUM(c.duration), 0) talk FROM call_log c JOIN users x ON x.id = c.user_id ${sqlWhere}`, ...params));
    const people = scope === 'own' ? [] : (await db.all(`SELECT id, name FROM users WHERE role IN ('agent','team_leader') ${scope === 'team' ? 'AND team_id = ?' : ''} ORDER BY name`, ...(scope === 'team' ? [u.team_id] : [])));
    const filters = `<form class="filters" method="get" action="/calls">
<label><span>নাম্বার</span><input type="search" name="q" value="${esc(q)}" placeholder="নাম্বার খুঁজুন"></label>
${people.length ? `<label><span>এজেন্ট</span><select name="who">${options([['', 'সবাই'], ...people.map((p) => [p.id, p.name])], who)}</select></label>` : ''}
<label><span>দিক</span><select name="dir">${options([['', 'সব কল'], ['out', 'যাওয়া কল'], ['in', 'আসা কল']], dir)}</select></label>
<label><span>ফলাফল</span><select name="st">${options([['', 'সব'], ...Object.entries(CALL_LABEL).filter(([k]) => !['talking', 'calling'].includes(k)).map(([k, [l]]) => [k, l])], st)}</select></label>
<label><span>সময়</span><select name="day">${options([['today', 'আজ'], ['7', 'গত ৭ দিন'], ['all', 'সব সময়']], day || 'today')}</select></label>
<button class="btn ghost">${icon('search')}দেখান</button></form>`;
    const table = rows.length
      ? `<div class="scroll"><table><tr><th>সময়</th>${scope === 'own' ? '' : '<th>এজেন্ট</th>'}<th>নাম্বার</th><th>দিক</th><th>ফলাফল</th><th>কথা</th><th></th></tr>${rows
          .map((c) => {
            const [l, tone] = CALL_LABEL[c.status] || [c.status, 'gray'];
            return `<tr><td class="nowrap muted">${esc(c.started_at.slice(5, 16))}</td>${scope === 'own' ? '' : `<td>${esc(c.agent)}</td>`}<td class="mono"><b>${esc(c.number)}</b></td>
<td>${c.direction === 'in' ? '<span class="pill green">আসা</span>' : '<span class="pill blue">যাওয়া</span>'}</td><td><span class="pill ${tone}">${l}</span></td><td class="mono">${fmtDur(c.duration)}</td>
<td style="text-align:right">${can(req, 'calls.make') ? callButton(c.number, 'আবার কল') : ''}</td></tr>`;
          })
          .join('')}</table></div>`
      : '<div class="empty">এই সময়ে কোনো কল নেই</div>';
    const title = scope === 'own' ? 'আমার কল' : scope === 'team' ? 'টিমের কল' : 'সব কল';
    const stats = `<div class="grid stats">${stat('phone', bn(sum.total || 0), 'মোট কল')}${stat('arrow', bn(sum.outgoing || 0), 'যাওয়া কল', 'blue')}${stat('back', bn(sum.incoming || 0), 'আসা কল', 'violet')}${stat('check', bn(sum.answered || 0), 'কথা হয়েছে', 'green')}${stat('clock', fmtDur(sum.talk || 0), 'মোট কথার সময়', 'amber')}</div>`;
    render(req, res, title, `${pageHead(title, 'প্যানেলের ফোন থেকে হওয়া কল। mConnex এর হটলাইনের কল ধাপ ২ এ যোগ হবে।')}${stats}${filters}<div class="card flush">${table}</div>`, { active: 'calls' });
  });

  // ---------- অডিট লগ ----------
  function auditTable(rows) {
    if (!rows.length) return '<div class="empty">এখনো কিছু নেই</div>';
    return `<div class="scroll"><table><tr><th>সময়</th><th>কে</th><th>কী করলেন</th><th>বিস্তারিত</th></tr>${rows
      .map((r) => `<tr><td class="nowrap muted">${esc(r.created_at.slice(0, 16))}</td><td class="nowrap">${esc(r.user_name || 'সিস্টেম')}</td><td class="nowrap"><b>${esc(r.action)}</b></td><td class="msg">${esc(r.details || '')}</td></tr>`)
      .join('')}</table></div>`;
  }

  app.get('/audit', need('audit.view'), async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const per = 100;
    const q = String(req.query.q || '').trim();
    const where = q ? 'WHERE user_name ILIKE ? OR action ILIKE ? OR details ILIKE ?' : '';
    const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const total = (await db.one(`SELECT COUNT(*) c FROM audit_log ${where}`, ...params)).c;
    const rows = (await db.all(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, per, (page - 1) * per));
    const pages = Math.max(1, Math.ceil(total / per));
    const qs = (p) => `/audit?page=${p}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
    const nav = `<div class="card-foot"><span class="muted">পেজ ${bn(page)} / ${bn(pages)} · মোট ${bn(total)}</span><div class="row">${page > 1 ? `<a class="btn ghost small" href="${qs(page - 1)}">আগের</a>` : ''}${page < pages ? `<a class="btn ghost small" href="${qs(page + 1)}">পরের</a>` : ''}</div></div>`;
    const filter = `<form class="filters" method="get" action="/audit"><label><span>খুঁজুন</span><input type="search" name="q" value="${esc(q)}" placeholder="নাম বা কাজ"></label><button class="btn ghost">${icon('search')}খুঁজুন</button></form>`;
    render(req, res, 'অডিট লগ', `${pageHead('অডিট লগ', 'কে কখন কী করলেন')}${filter}<div class="card flush">${auditTable(rows)}${nav}</div>`, { active: 'audit' });
  });

  leads.mount(app, { can, need, render, forbidden, flash, audit, teamName, CALL_LABEL, fmtDur });
  hotline.mount(app, { can, need, render, forbidden, flash, audit, superOnly });

  app.use((req, res) => render(req, res, 'পাওয়া যায়নি', `<div class="card"><h2>পেজটা পাওয়া যায়নি</h2><a class="btn ghost" href="/">${icon('back')}ড্যাশবোর্ডে ফিরুন</a></div>`, { status: 404 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).send('কিছু একটা ভুল হয়েছে। আবার চেষ্টা করুন।');
  });

  return app;
}

if (require.main === module) {
  (async () => {
    await dbm.init();
    const created = await auth.bootstrap();
    if (created) console.log('প্রথম সুপার অ্যাডমিন তৈরি হয়েছে — প্রথম লগইনে পাসওয়ার্ড বদলাতে হবে');
    const port = Number(process.env.PORT) || 3200;
    createApp().listen(port, process.env.HOST || '127.0.0.1', () => console.log(`কল সেন্টার CRM চলছে: http://127.0.0.1:${port}`));
    hotline.startScheduler();
  })().catch((e) => {
    console.error('প্যানেল চালু হয়নি:', e.message);
    process.exit(1);
  });
}

module.exports = { createApp, DEFAULTS };
