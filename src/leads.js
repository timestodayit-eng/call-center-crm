// লিড সেন্টার: লিডের তালিকা, নতুন লিড, ফলো-আপ, রিমার্ক, নোট, এজেন্টদের মধ্যে ভাগ করা।
// পুরনো Coastal Manpower প্যানেলের লিড পেজের আদলে বানানো।
const time = require('./time');
const dbm = require('./db');
const { esc, bn, icon, stat, pageHead, field, options, callButton } = require('./views');

const STATUSES = [
  ['new', 'নতুন', 'blue'],
  ['contacted', 'যোগাযোগ হয়েছে', 'violet'],
  ['interested', 'আগ্রহী', 'green'],
  ['follow_up', 'ফলো-আপ', 'amber'],
  ['qualified', 'যোগ্য', 'green'],
  ['registration_done', 'রেজিস্ট্রেশন হয়েছে', 'green'],
  ['not_interested', 'আগ্রহী না', 'red'],
  ['closed', 'বন্ধ', 'gray'],
];
const TEMPS = [['hot', 'গরম (Hot)', 'red'], ['warm', 'মাঝারি (Warm)', 'amber'], ['cold', 'ঠান্ডা (Cold)', 'blue']];
const PRIORITIES = [['low', 'কম', 'gray'], ['normal', 'সাধারণ', 'blue'], ['high', 'বেশি', 'amber'], ['urgent', 'জরুরি', 'red']];
const PASSPORTS = [['yes', 'আছে', 'green'], ['no', 'নেই', 'red'], ['processing', 'করতে দিয়েছে', 'amber']];
const SOURCES = [['phone', 'ফোন কল'], ['hotline', 'হটলাইন (mConnex)'], ['facebook', 'ফেসবুক'], ['whatsapp', 'হোয়াটসঅ্যাপ'], ['walk_in', 'অফিসে এসেছে'], ['referral', 'পরিচিতের মাধ্যমে'], ['website', 'ওয়েবসাইট'], ['import', 'তালিকা থেকে'], ['other', 'অন্যান্য']];
const INTERVIEWS = [['', '— ঠিক হয়নি —'], ['with', 'ইন্টারভিউসহ'], ['without', 'ইন্টারভিউ ছাড়া']];
const EVENT_LABEL = { created: 'লিড তৈরি', remark: 'রিমার্ক', status: 'স্ট্যাটাস বদল', assign: 'দায়িত্ব বদল', call: 'কল', edit: 'তথ্য বদল', note: 'নোট বদল' };
const PER_PAGE = 50;

const label = (list, key) => (list.find((x) => x[0] === key) || [key, key || '—'])[1];
const pill = (list, key) => {
  const f = list.find((x) => x[0] === key);
  return f ? `<span class="pill ${f[2] || 'gray'}">${esc(f[1])}</span>` : '<span class="muted">—</span>';
};
const has = (list, key) => list.some((x) => x[0] === key);

// বাংলাদেশি নাম্বার এক রূপে আনা: +8801711..., 8801711..., 1711... সবই 01711... হয়ে যায়
function normPhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('00880')) d = d.slice(2);
  if (d.length === 13 && d.startsWith('880')) d = `0${d.slice(3)}`;
  else if (d.length === 10 && d.startsWith('1')) d = `0${d}`;
  return d.slice(0, 20);
}
const maskPhone = (p) => (p.length > 6 ? `${p.slice(0, 5)}${'•'.repeat(p.length - 7)}${p.slice(-2)}` : p);

// ব্রাউজারের "2026-11-29T15:30" বা "2026-11-29" → "2026-11-29 15:30:00"
function cleanDateTime(v, defTime = '10:00') {
  const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m || Number.isNaN(Date.parse(m[1]))) return null;
  return `${m[1]} ${m[2] || defTime}:00`;
}
const forInput = (s) => (s ? s.slice(0, 16).replace(' ', 'T') : '');
const showTime = (s) => (s ? esc(s.slice(0, 16)) : '<span class="muted">—</span>');

