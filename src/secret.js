// SIP পাসওয়ার্ডের মতো গোপন জিনিস ডেটাবেসে এনক্রিপ্ট করে রাখা (AES-256-GCM)।
// চাবি: .env এ APP_SECRET থাকলে সেটা, না থাকলে প্রথমবার চালুর সময় data/secret.key ফাইলে নিজে থেকে তৈরি হয়।
// .env এ কিছু লিখতে হয় না। শুধু এই ফাইলটা হারালে বা বদলালে রাখা পাসওয়ার্ডগুলো আবার দিতে হবে — ব্যাকআপে রাখুন।
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let cached = null;

function keyFile() {
  const dbPath = process.env.DB_PATH || './data/crm.db';
  const dir = dbPath === ':memory:' ? './data' : path.dirname(path.resolve(dbPath));
  return path.join(dir, 'secret.key');
}

function key() {
  if (cached) return cached;
  let s = process.env.APP_SECRET;
  if (!s) {
    const file = keyFile();
    try {
      s = fs.readFileSync(file, 'utf8').trim();
    } catch {
      s = '';
    }
    if (!s) {
      s = crypto.randomBytes(32).toString('hex');
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${s}\n`, { mode: 0o600, flag: 'wx' });
      } catch {
        try {
          s = fs.readFileSync(file, 'utf8').trim(); // অন্য কেউ একই সময়ে বানিয়ে ফেললে সেটাই
        } catch {
          return null;
        }
      }
    }
  }
  cached = crypto.createHash('sha256').update(`crm-secret:${s}`).digest();
  return cached;
}

function available() {
  return !!key();
}

function encrypt(text) {
  const k = key();
  if (!k) throw new Error('গোপন চাবি পাওয়া যায়নি (data/secret.key)');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

function decrypt(blob) {
  const k = key();
  if (!k || !blob) return '';
  const [v, iv, tag, data] = String(blob).split(':');
  if (v !== 'v1') return '';
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// সেশনের মতো অন্য কাজের জন্য একই চাবি থেকে আলাদা গোপন লেখা
function derived(label) {
  const k = key();
  return k ? crypto.createHmac('sha256', k).update(label).digest('hex') : null;
}

module.exports = { available, encrypt, decrypt, derived };
