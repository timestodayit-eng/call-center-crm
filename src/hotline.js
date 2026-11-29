// হটলাইন (mConnex) এর কল: নিজে থেকে এনে ডেটাবেসে জমা রাখা, মিসড কল এজেন্টদের দেওয়া, আর তার পেজগুলো।
// mconnex_calls টেবিলে mConnex এর কাঁচা ডাটা যেমন আসে তেমনই থাকে — প্যানেলের কোনো জায়গা থেকে বদলানো বা মোছা যায় না।
const time = require('./time');
const dbm = require('./db');
const secret = require('./secret');
const mconnex = require('./mconnex');
const { normPhone, maskPhone } = require('./leads');
const { esc, bn, icon, stat, pageHead, field, options, callButton } = require('./views');

const OUTCOMES = [['talked', 'কথা হয়েছে'], ['no_answer', 'ধরেনি'], ['busy', 'ব্যস্ত / বন্ধ'], ['wrong', 'ভুল নাম্বার'], ['not_interested', 'আগ্রহী না']];
const MISSED_LABEL = { open: ['কাউকে দেওয়া হয়নি', 'amber'], assigned: ['কল করতে হবে', 'blue'], done: ['শেষ', 'green'], answered: ['পরে হটলাইনে কথা হয়েছে', 'green'] };
const PER_PAGE = 100;
const isMissed = (s) => String(s || '').toUpperCase() === 'MISSED CALL';
const isAnswered = (s) => String(s || '').toUpperCase() === 'ANSWERED';
const fmtDur = (s) => (s ? `${bn(Math.floor(s / 60))}:${bn(String(s % 60).padStart(2, '0'))}` : '—');

const enabled = () => dbm.setting('mconnex_enabled') === '1' && !!dbm.setting('mconnex_login') && !!dbm.setting('mconnex_password_enc');
const pollMinutes = () => Math.max(1, Math.min(120, Number(dbm.setting('mconnex_poll_minutes')) || 5));
const lookbackMinutes = () => Math.max(30, Math.min(12 * 60, Number(dbm.setting('mconnex_lookback_minutes')) || 60));

// ---------- mConnex থেকে কল আনা ----------
// একই সময়ে একটাই চেক চলবে (কয়েকটা প্রসেস থাকলেও)। আটকে গেলে ২০ মিনিট পরে তালা নিজে খুলে যায়।
async function takeLock() {
  const db = dbm.get();
  const now = time.now();
  await db.run("INSERT INTO settings (key, value) VALUES ('mconnex_lock', '') ON CONFLICT (key) DO NOTHING");
  const r = await db.run("UPDATE settings SET value = ? WHERE key = 'mconnex_lock' AND value < ?", now, time.minutesAgo(20));
  return r.changes === 1;
}
const releaseLock = () => dbm.get().run("UPDATE settings SET value = '' WHERE key = 'mconnex_lock'");

// কোন সময় থেকে আনবে: সাধারণত শেষ সফল চেকের ১০ মিনিট আগে থেকে (ফাঁক না থাকার জন্য),
// ঘণ্টায় একবার পুরো "পিছনে দেখার সময়" (mConnex এ দেরিতে ওঠা কল ধরার জন্য), কখনোই ১২ ঘণ্টার বেশি পিছনে না।
function pollWindow(endDate) {
  const lastOk = dbm.setting('mconnex_last_ok_end');
  const lastSweep = dbm.setting('mconnex_last_sweep_at');
  const full = time.addMinutes(endDate, -lookbackMinutes());
  const sweep = !lastOk || !lastSweep || lastSweep <= time.addMinutes(endDate, -60);
  let startDate = lastOk ? time.addMinutes(lastOk, -10) : full;
  if (sweep && full < startDate) startDate = full;
  const maxBack = time.addMinutes(endDate, -12 * 60);
  if (startDate < maxBack) startDate = maxBack;
  return { startDate, sweep };
}

