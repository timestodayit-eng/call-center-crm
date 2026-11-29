// প্যানেলের ফোনের আসল ব্রাউজার টেস্ট: দুই এজেন্ট দুই ব্রাউজারে, নকল SIP সার্ভারের মাধ্যমে একে অপরকে কল দেয়।
// চালান: npm run test:phone   (Playwright আর Chromium লাগবে)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.log('Playwright নেই — ফোনের ব্রাউজার টেস্ট বাদ');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-phone-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const auth = require('../src/auth');
const secret = require('../src/secret');
const time = require('../src/time');
const { createApp } = require('../src/server');
const { startFakeSip } = require('./fake-sip');
const { tempDb } = require('./pg');

let pass = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  pass++;
  console.log('  ✓', msg);
};

async function main() {
  const sip = await startFakeSip();
  const tdb = await tempDb();
  await dbm.init(tdb.url);
  const db = dbm.get();
  const add = async (username, name, role, sipUser, sipPass) =>
    (await db.run('INSERT INTO users (username, name, password_hash, role, sip_extension, sip_password_enc, must_change_password, created_at) VALUES (?,?,?,?,?,?,0,?)', username, name, auth.hashPassword('pass-1234'), role, sipUser || '', sipPass ? secret.encrypt(sipPass) : '', time.now()));
  await add('boss', 'বস', 'super_admin');
  await add('a1', 'এজেন্ট এক', 'agent', '101', 'p101');
  await add('a2', 'এজেন্ট দুই', 'agent', '102', 'p102');
  await add('a3', 'এজেন্ট তিন', 'agent', '103', 'wrong');
  await add('a4', 'এজেন্ট চার', 'agent');
  await dbm.setSetting('sip_wss_url', sip.url);
  await dbm.setSetting('sip_domain', 'test.local');
  await dbm.setSetting('mother_sip_user', '900');
  await dbm.setSetting('mother_sip_password_enc', secret.encrypt('p900'));
  sip.authFail.add('103');

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  async function agent(username) {
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log(`   [${username} page error]`, e.message));
    await page.goto(`${base}/login`);
    await page.fill('input[name=username]', username);
    await page.fill('input[name=password]', 'pass-1234');
    await Promise.all([page.waitForURL(`${base}/`), page.click('button.btn')]);
    await page.click('.ph-fab');
    return page;
  }
  const stateOf = (p) => p.locator('.ph-state').innerText();
  const waitState = (p, re) => p.waitForFunction((src) => new RegExp(src).test(document.querySelector('.ph-state').textContent), re.source, { timeout: 10000 });
  const waitStatus = (p, text) => p.waitForFunction((t) => document.querySelector('.ph-status').textContent.includes(t), text, { timeout: 10000 });

  console.log('রেজিস্টার');
  const p1 = await agent('a1');
  const p2 = await agent('a2');
  await waitState(p1, /চালু/);
  await waitState(p2, /চালু/);
  ok((await stateOf(p1)).includes('১০১') && sip.registered.has('101') && sip.registered.has('102'), 'দুই এজেন্টের ফোন নিজের SIP নাম্বারে চালু');
  const p3 = await agent('a3');
  await waitState(p3, /রেজিস্টার হয়নি/);
  ok(true, 'ভুল SIP পাসওয়ার্ডে "রেজিস্টার হয়নি" দেখায়');
  const p4 = await agent('a4');
  await p4.waitForSelector('.ph-msg:not([hidden])');
  ok((await p4.locator('.ph-msg').innerText()).includes('SIP নাম্বার বা পাসওয়ার্ড'), 'SIP সেট না থাকলে কী করতে হবে বলে দেয়');
  const pb = await agent('boss');
  await waitState(pb, /মাদার নাম্বার/);
  ok(sip.registered.has('900'), 'নিজের SIP না থাকা সুপার অ্যাডমিনের ফোন মাদার নাম্বারে চালু');

  console.log('কল দেওয়া ও ধরা');
  for (const k of ['1', '0', '2']) await p1.click(`.ph-dial [data-key="${k}"]`);
  ok((await p1.inputValue('.ph-number')) === '102', 'ডায়ালার প্যাড দিয়ে নাম্বার লেখা যায়');
  await p1.click('.ph-call');
  await p2.waitForSelector('.ph-answer:not([hidden])', { timeout: 10000 });
  ok((await p2.locator('.ph-peer-num').innerText()) === '১০১', 'এজেন্ট দুইয়ের ফোনে কল আসে, কে কল দিচ্ছে দেখায়');
  await waitStatus(p1, 'রিং হচ্ছে');
  ok(true, 'এজেন্ট একের ফোনে "রিং হচ্ছে"');
  await p2.click('.ph-answer');
  await waitStatus(p1, 'কথা চলছে');
  await waitStatus(p2, 'কথা চলছে');
  ok(true, 'কল ধরার পর দুই দিকেই "কথা চলছে"');
  await p1.waitForTimeout(2300);
  ok((await p1.locator('.ph-timer').innerText()) !== '০০:০০', 'কল টাইমার চলে');
  const audio = await p2.evaluate(() => !!document.querySelector('.ph-remote').srcObject);
  ok(audio, 'অন্য পাশের আওয়াজ ব্রাউজারে আসে (WebRTC)');

  await p1.click('[data-act=mute]');
  ok((await p1.locator('[data-act=mute]').getAttribute('class')).includes('on'), 'মিউট কাজ করে');
  await p1.click('[data-act=mute]');
  await p1.click('[data-act=hold]');
  await waitStatus(p1, 'হোল্ডে');
  ok(true, 'হোল্ড কাজ করে');
  await p1.click('[data-act=hold]');
  await waitStatus(p1, 'কথা চলছে');
  ok(true, 'হোল্ড থেকে ফেরা যায়');
  await p1.click('[data-act=keypad]');
  await p1.click('.ph-dtmf [data-dtmf="5"]');
  await p1.waitForTimeout(400);
  ok(sip.log.some((l) => l.method === 'INFO' && l.from === '101'), 'কল চলাকালীন কী চাপলে (IVR) সার্ভারে যায়');

  console.log('কল চলাকালীন অন্য পেজে যাওয়া');
  await p1.click('.sidebar a[href="/calls"]');
  await p1.waitForSelector('h1:has-text("আমার কল")');
  ok((await p1.evaluate(() => window.CRMPhone.busy())) && (await p1.locator('.ph-status').innerText()) === 'কথা চলছে', 'পেজ বদলালেও কল কাটে না');
  await p1.click('.sidebar a[href="/profile"]');
  await p1.waitForSelector('h1:has-text("আমার প্রোফাইল")');
  ok(await p1.evaluate(() => window.CRMPhone.busy()), 'ফর্মের পেজেও কল চালু থাকে');

  await p1.click('.ph-hangup');
  await p2.waitForFunction(() => !window.CRMPhone.busy(), null, { timeout: 10000 });
  ok(true, 'একজন কাটলে দুই দিকেই কল শেষ');
  await p1.waitForTimeout(1800);
  const calls = (await db.all('SELECT c.*, u.username FROM call_log c JOIN users u ON u.id = c.user_id ORDER BY c.id'));
  const out1 = calls.find((c) => c.username === 'a1');
  const in2 = calls.find((c) => c.username === 'a2');
  ok(out1 && out1.direction === 'out' && out1.number === '102' && out1.status === 'answered' && out1.duration >= 2, 'এজেন্ট একের যাওয়া কল "কথা হয়েছে" আর সময়সহ জমা');
  ok(in2 && in2.direction === 'in' && in2.number === '101' && in2.status === 'answered', 'এজেন্ট দুইয়ের আসা কলও জমা');
  await p1.waitForSelector('.ph-dial:not([hidden])');
  await p1.waitForFunction(() => document.querySelector('.ph-recent').textContent.includes('১০২'));
  ok(true, 'সাম্প্রতিক কলের তালিকায় দেখায়');

  console.log('না ধরা, ভুল নাম্বার, এক ক্লিকে কল');
  await p1.fill('.ph-number', '555');
  await p1.click('.ph-call');
  await waitStatus(p1, 'পাওয়া যায়নি');
  ok(true, 'নাম্বার না থাকলে বলে দেয়');
  await p1.waitForSelector('.ph-dial:not([hidden])');
  await p1.fill('.ph-number', '102');
  await p1.click('.ph-call');
  await p2.waitForSelector('.ph-answer:not([hidden])', { timeout: 10000 });
  await p2.click('.ph-hangup');
  await p1.waitForFunction(() => !window.CRMPhone.busy(), null, { timeout: 10000 });
  await p1.waitForTimeout(1800);
  const last2 = (await db.one("SELECT c.status FROM call_log c JOIN users u ON u.id = c.user_id WHERE u.username = 'a2' ORDER BY c.id DESC"));
  ok(last2.status === 'rejected', 'কল না ধরে কেটে দিলে "কেটে দিয়েছে" জমা');
  await p1.goto(`${base}/calls`);
  await p1.waitForSelector('.call-btn');
  await p1.click('.ph-fab');
  await waitState(p1, /চালু/);
  await p1.locator('.call-btn[data-call="102"]').first().click();
  await p2.waitForSelector('.ph-answer:not([hidden])', { timeout: 10000 });
  ok(true, 'কলের তালিকার "আবার কল" বোতামে এক ক্লিকে কল যায়');
  await p2.click('.ph-answer');
  await waitStatus(p1, 'কথা চলছে');
  await p2.click('.ph-hangup');
  await p1.waitForFunction(() => !window.CRMPhone.busy(), null, { timeout: 10000 });

  await browser.close();
  server.close();
  await sip.close();
  await dbm.close();
  await tdb.drop();
  console.log(`\nফোনের সব ${pass}টি টেস্ট পাস ✔`);
  process.exit(0);
}

main().catch((e) => {
  console.error('\n✗ ফোনের টেস্ট ব্যর্থ:', e.message);
  process.exit(1);
});
