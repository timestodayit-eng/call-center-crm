// পুরো প্যানেলের টেস্ট: লগইন, রোল, অনুমতি, টিম, অডিট
// চালান: npm test
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
process.env.DATA_DIR = tmp;
process.env.INITIAL_ADMIN_USER = 'boss';
process.env.INITIAL_ADMIN_PASSWORD = 'first-pass-123';
process.env.SESSION_SECRET = 'test-secret';

const dbm = require('../src/db');
const auth = require('../src/auth');
const { createApp } = require('../src/server');
const { tempDb } = require('./pg');

let pass = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  pass++;
  console.log('  ✓', msg);
};

let base;

// কুকি মনে রাখা ছোট্ট ক্লায়েন্ট (রিডাইরেক্ট নিজে অনুসরণ করে না)
function client() {
  let cookie = '';
  async function req(method, url, form) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) [].concat(v).forEach((x) => p.append(k, String(x)));
      body = p.toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    const res = await fetch(base + url, { method, headers, body, redirect: 'manual' });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text };
  }
  async function json(method, url, obj) {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + url, { method, headers, body: obj ? JSON.stringify(obj) : undefined });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  }
  return {
    json,
    get: (u) => req('GET', u),
    post: (u, f = {}) => req('POST', u, f),
    async page(u) {
      const r = await req('GET', u);
      return r;
    },
    async login(username, password) {
      return req('POST', '/login', { username, password });
    },
  };
}

// রিডাইরেক্টের পরের পেজের ফ্ল্যাশ মেসেজ পড়া
async function follow(c, r) {
  assert.ok(r.location, `রিডাইরেক্ট আশা করা হয়েছিল, পাওয়া গেল ${r.status}`);
  let next = await c.get(r.location);
  for (let i = 0; i < 3 && next.location; i++) next = await c.get(next.location);
  return next;
}

async function userId(username) {
  return (await dbm.get().one('SELECT id FROM users WHERE username = ?', username)).id;
}