// নতুন আসা কলগুলো থেকে মিসড কলের কাজ বানানো / বন্ধ করা
async function applyCalls(t, fresh) {
  const counts = { missed: 0, autoAssigned: 0, closed: 0 };
  const now = time.now();
  for (const c of fresh) {
    if (c.caller.length < 6) continue;
    if (isAnswered(c.status)) {
      // মিসড কলের পরে কাস্টমার নিজেই আবার কল করে কথা বলেছেন — আর কল করার দরকার নেই
      const r = await t.run("UPDATE missed_calls SET status = 'answered', done_at = ?, outcome = 'পরে হটলাইনে কথা হয়েছে' WHERE caller = ? AND status IN ('open','assigned') AND last_missed_at < ?", now, c.caller, c.call_date);
      counts.closed += r.changes;
      continue;
    }
    if (!isMissed(c.status)) continue;
    counts.missed++;
    const open = await t.one("SELECT id, last_missed_at FROM missed_calls WHERE caller = ? AND status IN ('open','assigned')", c.caller);
    if (open) {
      await t.run('UPDATE missed_calls SET missed_count = missed_count + 1, last_missed_at = GREATEST(last_missed_at, ?) WHERE id = ?', c.call_date, open.id);
      continue;
    }
    // পরে হটলাইনে কথা হয়ে গিয়ে থাকলে কাজ বানানোর দরকার নেই
    if (await t.one("SELECT 1 AS x FROM mconnex_calls WHERE caller = ? AND upper(status) = 'ANSWERED' AND call_date > ? LIMIT 1", c.caller, c.call_date)) continue;
    // এই নাম্বারের লিড যার দায়িত্বে, মিসড কলও তাঁর কাছেই যায়
    const lead = await t.one('SELECT l.id, u.id AS uid FROM leads l LEFT JOIN users u ON u.id = l.assigned_to AND u.active = 1 WHERE l.phone = ?', c.caller);
    const uid = lead && lead.uid ? lead.uid : null;
    if (uid) counts.autoAssigned++;
    await t.run(
      'INSERT INTO missed_calls (caller, first_missed_at, last_missed_at, missed_count, status, assigned_to, assigned_at, lead_id, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)',
      c.caller, c.call_date, c.call_date, uid ? 'assigned' : 'open', uid, uid ? now : null, lead ? lead.id : null, now
    );
  }
  return counts;
}

async function pollOnce() {
  if (!(await takeLock())) return { skipped: true };
  const startedAt = time.now();
  try {
    await dbm.refreshCache();
    const endDate = time.now();
    const { startDate, sweep } = pollWindow(endDate);
    const rows = await mconnex.fetchCalls(startDate, endDate);
    const result = await dbm.tx(async (t) => {
      const fresh = [];
      for (const r of rows) {
        if (!r || !r.linkedId || !r.caller) continue;
        const row = { linked_id: String(r.linkedId).slice(0, 80), call_date: String(r.date || '').slice(0, 19), caller: normPhone(r.caller), called: String(r.called || '').slice(0, 30), status: String(r.status || '').slice(0, 40) };
        const ins = await t.one(
          'INSERT INTO mconnex_calls (linked_id, call_date, caller, called, status, answered_duration, total_duration, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (linked_id) DO NOTHING RETURNING id',
          row.linked_id, row.call_date, row.caller, row.called, row.status, Math.round(Number(r.answeredDuration)) || 0, Math.round(Number(r.totalDuration)) || 0, startedAt
        );
        if (ins) fresh.push(row);
      }
      fresh.sort((a, b) => (a.call_date < b.call_date ? -1 : a.call_date > b.call_date ? 1 : 0));
      return { seen: rows.length, added: fresh.length, ...(await applyCalls(t, fresh)) };
    });
    await dbm.setSetting('mconnex_last_ok_end', endDate);
    if (sweep) await dbm.setSetting('mconnex_last_sweep_at', endDate);
    await dbm.setSetting('mconnex_last_status', `ঠিক আছে — ${result.seen}টি কল দেখা, নতুন ${result.added}টি, মিসড ${result.missed}টি`);
    await dbm.setSetting('mconnex_last_ok', '1');
    return result;
  } catch (e) {
    await dbm.setSetting('mconnex_last_status', `সমস্যা — ${String(e.message).slice(0, 300)}`);
    await dbm.setSetting('mconnex_last_ok', '0');
    return { error: e.message };
  } finally {
    await dbm.setSetting('mconnex_last_poll_at', time.now());
    await dbm.setSetting('mconnex_next_poll_at', time.addMinutes(time.now(), pollMinutes()));
    await releaseLock();
  }
}

