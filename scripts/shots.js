// ডেমো ডাটা দিয়ে প্যানেল চালিয়ে স্ক্রিনশট নেওয়া: node scripts/shots.js <out-dir>
const fs = require('fs');
const os = require('os');
const path = require('path');
const out = path.resolve(process.argv[2] || 'shots');
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-shots-'));
process.env.DATA_DIR = tmp;
process.env.SESSION_SECRET = 'x';
const dbm = require('../src/db');
const auth = require('../src/auth');
const time = require('../src/time');
const { createApp } = require('../src/server');
const { tempDb } = require('../test/pg');

(async () => {
const tdb = await tempDb();
await dbm.init(tdb.url);
const db = dbm.get();
const add = async (username, name, role, team, extra = {}) =>
  db.insert('INSERT INTO users (username, name, password_hash, role, team_id, phone, sip_extension, must_change_password, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,0,?,?)', username, name, auth.hashPassword('demo-pass-1'), role, team, extra.phone || '', extra.ext || '', time.now(), extra.login || null);
const t1 = await db.insert('INSERT INTO teams (name, created_at) VALUES (?, ?)', 'টিম ঢাকা', time.now());
const t2 = await db.insert('INSERT INTO teams (name, created_at) VALUES (?, ?)', 'টিম চট্টগ্রাম', time.now());
await add('superadmin', 'জামিল হোসেন', 'super_admin', null, { login: time.now() });
const a = await add('adnan', 'আদনান করিম', 'admin', null, { login: time.now() });
await add('sumi', 'সুমি আক্তার', 'supervisor', null, { phone: '01711000001' });
await add('mina', 'মিনা রহমান', 'moderator', null);
const l1 = await add('rakib', 'রাকিব হাসান', 'team_leader', t1, { phone: '01711000010', ext: '201', login: time.now() });
const l2 = await add('tania', 'তানিয়া সুলতানা', 'team_leader', t2, { phone: '01711000020', ext: '301' });
await db.run('UPDATE teams SET leader_id = ? WHERE id = ?', l1, t1);
await db.run('UPDATE teams SET leader_id = ? WHERE id = ?', l2, t2);
for (const [i, row] of [['karim', 'করিম উদ্দিন', t1, '202'], ['jahid', 'জাহিদ ইসলাম', t1, '203'], ['nadia', 'নাদিয়া ইসলাম', t1, '204'], ['rumana', 'রুমানা পারভীন', t2, '302'], ['sohel', 'সোহেল রানা', t2, '303'], ['farhan', 'ফারহান আহমেদ', null, '']].entries()) await (([u, n, t, e], i) => add(u, n, 'agent', t, { phone: `0171100010${i}`, ext: e, login: i % 2 ? time.now() : null }))(row, i);
for (const [act, d] of [['ইউজার তৈরি', 'করিম উদ্দিন (karim) — এজেন্ট'], ['টিমে সদস্য যোগ', 'টিম ঢাকা: করিম উদ্দিন, জাহিদ ইসলাম'], ['অনুমতি বদল', 'করিম উদ্দিন: কাস্টমারের পুরো ফোন নাম্বার দেখা: বন্ধ'], ['লগইন', null]]) await dbm.audit({ id: a, name: 'আদনান করিম' }, act, d, '127.0.0.1');

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  async function shoot(user, pages, opts = {}) {
    const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1360, height: 860 }, deviceScaleFactor: 2, colorScheme: opts.dark ? 'dark' : 'light', ...(opts.device || {}) });
    const p = await ctx.newPage();
    await p.goto(`${base}/login`);
    if (opts.loginShot) await p.screenshot({ path: path.join(out, opts.loginShot) });
    await p.fill('input[name=username]', user);
    await p.fill('input[name=password]', 'demo-pass-1');
    await Promise.all([p.waitForNavigation(), p.click('button.btn')]);
    for (const [url, file, full] of pages) {
      await p.goto(base + url);
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(out, file), fullPage: !!full });
    }
    await ctx.close();
  }
  await shoot('superadmin', [['/', '1-mother-dashboard.png'], ['/users', '2-users.png'], [`/users/${(await db.one("SELECT id FROM users WHERE username='karim'")).id}`, '3-agent-permissions.png', true], [`/teams/${t1}`, '4-team.png'], ['/roles', '5-roles.png', true]], { loginShot: '0-login.png' });
  await shoot('superadmin', [['/', '1-mother-dashboard-dark.png']], { dark: true });
  await shoot('rakib', [['/', '6-team-leader-panel.png']]);
  await shoot('karim', [['/', '7-agent-panel.png']], { viewport: { width: 390, height: 844 } });
  await browser.close();
  server.close();
  await dbm.close();
  await tdb.drop();
  console.log('saved to', out);
})();
