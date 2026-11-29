// mConnex (Banglalink হটলাইন) প্যানেলের ভেতরের API — ব্রাউজার যে রিকোয়েস্ট পাঠায়, ঠিক সেগুলোই।
// লগইন নাম আর পাসওয়ার্ড প্যানেলের সেটিংস থেকে আসে (.env লাগে না), পাসওয়ার্ড আর টোকেন এনক্রিপ্ট করে রাখা হয়।
const { Agent, fetch } = require('undici');
const dbm = require('./db');
const secret = require('./secret');

const DEFAULT_BASE = 'https://mconnex.ebsbd.com/blmconnexapi/api/v1';
const baseUrl = () => (dbm.setting('mconnex_base_url') || DEFAULT_BASE).replace(/\/+$/, '');

function headers() {
  let origin = 'https://mconnex.ebsbd.com';
  try {
    origin = new URL(baseUrl()).origin;
  } catch {
    /* ভুল ঠিকানা হলে ডিফল্ট */
  }
  return { Accept: 'application/json;charset=UTF-8', 'Content-Type': 'application/json;charset=UTF-8', Origin: origin, Referer: `${origin}/` };
}

class AuthError extends Error {}

// mConnex অনেক ধীর (কয়েক মিনিটও লাগে)। সাধারণ fetch ৫ মিনিটে নিজে থেকে কেটে দেয়,
// তাই সেই সীমা তুলে দিয়ে শুধু নিজেদের সময়সীমা রাখা হয়েছে।
const agent = new Agent({ headersTimeout: 0, bodyTimeout: 0, connect: { timeout: 30000 }, keepAliveTimeout: 10000 });
const timeoutMs = () => Math.max(1, Math.min(30, Number(dbm.setting('mconnex_timeout_minutes')) || 10)) * 60 * 1000;

async function request(url, options, step) {
  const limit = timeoutMs();
  let res;
  let text;
  try {
    res = await fetch(url, { ...options, dispatcher: agent, signal: AbortSignal.timeout(limit) });
    text = await res.text();
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error(`${step}: ${Math.round(limit / 60000)} মিনিটেও mConnex উত্তর দেয়নি`);
    const code = (e.cause && e.cause.code) || e.code || e.message;
    throw new Error(`${step}: mConnex এ পৌঁছানো যায়নি (${code}) — কয়েক মিনিট পরে নিজে আবার চেষ্টা করবে`);
  }
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* JSON না হলে নিচে ধরা পড়বে */
  }
  if (res.status === 401 || res.status === 403) throw new AuthError(`mConnex ${res.status}`);
  if (!res.ok) {
    const plain = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(`${step}: mConnex HTTP ${res.status}${plain ? ` — ${plain}` : ''}`);
  }
  if (!body) throw new Error(`${step}: mConnex থেকে অপ্রত্যাশিত উত্তর`);
  return body;
}

async function login() {
  const loginName = dbm.setting('mconnex_login');
  const password = secret.decrypt(dbm.setting('mconnex_password_enc'));
  if (!loginName || !password) throw new Error('mConnex এর লগইন নাম বা পাসওয়ার্ড সেটিংসে দেওয়া নেই');
  const body = await request(`${baseUrl()}/user/login`, { method: 'POST', headers: headers(), body: JSON.stringify({ loginName, password }) }, 'লগইন').catch((e) => {
    if (e instanceof AuthError) throw new Error('mConnex লগইন ব্যর্থ — নাম বা পাসওয়ার্ড ভুল');
    throw e;
  });
  if (!body.success || !body.token) throw new Error(`mConnex লগইন ব্যর্থ: ${String(body.message || 'টোকেন পাওয়া যায়নি').slice(0, 120)}`);
  await dbm.setSetting('mconnex_token_enc', secret.encrypt(String(body.token)));
  return { token: String(body.token), user: body.user || {} };
}

function reportUrl({ page, limit, startDate, endDate }) {
  const q = new URLSearchParams({ page, limit, reportType: 'incoming_call_history', startDate, endDate, search: '' });
  return `${baseUrl()}/company/user-report?${q}`;
}

async function fetchPage(params) {
  let token = secret.decrypt(dbm.setting('mconnex_token_enc'));
  if (!token) ({ token } = await login());
  const doFetch = () => request(reportUrl(params), { headers: { ...headers(), Authorization: `Bearer ${token}` } }, `কল রিপোর্ট (পেজ ${params.page})`);
  let body;
  try {
    body = await doFetch();
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
    ({ token } = await login()); // টোকেনের মেয়াদ শেষ — আবার লগইন করে একবার চেষ্টা
    body = await doFetch();
  }
  if (body.success === false) {
    const msg = String(body.message || '');
    if (!/unauth|token|login/i.test(msg)) throw new Error(`mConnex রিপোর্ট ব্যর্থ: ${msg.slice(0, 120)}`);
    ({ token } = await login());
    body = await doFetch();
  }
  return { rows: Array.isArray(body.cdr) ? body.cdr : [], total: Number(body.total) || 0 };
}

// নির্দিষ্ট সময়ের মধ্যের সব কল (সব পেজ মিলিয়ে)
async function fetchCalls(startDate, endDate) {
  const limit = 200;
  const all = [];
  let total = Infinity;
  for (let page = 1; page <= 100 && all.length < total; page++) {
    const { rows, total: t } = await fetchPage({ page, limit, startDate, endDate });
    total = t || Infinity;
    all.push(...rows);
    if (rows.length < limit) break;
  }
  return all;
}

module.exports = { login, fetchCalls, DEFAULT_BASE };