let timer = null;
function startScheduler() {
  if (timer) return;
  const tick = async () => {
    try {
      await dbm.refreshCache();
      if (!enabled()) return;
      const next = dbm.setting('mconnex_next_poll_at');
      if (next && next > time.now()) return;
      await pollOnce();
    } catch (e) {
      console.error('mConnex চেক:', e.message);
    }
  };
  timer = setInterval(tick, 30 * 1000);
  timer.unref();
  setTimeout(tick, 5000).unref();
}

// প্যানেলের ফোন থেকে কল করে কথা হলে সেই নাম্বারের মিসড কলের কাজ নিজে থেকে শেষ
async function markReached(number, user) {
  const p = normPhone(number);
  if (p.length < 6) return;
  await dbm.get().run("UPDATE missed_calls SET status = 'done', done_at = ?, done_by = ?, outcome = 'প্যানেলের ফোন থেকে কল করে কথা হয়েছে' WHERE caller = ? AND status IN ('open','assigned')", time.now(), user.id, p);
}

const myOpenCount = async (userId) => (await dbm.get().one("SELECT COUNT(*) c FROM missed_calls WHERE assigned_to = ? AND status = 'assigned'", userId)).c;
const unassignedCount = async () => (await dbm.get().one("SELECT COUNT(*) c FROM missed_calls WHERE status = 'open'")).c;

// ---------- সেটিংসের কার্ড ----------
function settingsCard() {
  const s = dbm.setting;
  const state = !s('mconnex_last_poll_at')
    ? 'এখনো একবারও চেক হয়নি'
    : `শেষ চেক ${esc(s('mconnex_last_poll_at').slice(0, 16))} — ${esc(s('mconnex_last_status'))}`;
  return `<form method="post" action="/settings/mconnex" class="card setting-card"><h2><span class="ic-box">${icon('phoneMissed')}</span>mConnex (হটলাইন)</h2>
<p class="help">হটলাইনে আসা কল আর মিসড কল প্যানেল নিজে থেকে mConnex থেকে এনে ডেটাবেসে জমা রাখে। mConnex প্যানেলে যে নাম-পাসওয়ার্ডে ঢোকেন সেটাই দিন।</p>
<label class="row" style="gap:8px;margin-bottom:14px"><input type="checkbox" name="mconnex_enabled" value="1" ${s('mconnex_enabled') === '1' ? 'checked' : ''}> নিজে থেকে কল আনা চালু</label>
<div class="form-grid">
${field('mConnex লগইন নাম', `<input type="text" name="mconnex_login" value="${esc(s('mconnex_login'))}" autocomplete="off">`)}
${field('mConnex পাসওয়ার্ড', `<input type="password" name="mconnex_password" autocomplete="new-password" placeholder="${s('mconnex_password_enc') ? '•••••••• (রাখা আছে — বদলাতে নতুনটা লিখুন)' : 'দেওয়া নেই'}">`, 'এনক্রিপ্ট করে রাখা হয়')}
${field('কত মিনিট পরপর চেক করবে', `<input type="number" name="mconnex_poll_minutes" min="1" max="120" value="${pollMinutes()}">`)}
${field('কত মিনিট পিছন পর্যন্ত দেখবে', `<input type="number" name="mconnex_lookback_minutes" min="30" max="720" value="${lookbackMinutes()}">`, 'mConnex এ দেরিতে ওঠা কল ধরার জন্য')}
${field('mConnex এর ঠিকানা (সাধারণত বদলাতে হয় না)', `<input type="text" name="mconnex_base_url" value="${esc(s('mconnex_base_url'))}" placeholder="${esc(mconnex.DEFAULT_BASE)}" autocomplete="off">`)}
</div><div class="row" style="gap:10px"><button class="btn">${icon('check')}সেভ করুন</button><button class="btn ghost" formaction="/settings/mconnex/test">${icon('refresh')}সেভ করে সংযোগ পরীক্ষা করুন</button></div></form>
<div class="status-line">${icon(s('mconnex_last_ok') === '0' ? 'x' : 'clock')}<div>mConnex: ${state}</div></div>`;
}