async function main() {
  const tdb = await tempDb();
  await dbm.init(tdb.url);
  ok(await auth.bootstrap(), '.env থেকে প্রথম সুপার অ্যাডমিন তৈরি');
  ok(!(await auth.bootstrap()), 'ইউজার থাকলে আবার তৈরি হয় না');
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  console.log('লগইন');
  const boss = client();
  let r = await boss.get('/');
  ok(r.status === 302 && r.location === '/login', 'লগইন ছাড়া ড্যাশবোর্ডে ঢোকা যায় না');
  r = await boss.login('boss', 'wrong-pass');
  r = await follow(boss, r);
  ok(r.text.includes('ইউজারনেম বা পাসওয়ার্ড ভুল'), 'ভুল পাসওয়ার্ডে লগইন হয় না');
  r = await boss.login('BOSS', 'first-pass-123');
  ok(r.location === '/', 'ইউজারনেম বড়/ছোট হাতের অক্ষরে সমস্যা নেই');
  r = await boss.get('/');
  ok(r.location === '/password', 'প্রথম লগইনে পাসওয়ার্ড বদলাতে বাধ্য');
  r = await boss.get('/users');
  ok(r.location === '/password', 'পাসওয়ার্ড না বদলালে অন্য পেজেও যাওয়া যায় না');
  r = await follow(boss, await boss.post('/password', { current: 'first-pass-123', next: 'short', confirm: 'short' }));
  ok(r.text.includes('অন্তত ৮ অক্ষরের'), 'ছোট পাসওয়ার্ড নেওয়া হয় না');
  r = await boss.post('/password', { current: 'first-pass-123', next: 'boss-pass-456', confirm: 'boss-pass-456' });
  ok(r.location === '/', 'পাসওয়ার্ড বদল সফল');
  r = await boss.get('/');
  ok(r.status === 200 && r.text.includes('মাদার প্যানেল') && r.text.includes('রোল ও অনুমতি'), 'সুপার অ্যাডমিন মাদার প্যানেলের ড্যাশবোর্ড দেখেন');

  console.log('ইউজার তৈরি');
  r = await boss.post('/users', { name: 'আদনান', username: 'adnan', role: 'admin', password: 'admin-pass-1', phone: '01711000000' });
  ok(r.status === 302 && /\/users\/\d+/.test(r.location), 'সুপার অ্যাডমিন অ্যাডমিন বানালেন');
  r = await follow(boss, await boss.post('/users', { name: 'ডুপ্লিকেট', username: 'ADNAN', role: 'agent', password: 'xxxxxxxx1' }));
  ok(r.text.includes('আগে থেকেই আছে'), 'একই ইউজারনেম দুবার হয় না');
  r = await follow(boss, await boss.post('/users', { name: 'অটো', username: 'auto1', role: 'agent' }));
  ok(/অস্থায়ী পাসওয়ার্ড: [A-Za-z0-9]{10}/.test(r.text), 'পাসওয়ার্ড খালি রাখলে নিজে থেকে তৈরি হয়ে একবার দেখায়');

  const admin = client();
  await admin.login('adnan', 'admin-pass-1');
  await admin.post('/password', { current: 'admin-pass-1', next: 'admin-pass-2', confirm: 'admin-pass-2' });
  r = await follow(admin, await admin.post('/users', { name: 'ভুয়া বস', username: 'fakeboss', role: 'super_admin', password: 'xxxxxxxx1' }));
  ok(r.text.includes('এই রোল দেওয়ার অনুমতি আপনার নেই'), 'অ্যাডমিন সুপার অ্যাডমিন বানাতে পারেন না');
  r = await follow(admin, await admin.post('/users', { name: 'আরেক অ্যাডমিন', username: 'admin2', role: 'admin', password: 'xxxxxxxx1' }));
  ok(r.text.includes('এই রোল দেওয়ার অনুমতি আপনার নেই'), 'অ্যাডমিন সমান রোলের ইউজার বানাতে পারেন না');
  for (const [name, username, role] of [
    ['সুমি', 'sumi', 'supervisor'],
    ['মিনা', 'mina', 'moderator'],
    ['রাকিব', 'rakib', 'team_leader'],
    ['তানিয়া', 'tania', 'team_leader'],
    ['করিম', 'karim', 'agent'],
    ['জাহিদ', 'jahid', 'agent'],
    ['নাদিয়া', 'nadia', 'agent'],
  ]) {
    r = await admin.post('/users', { name, username, role, password: `${username}-pass-1` });
    assert.ok(/\/users\/\d+/.test(r.location || ''), `${username} তৈরি হয়নি`);
  }
  ok((await dbm.get().one('SELECT COUNT(*) c FROM users')).c === 10, 'অ্যাডমিন সুপারভাইজার, মডারেটর, টিম লিডার, এজেন্ট বানালেন');
  r = await follow(admin, await admin.post('/users', { name: 'X', username: 'x1', role: 'agent', password: 'xxxxxxxx1', sip_extension: '' }));
  await admin.post(`/users/${await userId('karim')}`, { name: 'করিম', role: 'agent', sip_extension: '101' });
  r = await follow(admin, await admin.post(`/users/${await userId('jahid')}`, { name: 'জাহিদ', role: 'agent', sip_extension: '101' }));
  ok(r.text.includes('আগে থেকেই করিম এর'), 'একই SIP এক্সটেনশন দুজনকে দেওয়া যায় না');

  console.log('টিম');
  r = await admin.post('/teams', { name: 'টিম ঢাকা' });
  const dhaka = Number(r.location.split('/').pop());
  r = await admin.post('/teams', { name: 'টিম চট্টগ্রাম' });
  const ctg = Number(r.location.split('/').pop());
  r = await follow(admin, await admin.post('/teams', { name: 'টিম ঢাকা' }));
  ok(r.text.includes('আগে থেকেই আছে'), 'একই নামে দুটো টিম হয় না');
  r = await follow(admin, await admin.post(`/teams/${dhaka}`, { name: 'টিম ঢাকা', leader_id: await userId('karim') }));
  ok(r.text.includes('টিম লিডার পাওয়া যায়নি'), 'এজেন্টকে টিম লিডার বানানো যায় না');
  await admin.post(`/teams/${dhaka}`, { name: 'টিম ঢাকা', leader_id: await userId('rakib') });
  await admin.post(`/teams/${dhaka}/add`, { user_ids: [await userId('karim'), await userId('jahid')] });
  await admin.post(`/teams/${ctg}`, { name: 'টিম চট্টগ্রাম', leader_id: await userId('tania') });
  await admin.post(`/teams/${ctg}/add`, { user_ids: [await userId('nadia')] });
  const team = async (u) => (await dbm.get().one('SELECT team_id FROM users WHERE username = ?', u)).team_id;
  ok((await team('rakib')) === dhaka && (await team('karim')) === dhaka && (await team('jahid')) === dhaka, 'ঢাকা টিমে লিডার আর ২ জন এজেন্ট');
  ok((await team('nadia')) === ctg && (await team('tania')) === ctg, 'চট্টগ্রাম টিম ঠিক আছে');
  await admin.post(`/users/${await userId('sumi')}`, { name: 'সুমি', role: 'supervisor', team_id: dhaka });
  ok((await team('sumi')) === null, 'মাদার প্যানেলের রোল কোনো টিমে থাকে না');

  console.log('এজেন্ট আর টিম লিডারের প্যানেল');
  const karim = client();
  await karim.login('karim', 'karim-pass-1');
  await karim.post('/password', { current: 'karim-pass-1', next: 'karim-pass-2', confirm: 'karim-pass-2' });
  r = await karim.get('/');
  ok(r.text.includes('এজেন্ট প্যানেল') && r.text.includes('আমার চালু লিড'), 'এজেন্ট নিজের প্যানেল দেখে');
  ok(!r.text.includes('href="/users"'), 'এজেন্টের মেনুতে ইউজার তালিকা নেই');
  ok((await karim.get('/users')).status === 403, 'এজেন্ট ইউজার তালিকা খুলতে পারে না');
  ok((await karim.get('/teams')).status === 403, 'এজেন্ট টিম পেজ খুলতে পারে না');
  ok((await karim.get('/audit')).status === 403, 'এজেন্ট অডিট লগ দেখতে পারে না');
  ok((await karim.get(`/users/${await userId('jahid')}`)).status === 403, 'এজেন্ট অন্য এজেন্টের প্রোফাইল দেখতে পারে না');
  ok((await karim.post(`/users/${await userId('jahid')}/active`)).status === 403, 'এজেন্ট কাউকে বন্ধ করতে পারে না');

  const rakib = client();
  await rakib.login('rakib', 'rakib-pass-1');
  await rakib.post('/password', { current: 'rakib-pass-1', next: 'rakib-pass-2', confirm: 'rakib-pass-2' });
  r = await rakib.get('/team');
  ok(r.status === 200 && r.text.includes('করিম') && r.text.includes('জাহিদ'), 'টিম লিডার নিজের টিমের এজেন্টদের দেখেন');
  ok(!r.text.includes('নাদিয়া'), 'টিম লিডার অন্য টিমের এজেন্ট দেখেন না');
  r = await rakib.get('/');
  ok(r.text.includes('আমার টিম (২ জন)'), 'টিম লিডারের ড্যাশবোর্ডে টিমের সদস্য');
  ok((await rakib.get(`/users/${await userId('karim')}`)).status === 200, 'টিম লিডার নিজের টিমের এজেন্টের প্রোফাইল দেখেন');
  ok((await rakib.get(`/users/${await userId('nadia')}`)).status === 403, 'টিম লিডার অন্য টিমের এজেন্টের প্রোফাইল দেখেন না');
  ok((await rakib.post(`/users/${await userId('karim')}/reset-password`)).status === 403, 'টিম লিডার পাসওয়ার্ড রিসেট করতে পারেন না');

  console.log('সুপারভাইজার আর মডারেটর');
  const sumi = client();
  await sumi.login('sumi', 'sumi-pass-1');
  await sumi.post('/password', { current: 'sumi-pass-1', next: 'sumi-pass-2', confirm: 'sumi-pass-2' });
  r = await sumi.get('/users');
  ok(r.status === 200 && r.text.includes('নাদিয়া') && r.text.includes('করিম'), 'সুপারভাইজার সব এজেন্ট দেখেন');
  ok(!r.text.includes('/users/new'), 'সুপারভাইজার নতুন ইউজার বানাতে পারেন না');
  ok((await sumi.post('/users', { name: 'X', username: 'sx', role: 'agent', password: 'xxxxxxxx1' })).status === 403, 'সুপারভাইজারের ইউজার তৈরির রিকোয়েস্ট আটকায়');
  ok((await sumi.get('/roles')).status === 403, 'সুপারভাইজার রোলের অনুমতি বদলাতে পারেন না');
  ok((await sumi.post(`/teams/${dhaka}/remove`, { user_id: await userId('karim') })).status === 403, 'সুপারভাইজার টিম বদলাতে পারেন না');
  ok((await sumi.get('/teams')).status === 200, 'সুপারভাইজার টিম দেখতে পারেন');

  console.log('আলাদা অনুমতি');
  r = await admin.get(`/users/${await userId('karim')}`);
  ok(r.text.includes('name="p_users.manage"') && r.text.includes('এর আলাদা অনুমতি'), 'এজেন্টের পেজে আলাদা অনুমতির ঘর');
  await admin.post(`/users/${await userId('karim')}/permissions`, { 'p_sms.request': '0', 'p_customers.full_number': '0' });
  let k = (await dbm.get().one('SELECT * FROM users WHERE username = ?', 'karim'));
  ok(!auth.can(k, 'sms.request') && !auth.can(k, 'customers.full_number'), 'অ্যাডমিন একজন এজেন্টের SMS রিকোয়েস্ট আর পুরো নাম্বার দেখা বন্ধ করলেন');
  const j = (await dbm.get().one('SELECT * FROM users WHERE username = ?', 'jahid'));
  ok(auth.can(j, 'sms.request'), 'অন্য এজেন্টের অনুমতি আগের মতোই');
  await admin.post(`/users/${await userId('karim')}/permissions`, { 'p_sms.request': 'd', 'p_customers.full_number': '0' });
  k = (await dbm.get().one('SELECT * FROM users WHERE username = ?', 'karim'));
  ok(auth.can(k, 'sms.request'), '"রোল অনুযায়ী" দিলে আবার রোলের নিয়ম চলে');

  // মডারেটরকে users.manage দিলে সে শুধু নিচের রোল চালাতে পারবে, আর নিজের নেই এমন অনুমতি দিতে পারবে না
  await admin.post(`/users/${await userId('mina')}/permissions`, { 'p_users.manage': '1' });
  const mina = client();
  await mina.login('mina', 'mina-pass-1');
  await mina.post('/password', { current: 'mina-pass-1', next: 'mina-pass-2', confirm: 'mina-pass-2' });
  r = await mina.post(`/users/${await userId('jahid')}/permissions`, { 'p_teams.manage': '1', 'p_customers.edit': '1' });
  const jj = (await dbm.get().one('SELECT * FROM users WHERE username = ?', 'jahid'));
  ok(!auth.can(jj, 'teams.manage'), 'নিজের নেই এমন অনুমতি অন্যকে দেওয়া যায় না');
  ok(auth.can(jj, 'customers.edit'), 'নিজের আছে এমন অনুমতি দেওয়া যায়');
  ok((await mina.post(`/users/${await userId('sumi')}/active`)).status === 403, 'নিজের চেয়ে উপরের রোলের কাউকে বন্ধ করা যায় না');

  console.log('রোলের অনুমতি (সুপার অ্যাডমিন)');
  r = await boss.get('/roles');
  ok(r.status === 200 && r.text.includes('agent__sms.request'), 'সুপার অ্যাডমিন রোল-অনুমতির টেবিল দেখেন');
  const form = {};
  for (const role of ['admin', 'supervisor', 'moderator', 'team_leader', 'agent']) {
    for (const p of require('../src/roles').PERMISSIONS) if (auth.roleDefault(role, p.key)) form[`${role}__${p.key}`] = '1';
  }
  form['supervisor__audit.view'] = '1';
  await boss.post('/roles', form);
  ok(auth.roleDefault('supervisor', 'audit.view'), 'সুপারভাইজারকে অডিট লগ দেখার অনুমতি দেওয়া হলো');
  ok((await sumi.get('/audit')).status === 200, 'অনুমতি পাওয়ার সাথে সাথে সুপারভাইজার অডিট লগ দেখেন');
  await boss.post('/roles/reset');
  ok(!auth.roleDefault('supervisor', 'audit.view'), 'শুরুর মানে ফেরত নেওয়া যায়');

  console.log('অ্যাকাউন্ট বন্ধ ও পাসওয়ার্ড রিসেট');
  await admin.post(`/users/${await userId('jahid')}/active`);
  const jahid = client();
  r = await follow(jahid, await jahid.login('jahid', 'jahid-pass-1'));
  ok(!r.text.includes('এজেন্ট প্যানেল'), 'বন্ধ অ্যাকাউন্টে লগইন হয় না');
  await admin.post(`/users/${await userId('karim')}/active`);
  r = await karim.get('/');
  ok(r.location === '/login', 'বন্ধ করার সাথে সাথে চালু সেশন থেকেও বের করে দেয়');
  await admin.post(`/users/${await userId('karim')}/active`);
  r = await follow(admin, await admin.post(`/users/${await userId('rakib')}/reset-password`));
  const temp = (r.text.match(/অস্থায়ী পাসওয়ার্ড: ([A-Za-z0-9]{10})/) || [])[1];
  ok(temp, 'রিসেটে নতুন অস্থায়ী পাসওয়ার্ড দেখায়');
  ok((await rakib.get('/team')).location === '/login', 'রিসেটের পরে পুরনো সেশন বাতিল');
  r = await rakib.login('rakib', temp);
  ok((await rakib.get('/')).location === '/password', 'অস্থায়ী পাসওয়ার্ডে ঢুকলে আবার পাসওয়ার্ড বদলাতে হয়');

  console.log('সুরক্ষা');
  r = await follow(boss, await boss.post(`/users/${await userId('boss')}/active`));
  ok(r.text.includes('নিজের অ্যাকাউন্ট নিজে বন্ধ করা যায় না'), 'নিজেকে বন্ধ করা যায় না');
  r = await follow(boss, await boss.post(`/users/${await userId('boss')}`, { name: 'বস', role: 'admin' }));
  ok(r.text.includes('নিজের রোল নিজে বদলানো যায় না'), 'নিজের রোল নিজে বদলানো যায় না');
  const res403 = await fetch(`${base}/teams`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x', redirect: 'manual' });
  ok(res403.status === 403, 'অন্য সাইট থেকে ফর্ম জমা আটকায়');
  r = await boss.post('/users', { name: '<script>alert(1)</script>', username: 'xss1', role: 'agent', password: 'xxxxxxxx1' });
  r = await boss.get('/users');
  ok(!r.text.includes('<script>alert(1)</script>') && r.text.includes('&lt;script&gt;'), 'নামে HTML দিলে তা চলে না, লেখা হিসেবে দেখায়');
  const brute = client();
  for (let i = 0; i < 5; i++) await brute.login('mina', 'nope-nope');
  r = await follow(brute, await brute.login('mina', 'mina-pass-2'));
  ok(r.text.includes('১৫ মিনিট পরে'), '৫ বার ভুলের পরে ১৫ মিনিট লগইন বন্ধ');
  r = await client().login('BOSS', 'boss-pass-456');
  ok(r.location === '/', 'একজনের ভুলে একই অফিসের (একই IP) অন্যরা আটকায় না');

  console.log('অডিট লগ');
  r = await boss.get('/audit');
  ok(r.text.includes('ইউজার তৈরি') && r.text.includes('টিমে সদস্য যোগ') && r.text.includes('অনুমতি বদল') && r.text.includes('অ্যাকাউন্ট বন্ধ'), 'সব গুরুত্বপূর্ণ কাজ অডিট লগে আছে');
  r = await boss.get('/audit?q=' + encodeURIComponent('পাসওয়ার্ড রিসেট'));
  ok(r.text.includes('রাকিব') && !r.text.includes('টিমে সদস্য যোগ'), 'অডিট লগে খোঁজা যায়');

  console.log('টিম মুছে ফেলা');
  await admin.post(`/teams/${ctg}/delete`);
  ok((await team('nadia')) === null && (await team('tania')) === null, 'টিম মুছলে সদস্যরা টিমছাড়া হয়, অ্যাকাউন্ট থাকে');
  r = await admin.get('/');
  ok(r.text.includes('কোনো টিমে নেই'), 'টিমছাড়া এজেন্ট থাকলে ড্যাশবোর্ডে সতর্কবার্তা');

  console.log('ফোন: SIP সেটিংস ও কলের হিসাব');
  r = await follow(boss, await boss.post('/settings', { sip_wss_url: 'http://bad', sip_domain: 'x' }));
  ok(r.text.includes('wss:// দিয়ে শুরু'), 'ভুল WebSocket ঠিকানা নেয় না');
  await boss.post('/settings', { sip_wss_url: 'wss://sip.example.com:8089/ws', sip_domain: 'sip:sip.example.com', sip_dial_prefix: '', sip_stun: 'stun:stun.l.google.com:19302', mother_sip_user: '900', mother_sip_password: 'mother-secret' });
  await dbm.refreshCache();
  ok(dbm.setting('sip_domain') === 'sip.example.com', 'SIP সেটিংস প্যানেল থেকেই সেভ হয় (.env লাগে না)');
  ok(dbm.setting('mother_sip_password_enc') && !dbm.setting('mother_sip_password_enc').includes('mother-secret'), 'মাদার SIP পাসওয়ার্ড এনক্রিপ্ট করে রাখা');
  ok((await admin.get('/settings')).status === 403, 'অ্যাডমিন সার্ভারের SIP সেটিংস খুলতে পারেন না');
  await admin.post(`/users/${await userId('karim')}`, { name: 'করিম', role: 'agent', team_id: dhaka, sip_extension: '8801711000101', sip_password: 'karim-sip-pass' });
  const kr = (await dbm.get().one('SELECT sip_password_enc FROM users WHERE username = ?', 'karim'));
  ok(kr.sip_password_enc.startsWith('v1:') && !kr.sip_password_enc.includes('karim-sip-pass'), 'এজেন্টের SIP পাসওয়ার্ড এনক্রিপ্ট করে রাখা');
  r = await admin.get(`/users/${await userId('karim')}`);
  ok(!r.text.includes('karim-sip-pass') && r.text.includes('রাখা আছে'), 'SIP পাসওয়ার্ড পেজে দেখা যায় না');
  const karim2 = client();
  await karim2.login('karim', 'karim-pass-2');
  r = await karim2.json('GET', '/api/softphone/config');
  ok(r.data.ready && r.data.user === '8801711000101' && r.data.password === 'karim-sip-pass' && r.data.domain === 'sip.example.com', 'এজেন্ট নিজের SIP দিয়েই ফোন চালু করে');
  r = await boss.json('GET', '/api/softphone/config');
  ok(r.data.ready && r.data.user === '900' && r.data.line === 'mother', 'নিজের SIP না থাকলে মাদার প্যানেলে মাদার নাম্বার');
  const nadiaC = client();
  await dbm.get().run("UPDATE users SET must_change_password = 0, password_hash = ? WHERE username = 'nadia'", auth.hashPassword('nadia-pass-9'));
  await nadiaC.login('nadia', 'nadia-pass-9');
  r = await nadiaC.json('GET', '/api/softphone/config');
  ok(!r.data.ready && /SIP নাম্বার বা পাসওয়ার্ড/.test(r.data.reason) && !r.data.password, 'SIP না থাকলে এজেন্ট মাদার নাম্বার পায় না');
  r = await karim2.json('POST', '/api/calls', { direction: 'out', number: '01711-222333' });
  const cid = r.data.id;
  ok(cid, 'কল শুরু হলে হিসাব খোলে');
  await karim2.json('PATCH', `/api/calls/${cid}`, { event: 'answered' });
  await dbm.get().run('UPDATE call_log SET answered_at = ? WHERE id = ?', require('../src/time').minutesAgo(2), cid);
  await karim2.json('PATCH', `/api/calls/${cid}`, { event: 'ended', status: 'failed' });
  let cl = (await dbm.get().one('SELECT * FROM call_log WHERE id = ?', cid));
  ok(cl.number === '01711222333' && cl.status === 'answered' && cl.duration >= 119, 'কথা হলে "কথা হয়েছে" আর সময় সার্ভার নিজে গোনে');
  r = await nadiaC.json('PATCH', `/api/calls/${cid}`, { event: 'ended' });
  ok(r.status === 404, 'অন্যের কলের হিসাব বদলানো যায় না');
  const c2 = (await karim2.json('POST', '/api/calls', { direction: 'in', number: '01999000111' })).data.id;
  await karim2.json('PATCH', `/api/calls/${c2}`, { event: 'ended', status: 'missed' });
  ok((await dbm.get().one('SELECT status, duration FROM call_log WHERE id = ?', c2)).status === 'missed', 'না ধরা আসা কল মিসড হিসেবে জমা');
  r = await karim2.get('/calls');
  ok(r.text.includes('আমার কল') && r.text.includes('01711222333') && r.text.includes('data-call="01711222333"'), 'এজেন্ট নিজের কলের তালিকা আর "আবার কল" বোতাম দেখে');
  r = await nadiaC.get('/calls');
  ok(!r.text.includes('01711222333'), 'অন্য এজেন্টের কল দেখা যায় না');
  r = await boss.get('/calls');
  ok(r.text.includes('সব কল') && r.text.includes('01711222333') && r.text.includes('করিম'), 'মাদার প্যানেল সবার কল দেখে');
  ok(r.text.includes('id="phone"') && r.text.includes('/static/softphone.js'), 'পেজে ফোন বসানো থাকে');
  ok((await karim2.get('/static/vendor/jssip.min.js')).status === 200, 'ফোনের লাইব্রেরি নিজের সার্ভার থেকেই আসে');
  await admin.post(`/users/${await userId('nadia')}/permissions`, { 'p_calls.make': '0' });
  r = await nadiaC.get('/');
  ok(!r.text.includes('id="phone"'), 'কল দেওয়ার অনুমতি বন্ধ থাকলে ফোন দেখায় না');
  ok((await nadiaC.json('POST', '/api/calls', { number: '1' })).status === 403, 'অনুমতি ছাড়া কলের API বন্ধ');

  console.log('লিড সেন্টার');
  const one = (sql, ...p) => dbm.get().one(sql, ...p);
  const karimId = await userId('karim');
  const nadiaId = await userId('nadia');
  r = await karim2.get('/leads');
  ok(r.status === 200 && r.text.includes('আমার লিড') && r.text.includes('নতুন লিড'), 'এজেন্ট নিজের লিড সেন্টার দেখে');
  r = await karim2.post('/leads', { name: 'রহিম মিয়া', phone: '+8801711-222333', whatsapp: '01711222333', job_interest: 'ড্রাইভার', country: 'সৌদি আরব', status: 'new', temperature: 'hot', passport: 'yes', priority: 'high', source: 'phone', interview_mode: 'with', interview_at: '2026-12-05T11:00', next_followup_at: '2026-12-01T15:30', remark: 'আগামী সপ্তাহে আসবেন', note: 'ভাইয়ের সাথে আসবেন', call_started: '2026-11-29T12:00', call_seconds: '75' });
  const leadId = Number((r.location || '').split('/').pop());
  let lead = await one('SELECT * FROM leads WHERE id = ?', leadId);
  ok(lead && lead.phone === '01711222333' && lead.assigned_to === karimId && lead.created_by === karimId, 'নতুন লিড জমা হয়, নাম্বার এক রূপে আসে, দায়িত্বে যিনি বানালেন');
  ok(lead.last_remark === 'আগামী সপ্তাহে আসবেন' && lead.next_followup_at === '2026-12-01 15:30:00' && lead.interview_at === '2026-12-05 11:00:00' && lead.note === 'ভাইয়ের সাথে আসবেন', 'ফলো-আপের তারিখ, রিমার্ক, ইন্টারভিউ আর নোট জমা');
  let evs = (await dbm.get().all('SELECT kind, text FROM lead_events WHERE lead_id = ? ORDER BY id', leadId));
  ok(evs.some((e) => e.kind === 'call' && e.text.includes('1 মিনিট 15 সেকেন্ড')) && evs.some((e) => e.kind === 'remark'), 'কল শুরু-শেষের সময় আর রিমার্ক লিডের ইতিহাসে থাকে');
  r = await karim2.get(`/leads/${leadId}`);
  ok(r.status === 200 && r.text.includes('রহিম মিয়া') && r.text.includes('আগামী সপ্তাহে আসবেন') && !r.text.includes('01711222333'), 'লিডের পেজ খোলে; পুরো নাম্বার দেখার অনুমতি না থাকলে নাম্বার ঢাকা থাকে');
  r = await follow(nadiaC, await nadiaC.post('/leads', { name: 'অন্য নাম', phone: '8801711222333', status: 'new' }));
  ok(r.text.includes('আগে থেকেই একটা লিড আছে') && (await one('SELECT COUNT(*) c FROM leads')).c === 1, 'একই নাম্বারে দ্বিতীয় লিড হয় না');
  ok((await nadiaC.get(`/leads/${leadId}`)).location === '/leads' && !(await nadiaC.get('/leads')).text.includes('রহিম মিয়া'), 'এক এজেন্ট অন্য এজেন্টের লিড দেখে না');
  r = await follow(karim2, await karim2.post(`/leads/${leadId}/followup`, { status: 'interested', next_followup_at: '2026-12-03T10:00', remark: 'পাসপোর্টের কপি পাঠাবেন' }));
  lead = await one('SELECT * FROM leads WHERE id = ?', leadId);
  ok(lead.status === 'interested' && lead.last_remark === 'পাসপোর্টের কপি পাঠাবেন' && lead.next_followup_at === '2026-12-03 10:00:00', 'ফলো-আপ দিলে স্ট্যাটাস, শেষ রিমার্ক আর পরের তারিখ বদলায়');
  r = await karim2.get('/leads?status=interested');
  ok(r.text.includes('রহিম মিয়া') && !(await karim2.get('/leads?status=closed')).text.includes('রহিম মিয়া'), 'স্ট্যাটাসের ট্যাব কাজ করে');
  r = await follow(karim2, await karim2.post(`/leads/${leadId}`, { name: 'রহিম মিয়া', phone: '', status: 'interested', temperature: 'hot', passport: 'yes', priority: 'high', assigned_to: String(nadiaId) }));
  ok(r.text.includes('অনুমতি আপনার নেই') && (await one('SELECT assigned_to FROM leads WHERE id = ?', leadId)).assigned_to === karimId, 'এজেন্ট নিজের লিড অন্যকে দিয়ে দিতে পারে না');
  for (let i = 1; i <= 4; i++) await boss.post('/leads', { name: `তালিকার লিড ${i}`, phone: `0181100000${i}`, status: 'new', assigned_to: '' });
  await boss.post('/leads', { name: '<img src=x onerror=1>', phone: '01999888777', status: 'new', assigned_to: '' });
  await boss.post('/leads', { name: '=HYPERLINK("x")', phone: '01999888778', status: 'closed', assigned_to: '' });
  ok((await one('SELECT COUNT(*) c FROM leads WHERE assigned_to IS NULL')).c === 6, 'মাদার প্যানেল থেকে কাউকে না দিয়েও লিড যোগ করা যায়');
  r = await boss.get('/leads?who=none');
  ok(r.text.includes('তালিকার লিড 1') && r.text.includes('না দেওয়া ৬টি ভাগ করুন') && !r.text.includes('<img src=x') && r.text.includes('01999888777'), 'সুপার অ্যাডমিন সব লিড আর পুরো নাম্বার দেখেন, লেখা নিরাপদে দেখায়');
  ok(!(await karim2.get('/leads')).text.includes('তালিকার লিড'), 'কাউকে না দেওয়া লিড এজেন্ট দেখে না');
  ok((await boss.get('/leads?q=222333')).text.includes('রহিম মিয়া') && (await boss.get('/leads?q=' + encodeURIComponent('রহিম'))).text.includes('01711222333') && !(await boss.get('/leads?q=000000')).text.includes('রহিম মিয়া'), 'নাম বা নাম্বারের অংশ দিয়ে খোঁজা যায়');
  ok((await boss.get('/leads?fu=upcoming&temp=hot&pri=high&pass=yes')).text.includes('রহিম মিয়া') && !(await boss.get('/leads?temp=cold')).text.includes('রহিম মিয়া'), 'ফলো-আপ, আগ্রহ, গুরুত্ব, পাসপোর্টের ফিল্টার কাজ করে');
  ok((await karim2.get('/leads/distribute')).status === 403 && (await karim2.post('/leads/distribute', { user_ids: [karimId] })).status === 403, 'এজেন্ট লিড ভাগ করতে পারে না');
  r = await follow(boss, await boss.post('/leads/distribute', { user_ids: [karimId, nadiaId], limit: '4' }));
  const share = Object.fromEntries((await dbm.get().all("SELECT assigned_to, COUNT(*) c FROM leads WHERE name LIKE 'তালিকার লিড%' GROUP BY assigned_to")).map((x) => [x.assigned_to, x.c]));
  ok(share[karimId] === 2 && share[nadiaId] === 2 && (await one('SELECT COUNT(*) c FROM leads WHERE assigned_to IS NULL')).c === 2, 'না দেওয়া লিড বাছাই করা এজেন্টদের মধ্যে সমান ভাগে যায়, সীমার বেশি না');
  ok((await nadiaC.get('/leads')).text.includes('তালিকার লিড'), 'ভাগ হওয়া লিড এজেন্টের তালিকায় আসে');
  await boss.post(`/leads/${leadId}`, { name: 'রহিম মিয়া', phone: '01711222333', status: 'interested', temperature: 'hot', passport: 'yes', priority: 'high', assigned_to: String(nadiaId) });
  ok((await karim2.get(`/leads/${leadId}`)).location === '/leads' && (await nadiaC.get(`/leads/${leadId}`)).status === 200, 'মাদার প্যানেল দায়িত্ব বদলালে লিড নতুন এজেন্টের কাছে যায়');
  evs = (await dbm.get().all("SELECT text FROM lead_events WHERE lead_id = ? AND kind = 'assign'", leadId));
  ok(evs.length === 1 && evs[0].text.includes('নাদিয়া'), 'দায়িত্ব বদল ইতিহাসে লেখা থাকে');
  r = await boss.get('/leads.csv');
  ok(r.status === 200 && r.text.includes('রহিম মিয়া') && r.text.includes(`"'=HYPERLINK`) && (await karim2.get('/leads.csv')).status === 403, 'লিড এক্সেলে নামানো যায় (অনুমতি থাকলে), ফর্মুলা নিরাপদ করা');
  const linked = (await karim2.json('POST', '/api/calls', { direction: 'out', number: '+8801711222333' })).data.id;
  ok((await one('SELECT lead_id FROM call_log WHERE id = ?', linked)).lead_id === leadId, 'প্যানেলের ফোনের কল নাম্বার মিলিয়ে লিডের সাথে জুড়ে যায়');
  await karim2.json('PATCH', `/api/calls/${linked}`, { event: 'answered' });
  await karim2.json('PATCH', `/api/calls/${linked}`, { event: 'ended' });
  ok((await boss.get(`/leads/${leadId}`)).text.includes('কথা হয়েছে'), 'লিডের পেজে কলের ইতিহাস দেখায়');
  r = await karim2.get('/');
  ok(r.text.includes('আমার চালু লিড') && r.text.includes('href="/leads"'), 'এজেন্টের ড্যাশবোর্ড আর মেনুতে লিড সেন্টার');
  ok((await boss.get('/leads?page=abc&who=xyz&status=zzz')).status === 200 && (await boss.get('/leads/abc')).location === '/leads', 'ভুল ফিল্টার বা আইডিতে এরর হয় না');

  console.log('mConnex হটলাইন ও মিসড কল');
  const http = require('http');
  const hotline = require('../src/hotline');
  const tm = require('../src/time');
  const cdr = [
    { linkedId: 'a1', date: tm.minutesAgo(30), caller: '8801711222333', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 12 },
    { linkedId: 'b1', date: tm.minutesAgo(25), caller: '01555000001', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 9 },
    { linkedId: 'c1', date: tm.minutesAgo(22), caller: '01555000002', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 7 },
    { linkedId: 'b2', date: tm.minutesAgo(20), caller: '+8801555000001', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 5 },
    { linkedId: 'd1', date: tm.minutesAgo(15), caller: '01555000003', called: '09600', status: 'ANSWERED', answeredDuration: 95, totalDuration: 110 },
    { linkedId: 'c2', date: tm.minutesAgo(10), caller: '01555000002', called: '09600', status: 'ANSWERED', answeredDuration: 40, totalDuration: 55 },
    { linkedId: 'e1', date: tm.minutesAgo(5), caller: '01555000004', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 4 },
  ];
  let logins = 0;
  const fake = http.createServer((q, s2) => {
    let body = '';
    q.on('data', (d) => (body += d));
    q.on('end', () => {
      const u = new URL(q.url, 'http://x');
      s2.setHeader('content-type', 'application/json');
      if (u.pathname === '/api/user/login') {
        const b = JSON.parse(body || '{}');
        if (b.loginName !== 'hot' || b.password !== 'hot-pass') {
          s2.statusCode = 401;
          return s2.end('{"success":false}');
        }
        logins++;
        return s2.end(JSON.stringify({ success: true, token: 'tok1', user: { companyname: 'Coastal', hotline: '09600' } }));
      }
      if (q.headers.authorization !== 'Bearer tok1') {
        s2.statusCode = 401;
        return s2.end('{"success":false}');
      }
      const page = Number(u.searchParams.get('page'));
      const limit = Number(u.searchParams.get('limit'));
      s2.end(JSON.stringify({ success: true, cdr: cdr.slice((page - 1) * limit, page * limit), total: cdr.length }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((d) => fake.once('listening', d));
  const fakeUrl = `http://127.0.0.1:${fake.address().port}/api`;
  ok((await admin.post('/settings/mconnex', { mconnex_login: 'x' })).status === 403, 'mConnex সেটিংস শুধু সুপার অ্যাডমিন বদলাতে পারেন');
  r = await follow(boss, await boss.post('/settings/mconnex', { mconnex_enabled: '1', mconnex_login: 'hot', mconnex_password: 'hot-pass', mconnex_poll_minutes: '5', mconnex_lookback_minutes: '60', mconnex_base_url: 'http://evil.example/api' }));
  ok(r.text.includes('https:// দিয়ে শুরু'), 'mConnex এর ঠিকানা যাচাই হয়');
  r = await follow(boss, await boss.post('/settings/mconnex/test', { mconnex_enabled: '1', mconnex_login: 'hot', mconnex_password: 'hot-pass', mconnex_poll_minutes: '5', mconnex_lookback_minutes: '60', mconnex_base_url: fakeUrl }));
  ok(r.text.includes('mConnex এ ঢোকা গেছে') && r.text.includes('Coastal') && !r.text.includes('hot-pass'), 'প্যানেল থেকেই mConnex এর লগইন দেওয়া আর পরীক্ষা করা যায়');
  await dbm.refreshCache();
  ok(dbm.setting('mconnex_password_enc') && !dbm.setting('mconnex_password_enc').includes('hot-pass') && !dbm.setting('mconnex_token_enc').includes('tok1') && hotline.enabled(), 'mConnex এর পাসওয়ার্ড আর টোকেন এনক্রিপ্ট করে রাখা');
  let pr = await hotline.pollOnce();
  ok(pr.seen === 7 && pr.added === 7 && pr.missed === 5 && logins === 1, 'mConnex থেকে কল এনে ডেটাবেসে জমা হয় (আগের লগইনের টোকেন দিয়েই)');
  const mc = async (caller) => one("SELECT * FROM missed_calls WHERE caller = ? ORDER BY id DESC", caller);
  ok((await one('SELECT caller FROM mconnex_calls WHERE linked_id = ?', 'a1')).caller === '01711222333' && (await one('SELECT COUNT(*) c FROM mconnex_calls')).c === 7, 'নাম্বার এক রূপে জমা হয়');
  let m1 = await mc('01711222333');
  ok(m1.status === 'assigned' && m1.assigned_to === nadiaId && m1.lead_id === leadId, 'লিড আছে এমন নাম্বারের মিসড কল লিডের এজেন্টের কাছেই যায়');
  let m2 = await mc('01555000001');
  ok(m2.status === 'open' && m2.missed_count === 2 && (await one("SELECT COUNT(*) c FROM missed_calls WHERE caller = '01555000001'")).c === 1, 'একই নাম্বারের কয়েকটা মিসড কল মিলে একটাই কাজ');
  ok(!(await mc('01555000002')) && !(await mc('01555000003')) && (await mc('01555000004')).status === 'open', 'পরে হটলাইনে কথা হয়ে গেলে কাজ নিজে থেকে বন্ধ, কথা হওয়া কলে কাজ হয় না');
  pr = await hotline.pollOnce();
  ok(pr.added === 0 && (await one('SELECT COUNT(*) c FROM mconnex_calls')).c === 7 && (await one('SELECT COUNT(*) c FROM missed_calls')).c === 3, 'আবার আনলে একই কল দুইবার জমা হয় না');
  r = await boss.get('/hotline');
  ok(r.status === 200 && r.text.includes('01555000003') && r.text.includes('রহিম মিয়া') && (await karim2.get('/hotline')).status === 403, 'হটলাইনের সব কল মাদার প্যানেলে দেখা যায়, এজেন্ট দেখে না');
  ok((await boss.get('/hotline?st=missed&q=000004')).text.includes('01555000004') && !(await boss.get('/hotline?st=answered')).text.includes('01555000004'), 'হটলাইনের কলে ফিল্টার কাজ করে');
  r = await boss.get('/missed');
  ok(r.text.includes('01555000001') && r.text.includes('০২ বার'.replace('০২', '২')) && !r.text.includes('01711222333'), 'কাউকে না দেওয়া মিসড কল মাদার প্যানেলে আলাদা ট্যাবে');
  ok((await nadiaC.get('/missed')).text.includes('01711222333') && !(await karim2.get('/missed')).text.includes('01711'), 'এজেন্ট শুধু নিজের মিসড কল দেখে');
  ok((await karim2.post(`/missed/${m2.id}/assign`, { user_id: String(karimId) })).status === 403, 'এজেন্ট মিসড কল ভাগ করতে পারে না');
  await boss.post(`/missed/${m2.id}/assign`, { user_id: String(karimId) });
  r = await karim2.get('/missed');
  ok(r.text.includes('01555') && !r.text.includes('01555000001'), 'দেওয়া মিসড কল এজেন্টের তালিকায় আসে (অনুমতি না থাকলে নাম্বার ঢাকা)');
  await karim2.post('/leads', { name: 'মিসড কলের কাস্টমার', phone: '', from_missed: String(m2.id), status: 'new' });
  ok((await one("SELECT assigned_to FROM leads WHERE phone = '01555000001'")).assigned_to === karimId && !(await karim2.get('/missed')).text.includes('01555000001'), 'নাম্বার না দেখেও এজেন্ট নিজের মিসড কল থেকে লিড বানাতে পারে');
  ok((await karim2.post(`/missed/${m1.id}/done`, { outcome: 'talked' })).status === 403, 'অন্যের মিসড কল শেষ করা যায় না');
  await karim2.post(`/missed/${m2.id}/done`, { outcome: 'no_answer' });
  m2 = await mc('01555000001');
  ok(m2.status === 'done' && m2.outcome === 'ধরেনি' && m2.done_by === karimId, 'এজেন্ট ফলাফল দিয়ে মিসড কল শেষ করতে পারে');
  await boss.post('/missed/distribute', { user_ids: [karimId, nadiaId] });
  ok((await mc('01555000004')).status === 'assigned' && (await one("SELECT COUNT(*) c FROM missed_calls WHERE status = 'open'")).c === 0, 'না দেওয়া মিসড কল এক ক্লিকে এজেন্টদের মধ্যে ভাগ হয়');
  const back = (await boss.json('POST', '/api/calls', { direction: 'out', number: '01711222333' })).data.id;
  await boss.json('PATCH', `/api/calls/${back}`, { event: 'answered' });
  await boss.json('PATCH', `/api/calls/${back}`, { event: 'ended' });
  ok((await mc('01711222333')).status === 'done', 'প্যানেলের ফোন থেকে ফিরতি কলে কথা হলে মিসড কল নিজে থেকে শেষ');
  ok((await nadiaC.get('/')).text.includes('আমাকে দেওয়া মিসড কল'), 'এজেন্টের ড্যাশবোর্ডে মিসড কলের সংখ্যা');
  cdr.push({ linkedId: 'f1', date: tm.now(), caller: '01555000001', called: '09600', status: 'MISSED CALL', answeredDuration: 0, totalDuration: 3 });
  pr = await hotline.pollOnce();
  ok(pr.added === 1 && (await mc('01555000001')).status === 'assigned' && (await mc('01555000001')).assigned_to === karimId, 'শেষ হওয়ার পরে আবার মিসড কল এলে নতুন কাজ হয়, লিডের এজেন্টের নামে');
  cdr.push({ linkedId: 'g1', date: tm.fmt(Date.now() + 60000), caller: '01555000001', called: '09600', status: 'ANSWERED', answeredDuration: 30, totalDuration: 40 });
  await hotline.pollOnce();
  ok((await mc('01555000001')).status === 'answered', 'পরে কাস্টমার নিজে কল করে কথা বললে চালু কাজ নিজে থেকে বন্ধ হয়');
  await boss.post('/settings/mconnex', { mconnex_enabled: '1', mconnex_login: 'hot', mconnex_password: 'wrong', mconnex_base_url: fakeUrl });
  pr = await hotline.pollOnce();
  await dbm.refreshCache();
  ok(pr.error && dbm.setting('mconnex_last_status').includes('লগইন ব্যর্থ') && (await boss.get('/hotline')).text.includes('লগইন ব্যর্থ'), 'mConnex এ ঢুকতে না পারলে কারণটা প্যানেলে দেখায়');
  fake.close();

  console.log('PostgreSQL');
  ok((await boss.get('/users/abc')).status !== 500 && (await boss.get('/users/99999999999999999999')).status !== 500 && (await boss.get('/teams/1e30')).status !== 500, 'ভুল বা অনেক বড় আইডি দিলে এরর পেজ আসে না');
  r = await boss.get('/users?q=' + encodeURIComponent('KARIM'));
  ok(r.text.includes('করিম'), 'খোঁজায় বড়-ছোট হাতের অক্ষর আলাদা ধরা হয় না');
  await dbm.close();
  await dbm.init(tdb.url);
  ok((await dbm.get().one('SELECT COUNT(*) c FROM users')).c > 0 && (await boss.get('/')).status === 200, 'প্যানেল রিস্টার্ট হলে ডেটাবেস আর লগইন দুটোই থাকে');
  ok((await (await fetch(base + '/healthz')).json()).ok === true, 'healthz ডেটাবেসের সংযোগও যাচাই করে');

  console.log('সেশন রিস্টার্টেও থাকে');
  ok((await dbm.get().one('SELECT COUNT(*) c FROM sessions')).c > 0, 'সেশন ডেটাবেসে রাখা');

  server.close();
  await dbm.close();
  await tdb.drop();
  console.log(`\nসব ${pass}টি টেস্ট পাস ✔`);
  process.exit(0);
}

main().catch((e) => {
  console.error('\n✗ টেস্ট ব্যর্থ:', e.message);
  console.error(e.stack);
  process.exit(1);
});