function mount(app, ctx) {
  const { can, need, render, forbidden, flash, audit } = ctx;
  const db = dbm.get();

  // কে কোন লিড দেখতে পারে: সব / নিজের টিম / শুধু নিজের
  function scopeOf(req) {
    if (can(req, 'leads.view_all')) return 'all';
    if (can(req, 'leads.view_team') && req.user.team_id) return 'team';
    return 'own';
  }
  function scopeSql(req, alias = 'l') {
    const s = scopeOf(req);
    if (s === 'all') return { sql: '', params: [] };
    if (s === 'team') return { sql: `${alias}.assigned_to IN (SELECT id FROM users WHERE team_id = ?)`, params: [req.user.team_id] };
    return { sql: `${alias}.assigned_to = ?`, params: [req.user.id] };
  }
  const access = need('leads.own', 'leads.view_team', 'leads.view_all');
  const showPhone = (req, p) => (can(req, 'customers.full_number') ? p : maskPhone(p));
  const phoneCell = (req, l) =>
    `<span class="mono">${esc(showPhone(req, l.phone))}</span>${can(req, 'calls.make') && can(req, 'customers.full_number') ? ` ${callButton(l.phone)}` : ''}`;

  // যাদের লিড দেওয়া যায়: 'all' হলে সব চালু এজেন্ট/টিম লিডার, 'team' হলে নিজের টিমের
  async function assignees(req) {
    const s = scopeOf(req);
    if (s === 'own') return [];
    const rows = await db.all(
      `SELECT id, name, role, team_id FROM users WHERE active = 1 AND role IN ('agent','team_leader') ${s === 'team' ? 'AND team_id = ?' : ''} ORDER BY name`,
      ...(s === 'team' ? [req.user.team_id] : [])
    );
    return rows;
  }

  async function loadLead(req, res, next) {
    const sc = scopeSql(req);
    const l = await db.one(
      `SELECT l.*, u.name AS agent, c.name AS creator FROM leads l LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN users c ON c.id = l.created_by WHERE l.id = ? ${sc.sql ? `AND ${sc.sql}` : ''}`,
      Number(req.params.id),
      ...sc.params
    );
    if (!l) {
      flash(req, 'err', 'লিডটা পাওয়া যায়নি, বা এটা দেখার অনুমতি আপনার নেই');
      return res.redirect('/leads');
    }
    req.lead = l;
    next();
  }

  const event = (q, leadId, req, kind, text) =>
    q.run('INSERT INTO lead_events (lead_id, user_id, user_name, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)', leadId, req.user.id, req.user.name, kind, String(text || '').slice(0, 2000), time.now());

  // ---------- ফিল্টার ----------
  function buildFilter(req, { withStatus = true } = {}) {
    const q = req.query;
    const sc = scopeSql(req);
    const where = sc.sql ? [sc.sql] : [];
    const params = [...sc.params];
    const add = (sql, ...p) => {
      where.push(sql);
      params.push(...p);
    };
    if (withStatus && has(STATUSES, q.status)) add('l.status = ?', q.status);
    const text = String(q.q || '').trim().slice(0, 80);
    if (text) {
      const digits = normPhone(text);
      if (digits.length >= 4 && /^[\d\s+()-]+$/.test(text)) add('l.phone LIKE ?', `%${digits}%`);
      else add('l.name ILIKE ?', `%${text}%`);
    }
    if (scopeOf(req) !== 'own') {
      if (q.who === 'none') add('l.assigned_to IS NULL');
      else if (q.who) add('l.assigned_to = ?', Number(q.who));
    }
    if (has(TEMPS, q.temp)) add('l.temperature = ?', q.temp);
    if (has(PRIORITIES, q.pri)) add('l.priority = ?', q.pri);
    if (has(PASSPORTS, q.pass)) add('l.passport = ?', q.pass);
    if (has(SOURCES, q.src)) add('l.source = ?', q.src);
    const today = time.now().slice(0, 10);
    if (q.fu === 'today') add('l.next_followup_at >= ? AND l.next_followup_at <= ?', `${today} 00:00:00`, `${today} 23:59:59`);
    else if (q.fu === 'overdue') add("l.next_followup_at < ? AND l.status NOT IN ('closed','not_interested','registration_done')", `${today} 00:00:00`);
    else if (q.fu === 'upcoming') add('l.next_followup_at > ?', `${today} 23:59:59`);
    else if (q.fu === 'none') add('l.next_followup_at IS NULL');
    return { where, params };
  }
  const whereSql = (w) => (w.length ? `WHERE ${w.join(' AND ')}` : '');
  const queryString = (req, over = {}) => {
    const out = new URLSearchParams();
    for (const k of ['status', 'q', 'who', 'temp', 'pri', 'pass', 'src', 'fu']) {
      const v = k in over ? over[k] : req.query[k];
      if (v) out.set(k, String(v));
    }
    if (over.page && over.page > 1) out.set('page', over.page);
    const s = out.toString();
    return s ? `?${s}` : '';
  };

  // ---------- তালিকা ----------
  app.get('/leads', access, async (req, res) => {
    const scope = scopeOf(req);
    const page = Math.max(1, Math.min(100000, Number(req.query.page) || 1));
    const f = buildFilter(req);
    const all = buildFilter(req, { withStatus: false });
    const [rows, counts, people] = await Promise.all([
      db.all(
        `SELECT l.*, u.name AS agent FROM leads l LEFT JOIN users u ON u.id = l.assigned_to ${whereSql(f.where)} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
        ...f.params,
        PER_PAGE + 1,
        (page - 1) * PER_PAGE
      ),
      db.all(`SELECT l.status, COUNT(*) c FROM leads l ${whereSql(all.where)} GROUP BY l.status`, ...all.params),
      assignees(req),
    ]);
    const more = rows.length > PER_PAGE;
    if (more) rows.pop();
    const byStatus = Object.fromEntries(counts.map((r) => [r.status, r.c]));
    const total = counts.reduce((a, r) => a + r.c, 0);
    const cur = has(STATUSES, req.query.status) ? req.query.status : '';
    const tabs = `<div class="tabs"><a href="/leads${queryString(req, { status: '' })}" class="${cur ? '' : 'on'}">সব <span class="muted">${bn(total)}</span></a>${STATUSES.map(
      ([k, l]) => `<a href="/leads${queryString(req, { status: k })}" class="${cur === k ? 'on' : ''}">${esc(l)} <span class="muted">${bn(byStatus[k] || 0)}</span></a>`
    ).join('')}</div>`;
    const q = req.query;
    const filters = `<form class="filters" method="get" action="/leads">${cur ? `<input type="hidden" name="status" value="${esc(cur)}">` : ''}
<label><span>নাম বা নাম্বার</span><input type="search" name="q" value="${esc(q.q || '')}" placeholder="খুঁজুন"></label>
${scope === 'own' ? '' : `<label><span>দায়িত্বে</span><select name="who">${options([['', 'সবাই'], ...(scope === 'all' ? [['none', 'কাউকে দেওয়া হয়নি']] : []), ...people.map((p) => [p.id, p.name])], q.who)}</select></label>`}
<label><span>ফলো-আপ</span><select name="fu">${options([['', 'সব'], ['today', 'আজকের'], ['overdue', 'সময় পেরিয়ে গেছে'], ['upcoming', 'সামনে আছে'], ['none', 'তারিখ নেই']], q.fu)}</select></label>
<label><span>আগ্রহ</span><select name="temp">${options([['', 'সব'], ...TEMPS], q.temp)}</select></label>
<label><span>গুরুত্ব</span><select name="pri">${options([['', 'সব'], ...PRIORITIES], q.pri)}</select></label>
<label><span>পাসপোর্ট</span><select name="pass">${options([['', 'সব'], ...PASSPORTS], q.pass)}</select></label>
<label><span>কোথা থেকে</span><select name="src">${options([['', 'সব'], ...SOURCES], q.src)}</select></label>
<button class="btn ghost">${icon('search')}দেখান</button></form>`;
    const today = time.now().slice(0, 10);
    const table = rows.length
      ? `<div class="scroll"><table><tr><th>লিড</th><th>স্ট্যাটাস</th><th>পাসপোর্ট</th><th>গুরুত্ব</th><th>আগ্রহের কাজ</th>${scope === 'own' ? '' : '<th>দায়িত্বে</th>'}<th>পরের ফলো-আপ</th><th>ইন্টারভিউ</th><th>শেষ রিমার্ক</th></tr>${rows
          .map((l) => {
            const late = l.next_followup_at && l.next_followup_at.slice(0, 10) < today && !['closed', 'not_interested', 'registration_done'].includes(l.status);
            return `<tr><td class="nowrap"><a href="/leads/${l.id}"><b>${esc(l.name)}</b></a><div style="font-size:13px;margin-top:2px">${phoneCell(req, l)}</div></td>
<td>${pill(STATUSES, l.status)}</td><td>${pill(PASSPORTS, l.passport)}</td><td>${pill(PRIORITIES, l.priority)}</td>
<td>${esc(l.job_interest) || '<span class="muted">—</span>'}${l.country ? `<div class="muted" style="font-size:13px">${esc(l.country)}</div>` : ''}</td>
${scope === 'own' ? '' : `<td>${l.agent ? esc(l.agent) : '<span class="pill amber">কাউকে দেওয়া হয়নি</span>'}</td>`}
<td class="nowrap">${l.next_followup_at ? `<span class="${late ? 'pill red' : ''}">${esc(l.next_followup_at.slice(0, 16))}</span>` : '<span class="muted">—</span>'}</td>
<td class="nowrap">${l.interview_mode ? `${esc(label(INTERVIEWS, l.interview_mode))}${l.interview_at ? `<div class="muted" style="font-size:13px">${esc(l.interview_at.slice(0, 16))}</div>` : ''}` : '<span class="muted">—</span>'}</td>
<td style="min-width:200px;max-width:280px">${l.last_remark ? esc(l.last_remark.slice(0, 120)) : '<span class="muted">—</span>'}</td></tr>`;
          })
          .join('')}</table></div>`
      : '<div class="empty">এই ফিল্টারে কোনো লিড নেই</div>';
    const shown = cur ? byStatus[cur] || 0 : total;
    const nav = `<div class="card-foot"><span class="muted">পেজ ${bn(page)} · মোট ${bn(shown)}টি লিড</span><div class="row">${page > 1 ? `<a class="btn ghost small" href="/leads${queryString(req, { page: page - 1 })}">আগের</a>` : ''}${more ? `<a class="btn ghost small" href="/leads${queryString(req, { page: page + 1 })}">পরের</a>` : ''}</div></div>`;
    const unassigned = scope === 'all' && can(req, 'leads.assign') ? (await db.one('SELECT COUNT(*) c FROM leads WHERE assigned_to IS NULL')).c : 0;
    const actions = `${unassigned ? `<a class="btn ghost" href="/leads/distribute">${icon('users')}না দেওয়া ${bn(unassigned)}টি ভাগ করুন</a>` : ''}${can(req, 'leads.export') ? `<a class="btn ghost" href="/leads.csv${queryString(req)}" download>${icon('list')}এক্সেলে নামান</a>` : ''}<a class="btn" href="/leads/new">${icon('userPlus')}নতুন লিড</a>`;
    const title = scope === 'own' ? 'আমার লিড' : scope === 'team' ? 'টিমের লিড' : 'লিড সেন্টার';
    render(req, res, title, `${pageHead(title, 'কাস্টমারের সাথে কথা, ফলো-আপ আর অগ্রগতি এক জায়গায়', actions)}${tabs}${filters}<div class="card flush">${table}${nav}</div>`, { active: 'leads' });
  });

  // ---------- এক্সেলে নামানো (CSV) ----------
  app.get('/leads.csv', need('leads.export'), async (req, res) => {
    const f = buildFilter(req);
    const rows = await db.all(`SELECT l.*, u.name AS agent FROM leads l LEFT JOIN users u ON u.id = l.assigned_to ${whereSql(f.where)} ORDER BY l.id DESC LIMIT 50000`, ...f.params);
    // Excel এ ফর্মুলা হিসেবে চলে যেতে পারে এমন লেখা নিরাপদ করা
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const head = ['নাম', 'মোবাইল', 'হোয়াটসঅ্যাপ', 'স্ট্যাটাস', 'আগ্রহ', 'গুরুত্ব', 'পাসপোর্ট', 'আগ্রহের কাজ', 'দেশ', 'কোন কাজ', 'দায়িত্বে', 'কোথা থেকে', 'পরের ফলো-আপ', 'ইন্টারভিউ', 'ইন্টারভিউর সময়', 'শেষ রিমার্ক', 'নোট', 'তৈরি'];
    const lines = rows.map((l) =>
      [l.name, showPhone(req, l.phone), l.whatsapp && showPhone(req, l.whatsapp), label(STATUSES, l.status), label(TEMPS, l.temperature), label(PRIORITIES, l.priority), label(PASSPORTS, l.passport), l.job_interest, l.country, l.work_interest, l.agent, label(SOURCES, l.source), l.next_followup_at, l.interview_mode ? label(INTERVIEWS, l.interview_mode) : '', l.interview_at, l.last_remark, l.note, l.created_at]
        .map(cell)
        .join(',')
    );
    await audit(req, 'লিড এক্সেলে নামানো', `${rows.length}টি লিড`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="leads-${time.now().slice(0, 10)}.csv"`);
    res.send(`﻿${head.map(cell).join(',')}\r\n${lines.join('\r\n')}\r\n`);
  });

  // ---------- ফর্ম ----------
  function leadForm(req, l, people) {
    const v = l || {};
    const fromMissed = Number(req.query.from_missed) || 0;
    const sel = (name, list, val) => `<select name="${name}" required>${options(list, val)}</select>`;
    const who =
      people.length > 0
        ? field('দায়িত্বে থাকা এজেন্ট', `<select name="assigned_to">${options([...(scopeOf(req) === 'all' ? [['', '— কাউকে দেওয়া হয়নি —']] : []), ...(people.some((p) => p.id === req.user.id) || l ? [] : [[req.user.id, `${req.user.name} (আমি)`]]), ...people.map((p) => [p.id, p.name])], l ? v.assigned_to : req.user.id)}</select>`, l ? '' : 'না বদলালে যিনি লিড তৈরি করছেন তিনিই')
        : '';
    return `<div class="card"><h2>${icon('contact')}কাস্টমার</h2><div class="form-grid">
${field('পুরো নাম *', `<input type="text" name="name" value="${esc(v.name || '')}" maxlength="120" required>`)}
${!l && fromMissed ? `<input type="hidden" name="from_missed" value="${fromMissed}">` : ''}${field('মোবাইল নাম্বার *', `<input type="tel" name="phone" value="${esc(l ? (can(req, 'customers.full_number') ? v.phone : '') : req.query.phone || '')}" maxlength="20" ${l && !can(req, 'customers.full_number') ? 'placeholder="বদলাতে চাইলে নতুন নাম্বার লিখুন"' : fromMissed ? 'placeholder="মিসড কলের নাম্বার নিজে থেকে বসবে"' : 'required'} inputmode="tel">`)}
<div>${field('হোয়াটসঅ্যাপ নাম্বার', `<input type="tel" name="whatsapp" value="${esc(can(req, 'customers.full_number') ? v.whatsapp || '' : '')}" maxlength="20" inputmode="tel">`)}
<label class="row" style="gap:8px;margin:-8px 0 14px;font-size:14px"><input type="checkbox" data-same-as="phone" data-target="whatsapp"> মোবাইল নাম্বারই হোয়াটসঅ্যাপ</label></div>
${field('কোন কাজে আগ্রহী', `<input type="text" name="job_interest" value="${esc(v.job_interest || '')}" maxlength="120">`)}
${field('কোন দেশ', `<input type="text" name="country" value="${esc(v.country || '')}" maxlength="80">`)}
${field('কী ধরনের কাজ', `<input type="text" name="work_interest" value="${esc(v.work_interest || '')}" maxlength="120">`)}
</div></div>
<div class="card"><h2>${icon('clock')}ইন্টারভিউ</h2><div class="form-grid">
${field('ইন্টারভিউ', `<select name="interview_mode">${options(INTERVIEWS, v.interview_mode || '')}</select>`)}
${field('ইন্টারভিউর তারিখ ও সময়', `<input type="datetime-local" name="interview_at" value="${forInput(v.interview_at)}">`)}
</div></div>
<div class="card"><h2>${icon('list')}লিডের বিবরণ</h2><div class="form-grid">
${who}
${field('কোথা থেকে এসেছে', sel('source', SOURCES, v.source || 'phone'))}
${field('স্ট্যাটাস *', sel('status', STATUSES, v.status || 'new'))}
${field('আগ্রহ কতটা *', sel('temperature', TEMPS, v.temperature || 'warm'))}
${field('পাসপোর্ট আছে? *', sel('passport', PASSPORTS, v.passport || 'no'))}
${field('গুরুত্ব *', sel('priority', PRIORITIES, v.priority || 'normal'))}
</div></div>`;
  }

  async function readForm(req, old) {
    const b = req.body;
    const str = (k, n) => String(b[k] || '').trim().slice(0, n);
    const f = {
      name: str('name', 120),
      phone: normPhone(b.phone),
      whatsapp: normPhone(b.whatsapp),
      job_interest: str('job_interest', 120),
      country: str('country', 80),
      work_interest: str('work_interest', 120),
      interview_mode: has(INTERVIEWS, b.interview_mode) ? b.interview_mode : '',
      interview_at: cleanDateTime(b.interview_at),
      source: has(SOURCES, b.source) ? b.source : 'phone',
      status: has(STATUSES, b.status) ? b.status : 'new',
      temperature: has(TEMPS, b.temperature) ? b.temperature : 'warm',
      passport: has(PASSPORTS, b.passport) ? b.passport : 'no',
      priority: has(PRIORITIES, b.priority) ? b.priority : 'normal',
    };
    // পুরো নাম্বার দেখার অনুমতি না থাকলে খালি ঘর মানে "আগেরটাই থাকুক"
    if (old && !f.phone) f.phone = old.phone;
    if (old && !can(req, 'customers.full_number') && !f.whatsapp) f.whatsapp = old.whatsapp;
    if (!f.name) return { error: 'কাস্টমারের নাম দিন' };
    if (f.phone.length < 6) return { error: 'মোবাইল নাম্বার ঠিক নেই' };
    if (f.whatsapp && f.whatsapp.length < 6) return { error: 'হোয়াটসঅ্যাপ নাম্বার ঠিক নেই' };
    if (!f.interview_mode) f.interview_at = null;
    // দায়িত্ব: নিজের বাইরে কাউকে দিতে হলে সে আপনার আওতার (সব / নিজের টিম) হতে হবে
    const people = await assignees(req);
    const want = b.assigned_to === undefined ? undefined : b.assigned_to === '' ? null : Number(b.assigned_to);
    if (want === undefined) f.assigned_to = old ? old.assigned_to : req.user.id;
    else if (want === null) f.assigned_to = scopeOf(req) === 'all' ? null : old ? old.assigned_to : req.user.id;
    else if (want === req.user.id || people.some((p) => p.id === want) || (old && old.assigned_to === want)) f.assigned_to = want;
    else return { error: 'এই এজেন্টকে লিড দেওয়ার অনুমতি আপনার নেই' };
    return f;
  }

  const timerCard = `<div class="card" data-call-timer><h2>${icon('phone')}কলের সময়</h2>
<div class="row" style="gap:12px"><button type="button" class="btn" data-timer="start">${icon('phone')}কল শুরু</button><button type="button" class="btn ghost" data-timer="end" disabled>${icon('x')}কল শেষ</button>
<div><b class="mono" data-timer-clock style="font-size:20px">০০:০০</b><div class="muted" style="font-size:13px" data-timer-text>কল শুরু করলে সময় গোনা শুরু হবে। প্যানেলের ফোন চালু থাকলে নাম্বারে কলও চলে যাবে।</div></div></div>
<input type="hidden" name="call_started"><input type="hidden" name="call_seconds"></div>`;

  app.get('/leads/new', need('leads.own'), async (req, res) => {
    const people = await assignees(req);
    render(
      req,
      res,
      'নতুন লিড',
      `<a href="/leads" class="crumb">${icon('back')}লিড সেন্টার</a>${pageHead('নতুন লিড')}
<form method="post" action="/leads">${timerCard}${leadForm(req, null, people)}
<div class="card"><h2>${icon('clock')}ফলো-আপ</h2><div class="form-grid">
${field('পরের ফলো-আপের তারিখ ও সময়', '<input type="datetime-local" name="next_followup_at">')}
${field('রিমার্ক', '<textarea name="remark" rows="3" maxlength="2000"></textarea>', 'ফলো-আপের সাথে জমা থাকে, তালিকায় "শেষ রিমার্ক" হিসেবে দেখায়')}
${field('নোট', '<textarea name="note" rows="3" maxlength="4000"></textarea>', 'লিডের সাথে সবসময় থাকে')}
</div></div><div class="save-bar" style="justify-content:flex-start"><button class="btn">${icon('check')}লিড সেভ করুন</button></div></form>`,
      { active: 'leads' }
    );
  });

  app.post('/leads', need('leads.own'), async (req, res) => {
    if (!normPhone(req.body.phone) && req.body.from_missed) {
      const m = await db.one('SELECT caller FROM missed_calls WHERE id = ? AND assigned_to = ?', Number(req.body.from_missed), req.user.id);
      if (m) req.body.phone = m.caller;
    }
    const f = await readForm(req, null);
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect('/leads/new');
    }
    const dup = await db.one('SELECT l.id, u.name AS agent FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE l.phone = ?', f.phone);
    if (dup) {
      const sc = scopeSql(req);
      const mine = await db.one(`SELECT l.id FROM leads l WHERE l.id = ? ${sc.sql ? `AND ${sc.sql}` : ''}`, dup.id, ...sc.params);
      flash(req, 'err', `এই নাম্বারে আগে থেকেই একটা লিড আছে${dup.agent ? ` (দায়িত্বে: ${dup.agent})` : ''}`);
      return res.redirect(mine ? `/leads/${dup.id}` : '/leads/new');
    }
    const now = time.now();
    const remark = String(req.body.remark || '').trim().slice(0, 2000);
    const note = String(req.body.note || '').trim().slice(0, 4000);
    const fu = cleanDateTime(req.body.next_followup_at);
    const secs = Math.max(0, Math.min(6 * 3600, Number(req.body.call_seconds) || 0));
    const started = cleanDateTime(String(req.body.call_started || '').slice(0, 16));
    let id;
    try {
      id = await db.tx(async (t) => {
        const newId = await t.insert(
          `INSERT INTO leads (name, phone, whatsapp, job_interest, country, work_interest, interview_mode, interview_at, assigned_to, source, status, temperature, passport, priority, next_followup_at, last_remark, last_remark_at, note, last_contact_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          f.name, f.phone, f.whatsapp, f.job_interest, f.country, f.work_interest, f.interview_mode, f.interview_at, f.assigned_to, f.source, f.status, f.temperature, f.passport, f.priority, fu, remark, remark ? now : null, note, secs ? now : null, req.user.id, now, now
        );
        await event(t, newId, req, 'created', `স্ট্যাটাস: ${label(STATUSES, f.status)}`);
        if (secs) await event(t, newId, req, 'call', `কল ${started ? `শুরু ${started.slice(11, 16)}, ` : ''}সময় ${Math.floor(secs / 60)} মিনিট ${secs % 60} সেকেন্ড`);
        if (remark) await event(t, newId, req, 'remark', `${remark}${fu ? ` — পরের ফলো-আপ: ${fu.slice(0, 16)}` : ''}`);
        return newId;
      });
    } catch (e) {
      if (e.code !== '23505') throw e; // একই সময়ে আরেকজন একই নাম্বার যোগ করে ফেলেছে
      flash(req, 'err', 'এই নাম্বারে আগে থেকেই একটা লিড আছে');
      return res.redirect('/leads/new');
    }
    await audit(req, 'লিড তৈরি', `${f.name} (${maskPhone(f.phone)})`);
    flash(req, 'ok', 'লিড সেভ হয়েছে');
    res.redirect(`/leads/${id}`);
  });

  // ---------- না দেওয়া লিড ভাগ করা ----------
  const canDistribute = (req, res, next) => (scopeOf(req) === 'all' && can(req, 'leads.assign') ? next() : forbidden(req, res));
  app.get('/leads/distribute', canDistribute, async (req, res) => {
    const [people, n] = await Promise.all([assignees(req), db.one('SELECT COUNT(*) c FROM leads WHERE assigned_to IS NULL')]);
    const load = Object.fromEntries((await db.all("SELECT assigned_to, COUNT(*) c FROM leads WHERE assigned_to IS NOT NULL AND status NOT IN ('closed','not_interested','registration_done') GROUP BY assigned_to")).map((r) => [r.assigned_to, r.c]));
    const list = people.length
      ? people
          .map((p) => `<label class="row" style="gap:10px;padding:9px 0;border-bottom:1px solid var(--line)"><input type="checkbox" name="user_ids" value="${p.id}" checked><span style="flex:1"><b>${esc(p.name)}</b> <span class="muted">${esc(ctx.teamName(p.team_id))}</span></span><span class="muted">হাতে চালু লিড ${bn(load[p.id] || 0)}টি</span></label>`)
          .join('')
      : '<div class="empty">কোনো চালু এজেন্ট নেই</div>';
    render(
      req,
      res,
      'লিড ভাগ করা',
      `<a href="/leads" class="crumb">${icon('back')}লিড সেন্টার</a>${pageHead('না দেওয়া লিড ভাগ করা', `কাউকে দেওয়া হয়নি এমন লিড আছে ${bn(n.c)}টি। যাদের টিক দেবেন তাদের মধ্যে সমান ভাগে চলে যাবে।`)}
<form method="post" action="/leads/distribute" class="card">${field('সর্বোচ্চ কতটা লিড ভাগ হবে', `<input type="number" name="limit" min="1" max="100000" value="${Math.min(n.c, 100000) || 1}">`)}
<h2 style="margin-top:6px">${icon('users')}যাদের মধ্যে ভাগ হবে</h2>${list}
<div style="margin-top:16px"><button class="btn" ${people.length && n.c ? '' : 'disabled'}>${icon('check')}ভাগ করে দিন</button></div></form>`,
      { active: 'leads' }
    );
  });

  app.post('/leads/distribute', canDistribute, async (req, res) => {
    const people = await assignees(req);
    const ids = [...new Set([].concat(req.body.user_ids || []).map(Number))].filter((id) => people.some((p) => p.id === id));
    const limit = Math.max(1, Math.min(100000, Number(req.body.limit) || 0));
    if (!ids.length) {
      flash(req, 'err', 'অন্তত একজন এজেন্ট বাছুন');
      return res.redirect('/leads/distribute');
    }
    const now = time.now();
    // পুরনো লিড আগে, এক এক করে পালাক্রমে — এক কোয়েরিতে, যাতে লাখ লাখ লিডেও দ্রুত হয়
    const done = await db.tx(async (t) => {
      const rows = await t.all(
        `WITH pick AS (SELECT id, (row_number() OVER (ORDER BY id) - 1) % ? AS slot FROM (SELECT id FROM leads WHERE assigned_to IS NULL ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED) s),
              who AS (SELECT uid, (row_number() OVER () - 1) AS slot FROM unnest(?::bigint[]) AS uid)
         UPDATE leads l SET assigned_to = who.uid, updated_at = ? FROM pick JOIN who ON who.slot = pick.slot WHERE l.id = pick.id RETURNING l.id, l.assigned_to`,
        ids.length, limit, ids, now
      );
      if (rows.length)
        await t.run(
          `INSERT INTO lead_events (lead_id, user_id, user_name, kind, text, created_at)
           SELECT x.id, ?, ?, 'assign', 'ভাগ করে দেওয়া হয়েছে: ' || u.name, ? FROM unnest(?::bigint[], ?::bigint[]) AS x(id, uid) JOIN users u ON u.id = x.uid`,
          req.user.id, req.user.name, now, rows.map((r) => r.id), rows.map((r) => r.assigned_to)
        );
      return rows.length;
    });
    await audit(req, 'লিড ভাগ করা', `${done}টি লিড ${ids.length} জনের মধ্যে`);
    flash(req, done ? 'ok' : 'err', done ? `${bn(done)}টি লিড ${bn(ids.length)} জনের মধ্যে ভাগ হয়েছে` : 'ভাগ করার মতো কোনো লিড নেই');
    res.redirect('/leads');
  });

  // ---------- একটা লিডের পেজ ----------
  app.get('/leads/:id', access, loadLead, async (req, res) => {
    const l = req.lead;
    const [events, calls, people] = await Promise.all([
      db.all('SELECT * FROM lead_events WHERE lead_id = ? ORDER BY id DESC LIMIT 200', l.id),
      db.all('SELECT c.*, u.name AS agent FROM call_log c JOIN users u ON u.id = c.user_id WHERE c.lead_id = ? ORDER BY c.id DESC LIMIT 50', l.id),
      assignees(req),
    ]);
    const timeline = events.length
      ? events
          .map((e) => `<div style="padding:11px 0;border-bottom:1px solid var(--line)"><div class="row" style="justify-content:space-between;gap:10px"><b>${esc(EVENT_LABEL[e.kind] || e.kind)}</b><span class="muted nowrap" style="font-size:13px">${esc(e.created_at.slice(0, 16))} · ${esc(e.user_name || '')}</span></div>${e.text ? `<div style="margin-top:3px;white-space:pre-wrap">${esc(e.text)}</div>` : ''}</div>`)
          .join('')
      : '<div class="empty">এখনো কিছু নেই</div>';
    const callRows = calls.length
      ? `<div class="scroll"><table><tr><th>সময়</th><th>এজেন্ট</th><th>দিক</th><th>ফলাফল</th><th>কথা</th></tr>${calls
          .map((c) => `<tr><td class="nowrap muted">${esc(c.started_at.slice(0, 16))}</td><td>${esc(c.agent)}</td><td>${c.direction === 'in' ? 'আসা' : 'যাওয়া'}</td><td>${esc((ctx.CALL_LABEL[c.status] || [c.status])[0])}</td><td class="mono">${ctx.fmtDur(c.duration)}</td></tr>`)
          .join('')}</table></div>`
      : '<div class="empty">প্যানেলের ফোন থেকে এই নাম্বারে এখনো কল হয়নি</div>';
    const body = `<a href="/leads" class="crumb">${icon('back')}লিড সেন্টার</a>
<div class="page-head" style="justify-content:space-between"><div><h1>${esc(l.name)}</h1><div class="title-pills">${pill(STATUSES, l.status)}${pill(TEMPS, l.temperature)}${pill(PRIORITIES, l.priority)}</div>
<p class="sub" style="margin:8px 0 0">${phoneCell(req, l)}${l.whatsapp ? ` · হোয়াটসঅ্যাপ <span class="mono">${esc(showPhone(req, l.whatsapp))}</span>` : ''} · দায়িত্বে: ${l.agent ? esc(l.agent) : 'কেউ না'}</p></div></div>
<div class="grid stats">${stat('clock', l.next_followup_at ? l.next_followup_at.slice(5, 16) : '—', 'পরের ফলো-আপ', 'amber')}${stat('phone', bn(calls.length), 'প্যানেল থেকে কল')}${stat('check', l.last_contact_at ? l.last_contact_at.slice(5, 16) : '—', 'শেষ যোগাযোগ', 'green')}${stat('contact', label(PASSPORTS, l.passport), 'পাসপোর্ট', 'blue')}</div>
<div class="cols"><form method="post" action="/leads/${l.id}/followup" class="card"><h2>${icon('clock')}ফলো-আপ ও রিমার্ক</h2>
${field('স্ট্যাটাস', `<select name="status">${options(STATUSES, l.status)}</select>`)}
${field('পরের ফলো-আপের তারিখ ও সময়', `<input type="datetime-local" name="next_followup_at" value="${forInput(l.next_followup_at)}">`, 'খালি রাখলে ফলো-আপের তারিখ উঠে যাবে')}
${field('রিমার্ক', '<textarea name="remark" rows="3" maxlength="2000" placeholder="কী কথা হলো"></textarea>')}
<button class="btn">${icon('check')}সেভ করুন</button></form>
<form method="post" action="/leads/${l.id}/note" class="card"><h2>${icon('list')}নোট</h2>
${field('লিডের সাথে সবসময় থাকে', `<textarea name="note" rows="7" maxlength="4000">${esc(l.note || '')}</textarea>`)}
<button class="btn ghost">${icon('check')}নোট সেভ করুন</button></form></div>
<div class="cols"><div class="card"><h2>${icon('activity')}যা যা হয়েছে</h2>${timeline}</div>
<div class="card flush"><div class="card-head"><h2>${icon('phone')}কলের ইতিহাস</h2></div>${callRows}</div></div>
<h2 style="margin-top:8px">${icon('settings')}লিডের তথ্য বদলান</h2>
<form method="post" action="/leads/${l.id}">${leadForm(req, l, people)}<div class="save-bar" style="justify-content:flex-start"><button class="btn">${icon('check')}তথ্য সেভ করুন</button></div></form>
<p class="muted" style="font-size:13px">তৈরি: ${showTime(l.created_at)}${l.creator ? ` · ${esc(l.creator)}` : ''}</p>`;
    render(req, res, l.name, body, { active: 'leads' });
  });

  app.post('/leads/:id', access, loadLead, async (req, res) => {
    const l = req.lead;
    const f = await readForm(req, l);
    if (f.error) {
      flash(req, 'err', f.error);
      return res.redirect(`/leads/${l.id}`);
    }
    if (f.phone !== l.phone && (await db.one('SELECT 1 AS x FROM leads WHERE phone = ? AND id != ?', f.phone, l.id))) {
      flash(req, 'err', 'এই নাম্বারে আগে থেকেই আরেকটা লিড আছে');
      return res.redirect(`/leads/${l.id}`);
    }
    const changes = [];
    if (f.status !== l.status) changes.push(['status', `${label(STATUSES, l.status)} → ${label(STATUSES, f.status)}`]);
    if ((f.assigned_to || null) !== (l.assigned_to || null)) {
      const to = f.assigned_to ? (await db.one('SELECT name FROM users WHERE id = ?', f.assigned_to)) || {} : {};
      changes.push(['assign', `${l.agent || 'কেউ না'} → ${to.name || 'কেউ না'}`]);
    }
    const plain = ['name', 'phone', 'whatsapp', 'job_interest', 'country', 'work_interest', 'interview_mode', 'interview_at', 'source', 'temperature', 'passport', 'priority'].filter((k) => (f[k] || '') !== (l[k] || ''));
    if (plain.length) changes.push(['edit', `বদলেছে: ${plain.map((k) => FIELD_LABEL[k]).join(', ')}`]);
    await db.tx(async (t) => {
      await t.run(
        'UPDATE leads SET name = ?, phone = ?, whatsapp = ?, job_interest = ?, country = ?, work_interest = ?, interview_mode = ?, interview_at = ?, assigned_to = ?, source = ?, status = ?, temperature = ?, passport = ?, priority = ?, updated_at = ? WHERE id = ?',
        f.name, f.phone, f.whatsapp, f.job_interest, f.country, f.work_interest, f.interview_mode, f.interview_at, f.assigned_to, f.source, f.status, f.temperature, f.passport, f.priority, time.now(), l.id
      );
      for (const [kind, text] of changes) await event(t, l.id, req, kind, text);
    });
    flash(req, 'ok', changes.length ? 'লিডের তথ্য সেভ হয়েছে' : 'কিছু বদলায়নি');
    // অন্যকে দিয়ে দিলে লিডটা আর নিজের আওতায় না-ও থাকতে পারে
    res.redirect(`/leads/${l.id}`);
  });

  app.post('/leads/:id/followup', access, loadLead, async (req, res) => {
    const l = req.lead;
    const status = has(STATUSES, req.body.status) ? req.body.status : l.status;
    const fu = cleanDateTime(req.body.next_followup_at);
    const remark = String(req.body.remark || '').trim().slice(0, 2000);
    const now = time.now();
    if (!remark && status === l.status && (fu || null) === (l.next_followup_at || null)) {
      flash(req, 'err', 'রিমার্ক লিখুন, বা স্ট্যাটাস কিংবা ফলো-আপের তারিখ বদলান');
      return res.redirect(`/leads/${l.id}`);
    }
    await db.tx(async (t) => {
      await t.run(
        `UPDATE leads SET status = ?, next_followup_at = ?, updated_at = ?${remark ? ', last_remark = ?, last_remark_at = ?, last_contact_at = ?' : ''} WHERE id = ?`,
        ...[status, fu, now, ...(remark ? [remark, now, now] : []), l.id]
      );
      if (status !== l.status) await event(t, l.id, req, 'status', `${label(STATUSES, l.status)} → ${label(STATUSES, status)}`);
      if (remark || (fu || null) !== (l.next_followup_at || null)) await event(t, l.id, req, 'remark', `${remark}${remark && fu ? ' — ' : ''}${fu ? `পরের ফলো-আপ: ${fu.slice(0, 16)}` : remark ? '' : 'ফলো-আপের তারিখ তুলে দেওয়া হয়েছে'}`);
    });
    flash(req, 'ok', 'সেভ হয়েছে');
    res.redirect(`/leads/${l.id}`);
  });

  app.post('/leads/:id/note', access, loadLead, async (req, res) => {
    const note = String(req.body.note || '').trim().slice(0, 4000);
    if (note !== (req.lead.note || '')) {
      await db.tx(async (t) => {
        await t.run('UPDATE leads SET note = ?, updated_at = ? WHERE id = ?', note, time.now(), req.lead.id);
        await event(t, req.lead.id, req, 'note', '');
      });
    }
    flash(req, 'ok', 'নোট সেভ হয়েছে');
    res.redirect(`/leads/${req.lead.id}`);
  });

}

const FIELD_LABEL = { name: 'নাম', phone: 'মোবাইল', whatsapp: 'হোয়াটসঅ্যাপ', job_interest: 'আগ্রহের কাজ', country: 'দেশ', work_interest: 'কাজের ধরন', interview_mode: 'ইন্টারভিউ', interview_at: 'ইন্টারভিউর সময়', source: 'কোথা থেকে', temperature: 'আগ্রহ', passport: 'পাসপোর্ট', priority: 'গুরুত্ব' };

// প্যানেলের ফোনে কল হলে নাম্বার মিলিয়ে লিডের সাথে জুড়ে দেওয়া
async function leadIdForNumber(number) {
  const p = normPhone(number);
  if (p.length < 6) return null;
  const row = await dbm.get().one('SELECT id FROM leads WHERE phone = ?', p);
  return row ? row.id : null;
}

// এজেন্টের ড্যাশবোর্ডের সংখ্যা
async function countsFor(userId) {
  const today = time.now().slice(0, 10);
  return dbm.get().one(
    `SELECT COUNT(*) FILTER (WHERE status NOT IN ('closed','not_interested','registration_done')) AS open,
            COUNT(*) FILTER (WHERE next_followup_at >= ? AND next_followup_at <= ?) AS today,
            COUNT(*) FILTER (WHERE next_followup_at < ? AND status NOT IN ('closed','not_interested','registration_done')) AS overdue
     FROM leads WHERE assigned_to = ?`,
    `${today} 00:00:00`, `${today} 23:59:59`, `${today} 00:00:00`, userId
  );
}

module.exports = { mount, normPhone, maskPhone, leadIdForNumber, countsFor, STATUSES };