function mount(app, ctx) {
  const { can, need, render, forbidden, flash, audit, superOnly } = ctx;
  const db = dbm.get();
  const showPhone = (req, p) => (can(req, 'customers.full_number') ? p : maskPhone(p));
  const phoneCell = (req, p) => `<span class="mono"><b>${esc(showPhone(req, p))}</b></span>${can(req, 'calls.make') && can(req, 'customers.full_number') ? ` ${callButton(p)}` : ''}`;

  async function saveSettings(req) {
    const b = req.body;
    const base = String(b.mconnex_base_url || '').trim().slice(0, 200);
    if (base && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])[^\s]+$/i.test(base)) return 'mConnex এর ঠিকানা https:// দিয়ে শুরু হতে হবে';
    if (b.mconnex_password) {
      if (!secret.available()) return 'পাসওয়ার্ড রাখা যায়নি — data ফোল্ডারে লেখার অনুমতি দেখুন';
      await dbm.setSetting('mconnex_password_enc', secret.encrypt(String(b.mconnex_password).slice(0, 200)));
      await dbm.setSetting('mconnex_token_enc', '');
    }
    const login = String(b.mconnex_login || '').trim().slice(0, 100);
    if (login !== dbm.setting('mconnex_login')) await dbm.setSetting('mconnex_token_enc', '');
    await dbm.setSetting('mconnex_login', login);
    await dbm.setSetting('mconnex_base_url', base);
    await dbm.setSetting('mconnex_enabled', b.mconnex_enabled === '1' ? '1' : '0');
    await dbm.setSetting('mconnex_poll_minutes', Math.max(1, Math.min(120, Number(b.mconnex_poll_minutes) || 5)));
    await dbm.setSetting('mconnex_lookback_minutes', Math.max(30, Math.min(720, Number(b.mconnex_lookback_minutes) || 60)));
    await dbm.setSetting('mconnex_next_poll_at', '');
    await audit(req, 'mConnex সেটিংস বদল', `লগইন: ${login || 'নেই'}, ${b.mconnex_enabled === '1' ? 'চালু' : 'বন্ধ'}`);
    return null;
  }

  app.post('/settings/mconnex', superOnly, async (req, res) => {
    const err = await saveSettings(req);
    flash(req, err ? 'err' : 'ok', err || 'mConnex সেটিংস সেভ হয়েছে');
    res.redirect('/settings');
  });

  app.post('/settings/mconnex/test', superOnly, async (req, res) => {
    const err = await saveSettings(req);
    if (err) flash(req, 'err', err);
    else {
      try {
        const { user } = await mconnex.login();
        flash(req, 'ok', `mConnex এ ঢোকা গেছে${user.companyname || user.hotline ? ` — ${[user.companyname, user.hotline].filter(Boolean).join(' ')}` : ''}`);
      } catch (e) {
        flash(req, 'err', e.message);
      }
    }
    res.redirect('/settings');
  });

  // ---------- হটলাইনের সব কল ----------
  app.get('/hotline', need('calls.view_all'), async (req, res) => {
    const { q = '', st = '', day = 'today' } = req.query;
    const where = [];
    const params = [];
    const digits = normPhone(q);
    if (digits) {
      where.push('c.caller LIKE ?');
      params.push(`%${digits}%`);
    }
    if (st === 'missed') where.push("upper(c.status) = 'MISSED CALL'");
    else if (st === 'answered') where.push("upper(c.status) = 'ANSWERED'");
    const today = time.now().slice(0, 10);
    if (day === 'today') {
      where.push('c.call_date >= ?');
      params.push(`${today} 00:00:00`);
    } else if (day === '7') {
      where.push('c.call_date >= ?');
      params.push(time.daysAgo(7));
    }
    const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
    const w = (extra) => {
      const all = extra ? [...where, extra] : where;
      return all.length ? `WHERE ${all.join(' AND ')}` : '';
    };
    const [rows, sum] = await Promise.all([
      db.all(`SELECT c.*, l.id AS lead_id, l.name AS lead_name FROM mconnex_calls c LEFT JOIN leads l ON l.phone = c.caller ${w('')} ORDER BY c.call_date DESC, c.id DESC LIMIT ? OFFSET ?`, ...params, PER_PAGE + 1, (page - 1) * PER_PAGE),
      db.one(`SELECT COUNT(*) total, COUNT(*) FILTER (WHERE upper(c.status) = 'ANSWERED') answered, COUNT(*) FILTER (WHERE upper(c.status) = 'MISSED CALL') missed, COUNT(DISTINCT c.caller) callers FROM mconnex_calls c ${w('')}`, ...params),
    ]);
    const more = rows.length > PER_PAGE;
    if (more) rows.pop();
    const qs = new URLSearchParams({ q, st, day });
    const table = rows.length
      ? `<div class="scroll"><table><tr><th>সময়</th><th>কলার</th><th>লিড</th><th>ফলাফল</th><th>কথা</th><th>মোট সময়</th></tr>${rows
          .map((c) => `<tr><td class="nowrap muted">${esc(c.call_date.slice(0, 16))}</td><td class="nowrap">${phoneCell(req, c.caller)}</td>
<td>${c.lead_id ? `<a href="/leads/${c.lead_id}">${esc(c.lead_name)}</a>` : can(req, 'leads.own') && can(req, 'customers.full_number') ? `<a class="muted" href="/leads/new?phone=${encodeURIComponent(c.caller)}">লিড বানান</a>` : '<span class="muted">—</span>'}</td>
<td>${isMissed(c.status) ? '<span class="pill red">মিসড</span>' : isAnswered(c.status) ? '<span class="pill green">কথা হয়েছে</span>' : `<span class="pill gray">${esc(c.status)}</span>`}</td>
<td class="mono">${fmtDur(c.answered_duration)}</td><td class="mono">${fmtDur(c.total_duration)}</td></tr>`)
          .join('')}</table></div>`
      : `<div class="empty">${enabled() ? 'এই সময়ে হটলাইনে কোনো কল নেই' : 'mConnex থেকে কল আনা এখনো চালু করা হয়নি — সেটিংস থেকে চালু করুন'}</div>`;
    const nav = more || page > 1 ? `<div class="card-foot"><span class="muted">পেজ ${bn(page)}</span><div class="row">${page > 1 ? `<a class="btn ghost small" href="/hotline?${qs}&page=${page - 1}">আগের</a>` : ''}${more ? `<a class="btn ghost small" href="/hotline?${qs}&page=${page + 1}">পরের</a>` : ''}</div></div>` : '';
    const s = dbm.setting;
    const sync = `<div class="status-line">${icon(s('mconnex_last_ok') === '0' ? 'x' : 'clock')}<div>${s('mconnex_last_poll_at') ? `শেষ চেক ${esc(s('mconnex_last_poll_at').slice(0, 16))} — ${esc(s('mconnex_last_status'))}` : 'mConnex এখনো একবারও চেক হয়নি'}</div></div>`;
    const actions = can(req, 'missed.assign') && enabled() ? `<form method="post" action="/hotline/sync" style="margin:0"><button class="btn ghost">${icon('refresh')}এখনই আনুন</button></form>` : '';
    render(
      req,
      res,
      'হটলাইনের কল',
      `${pageHead('হটলাইনের কল', 'mConnex থেকে আনা কল — যেমন এসেছে তেমনই রাখা, বদলানো যায় না', actions)}
<div class="grid stats">${stat('phone', bn(sum.total), 'মোট কল')}${stat('check', bn(sum.answered), 'কথা হয়েছে', 'green')}${stat('phoneMissed', bn(sum.missed), 'মিসড', 'amber')}${stat('users', bn(sum.callers), 'আলাদা কলার', 'blue')}</div>${sync}
<form class="filters" method="get" action="/hotline"><label><span>নাম্বার</span><input type="search" name="q" value="${esc(q)}" placeholder="নাম্বার খুঁজুন"></label>
<label><span>ফলাফল</span><select name="st">${options([['', 'সব'], ['answered', 'কথা হয়েছে'], ['missed', 'মিসড']], st)}</select></label>
<label><span>সময়</span><select name="day">${options([['today', 'আজ'], ['7', 'গত ৭ দিন'], ['all', 'সব সময়']], day)}</select></label>
<button class="btn ghost">${icon('search')}দেখান</button></form><div class="card flush">${table}${nav}</div>`,
      { active: 'hotline' }
    );
  });

  app.post('/hotline/sync', need('missed.assign'), async (req, res) => {
    if (!enabled()) flash(req, 'err', 'mConnex সেটিংসে চালু করা নেই');
    else {
      pollOnce().catch((e) => console.error('mConnex চেক:', e.message)); // mConnex ধীর, তাই পেছনে চলে
      flash(req, 'ok', 'mConnex থেকে কল আনা শুরু হয়েছে। এক-দুই মিনিট পরে পেজটা আবার খুলুন।');
    }
    res.redirect('/hotline');
  });

  // ---------- মিসড কল ----------
  function scopeOf(req) {
    if (can(req, 'calls.view_all')) return 'all';
    if (can(req, 'calls.view_team') && req.user.team_id) return 'team';
    return 'own';
  }
  async function assignees(req) {
    const s = scopeOf(req);
    if (s === 'own' || !can(req, 'missed.assign')) return [];
    return db.all(`SELECT id, name, team_id FROM users WHERE active = 1 AND role IN ('agent','team_leader') ${s === 'team' ? 'AND team_id = ?' : ''} ORDER BY name`, ...(s === 'team' ? [req.user.team_id] : []));
  }
  function scopeSql(req) {
    const s = scopeOf(req);
    if (s === 'all') return { sql: '', params: [] };
    if (s === 'team') return { sql: 'm.assigned_to IN (SELECT id FROM users WHERE team_id = ?)', params: [req.user.team_id] };
    return { sql: 'm.assigned_to = ?', params: [req.user.id] };
  }

  app.get('/missed', async (req, res) => {
    const scope = scopeOf(req);
    const sc = scopeSql(req);
    const tab = ['todo', 'open', 'done'].includes(req.query.tab) ? req.query.tab : scope === 'all' ? 'open' : 'todo';
    const tabSql = { todo: "m.status = 'assigned'", open: "m.status = 'open'", done: "m.status IN ('done','answered')" }[tab];
    const where = [tabSql, ...(sc.sql ? [sc.sql] : [])];
    const params = [...sc.params];
    if (req.query.who && scope !== 'own') {
      where.push('m.assigned_to = ?');
      params.push(Number(req.query.who));
    }
    const [rows, counts, people] = await Promise.all([
      db.all(
        `SELECT m.*, u.name AS agent, l.name AS lead_name, l.id AS lead_ref FROM missed_calls m LEFT JOIN users u ON u.id = m.assigned_to LEFT JOIN leads l ON l.phone = m.caller WHERE ${where.join(' AND ')} ORDER BY ${tab === 'done' ? 'm.done_at DESC' : 'm.last_missed_at DESC'} LIMIT 300`,
        ...params
      ),
      db.one(`SELECT COUNT(*) FILTER (WHERE m.status = 'assigned') todo, COUNT(*) FILTER (WHERE m.status = 'open') open FROM missed_calls m ${sc.sql ? `WHERE ${sc.sql}` : ''}`, ...sc.params),
      assignees(req),
    ]);
    const tabs = `<div class="tabs">${scope === 'all' ? `<a href="/missed?tab=open" class="${tab === 'open' ? 'on' : ''}">কাউকে দেওয়া হয়নি <span class="muted">${bn(counts.open)}</span></a>` : ''}<a href="/missed?tab=todo" class="${tab === 'todo' ? 'on' : ''}">কল করতে হবে <span class="muted">${bn(counts.todo)}</span></a><a href="/missed?tab=done" class="${tab === 'done' ? 'on' : ''}">শেষ হয়েছে</a></div>`;
    const canAssign = people.length > 0;
    const table = rows.length
      ? `<div class="scroll"><table><tr><th>কলার</th><th>লিড</th><th>শেষ মিসড কল</th><th>কয়বার</th>${scope === 'own' && tab !== 'done' ? '' : '<th>দায়িত্বে</th>'}<th>${tab === 'done' ? 'ফলাফল' : 'কাজ'}</th></tr>${rows
          .map((m) => {
            const mine = m.assigned_to === req.user.id;
            const assign = canAssign && tab !== 'done' ? `<form method="post" action="/missed/${m.id}/assign" class="row" style="gap:6px;margin:0;flex-wrap:nowrap"><select name="user_id" style="min-width:140px" required>${options([['', '— এজেন্ট বাছুন —'], ...people.map((p) => [p.id, p.name])], m.assigned_to)}</select><button class="btn ghost small">দিন</button></form>` : '';
            const done = tab !== 'done' && (mine || canAssign) && m.status === 'assigned' ? `<form method="post" action="/missed/${m.id}/done" class="row" style="gap:6px;margin:0;flex-wrap:nowrap"><select name="outcome" style="min-width:130px">${options(OUTCOMES, 'talked')}</select><button class="btn small">${icon('check')}শেষ</button></form>` : '';
            const result = tab === 'done' ? `<span class="pill ${MISSED_LABEL[m.status][1]}">${esc(m.outcome || MISSED_LABEL[m.status][0])}</span><div class="muted" style="font-size:13px">${esc((m.done_at || '').slice(0, 16))}</div>` : `<div style="display:grid;gap:6px">${done}${assign}</div>`;
            return `<tr><td class="nowrap">${phoneCell(req, m.caller)}</td><td>${m.lead_name ? `<a href="/leads/${m.lead_ref}">${esc(m.lead_name)}</a>` : can(req, 'leads.own') ? `<a class="muted" href="/leads/new?${can(req, 'customers.full_number') ? `phone=${encodeURIComponent(m.caller)}` : `from_missed=${m.id}`}">লিড বানান</a>` : '<span class="muted">—</span>'}</td>
<td class="nowrap muted">${esc(m.last_missed_at.slice(0, 16))}</td><td>${bn(m.missed_count)} বার</td>${scope === 'own' && tab !== 'done' ? '' : `<td>${m.agent ? esc(m.agent) : '<span class="muted">—</span>'}</td>`}<td>${result}</td></tr>`;
          })
          .join('')}</table></div>`
      : `<div class="empty">${tab === 'done' ? 'এখনো কিছু শেষ হয়নি' : 'কোনো মিসড কল বাকি নেই'}</div>`;
    const distribute =
      tab === 'open' && canAssign && scope === 'all' && counts.open
        ? `<details class="card"><summary style="cursor:pointer;font-weight:600">${icon('users')} কাউকে না দেওয়া ${bn(counts.open)}টি মিসড কল এজেন্টদের মধ্যে সমান ভাগে দিন</summary>
<form method="post" action="/missed/distribute" style="margin-top:12px">${people.map((p) => `<label class="row" style="gap:10px;padding:6px 0"><input type="checkbox" name="user_ids" value="${p.id}" checked> ${esc(p.name)}</label>`).join('')}
<button class="btn" style="margin-top:10px">${icon('check')}ভাগ করে দিন</button></form></details>`
        : '';
    const title = scope === 'own' ? 'আমার মিসড কল' : scope === 'team' ? 'টিমের মিসড কল' : 'মিসড কল';
    render(req, res, title, `${pageHead(title, 'হটলাইনে যাঁরা কল করে পাননি — তাঁদের ফিরতি কল দিতে হবে')}${tabs}${distribute}<div class="card flush">${table}</div>`, { active: 'missed' });
  });

  async function loadMissed(req, res, next) {
    const sc = scopeSql(req);
    // কাউকে না দেওয়া কাজ শুধু যাঁরা সব দেখেন তাঁরাই ধরতে পারেন
    const m = await db.one(`SELECT m.* FROM missed_calls m WHERE m.id = ? ${sc.sql ? `AND ${sc.sql}` : ''}`, Number(req.params.id), ...sc.params);
    if (!m) return forbidden(req, res);
    req.missed = m;
    next();
  }

  app.post('/missed/:id/assign', need('missed.assign'), loadMissed, async (req, res) => {
    const m = req.missed;
    const people = await assignees(req);
    const to = people.find((p) => p.id === Number(req.body.user_id));
    if (!to || !['open', 'assigned'].includes(m.status)) flash(req, 'err', 'এই এজেন্টকে দেওয়া যায়নি');
    else {
      await db.run("UPDATE missed_calls SET assigned_to = ?, assigned_at = ?, assigned_by = ?, status = 'assigned' WHERE id = ?", to.id, time.now(), req.user.id, m.id);
      await audit(req, 'মিসড কল দেওয়া', `${maskPhone(m.caller)} → ${to.name}`);
      flash(req, 'ok', `${to.name} কে দেওয়া হয়েছে`);
    }
    res.redirect(`/missed?tab=${m.status === 'open' ? 'open' : 'todo'}`);
  });

  app.post('/missed/distribute', need('missed.assign'), async (req, res) => {
    if (scopeOf(req) !== 'all') return forbidden(req, res);
    const people = await assignees(req);
    const ids = [...new Set([].concat(req.body.user_ids || []).map(Number))].filter((id) => people.some((p) => p.id === id));
    if (!ids.length) {
      flash(req, 'err', 'অন্তত একজন এজেন্ট বাছুন');
      return res.redirect('/missed?tab=open');
    }
    const rows = await db.all(
      `WITH pick AS (SELECT id, (row_number() OVER (ORDER BY last_missed_at) - 1) % ? AS slot FROM (SELECT id, last_missed_at FROM missed_calls WHERE status = 'open' ORDER BY last_missed_at LIMIT 5000 FOR UPDATE SKIP LOCKED) s),
            who AS (SELECT uid, (row_number() OVER () - 1) AS slot FROM unnest(?::bigint[]) AS uid)
       UPDATE missed_calls m SET assigned_to = who.uid, assigned_at = ?, assigned_by = ?, status = 'assigned' FROM pick JOIN who ON who.slot = pick.slot WHERE m.id = pick.id RETURNING m.id`,
      ids.length, ids, time.now(), req.user.id
    );
    await audit(req, 'মিসড কল ভাগ করা', `${rows.length}টি ${ids.length} জনের মধ্যে`);
    flash(req, rows.length ? 'ok' : 'err', rows.length ? `${bn(rows.length)}টি মিসড কল ${bn(ids.length)} জনের মধ্যে ভাগ হয়েছে` : 'ভাগ করার মতো কিছু নেই');
    res.redirect('/missed?tab=todo');
  });

  app.post('/missed/:id/done', loadMissed, async (req, res) => {
    const m = req.missed;
    const out = OUTCOMES.find((o) => o[0] === req.body.outcome) || OUTCOMES[0];
    if (m.status !== 'assigned' || !(m.assigned_to === req.user.id || can(req, 'missed.assign'))) return forbidden(req, res);
    await db.run("UPDATE missed_calls SET status = 'done', done_at = ?, done_by = ?, outcome = ? WHERE id = ?", time.now(), req.user.id, out[1], m.id);
    flash(req, 'ok', 'শেষ হিসেবে রাখা হয়েছে');
    res.redirect('/missed?tab=todo');
  });
}

module.exports = { mount, settingsCard, pollOnce, startScheduler, markReached, myOpenCount, unassignedCount, enabled };
