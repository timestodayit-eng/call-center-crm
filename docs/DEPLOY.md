# লাইভ সার্ভারে বসানো

এই প্যানেল একটা Node.js অ্যাপ, PostgreSQL ডেটাবেস নিয়ে চলে। নিচের ধাপগুলো Ubuntu VPS এর জন্য।

## যা লাগবে

- Node.js 22 বা তার বেশি, আর PM2 (`npm i -g pm2`)
- PostgreSQL 14 বা তার বেশি
- প্যানেলের জন্য একটা ডোমেইন বা সাবডোমেইন (যেমন `crm.example.com`), HTTPS সহ।
  HTTPS ছাড়া ব্রাউজার মাইক্রোফোন দেয় না, তাই প্যানেলের ফোন চলবে না।
- সার্ভার থেকে `mconnex.ebsbd.com` এ যাওয়ার অনুমতি (বাইরের দিকে HTTPS)

## ১. PostgreSQL

```bash
sudo apt install -y postgresql
sudo -u postgres psql -c "CREATE USER crm WITH PASSWORD 'একটা-শক্ত-পাসওয়ার্ড'"
sudo -u postgres psql -c "CREATE DATABASE crm OWNER crm"
# নাম বা নাম্বারের অংশ দিয়ে দ্রুত খোঁজার জন্য (না দিলেও প্যানেল চলবে, শুধু খোঁজা ধীর হবে)
sudo -u postgres psql -d crm -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"
```

PostgreSQL শুধু সার্ভারের ভেতর থেকে (`127.0.0.1`) খোলা থাকুক, বাইরে থেকে না।

## ২. কোড আর সেটিংস

```bash
git clone https://github.com/timestodayit-eng/call-center-crm.git
cd call-center-crm
npm ci --omit=dev
cp .env.example .env
```

`.env` এ যা বদলাতে হবে:

| নাম | কী দেবেন |
|---|---|
| `DATABASE_URL` | `postgres://crm:পাসওয়ার্ড@127.0.0.1:5432/crm` |
| `INITIAL_ADMIN_USER`, `INITIAL_ADMIN_PASSWORD` | প্রথম সুপার অ্যাডমিন (প্রথম লগইনে পাসওয়ার্ড বদলাতে হবে) |
| `PORT` | যে পোর্ট খালি আছে (ডিফল্ট 3200) |
| `COOKIE_SECURE` | `true` |

SIP, মাদার নাম্বার আর mConnex এর সব সেটিংস প্যানেলের "সেটিংস" পেজ থেকে দেওয়া হয়, `.env` এ না।

## ৩. চালু করা

```bash
pm2 start ecosystem.config.js
pm2 save
curl http://127.0.0.1:3200/healthz   # {"ok":true} আসা উচিত
```

ডেটাবেসের টেবিল প্রথমবার চালু হওয়ার সময় নিজে থেকে তৈরি হয়। একটাই ইনস্ট্যান্স চালান।

## ৪. ডোমেইন আর HTTPS

রিভার্স প্রক্সি (Caddy বা Nginx) থেকে ডোমেইনটা `127.0.0.1:3200` এ পাঠান। Caddy হলে:

```
crm.example.com {
    reverse_proxy 127.0.0.1:3200
}
```

Caddy যদি Docker কনটেইনারে চলে, তাহলে `127.0.0.1` এর জায়গায় হোস্টের ঠিকানা লাগবে
(সার্ভারের অন্য প্যানেলগুলো যেভাবে যুক্ত, ঠিক সেভাবেই), আর `.env` এ `HOST` সেই অনুযায়ী দিতে হবে।

## ৫. প্রথমবার ঢুকে যা করবেন

1. `.env` এর ইউজারনেম-পাসওয়ার্ড দিয়ে লগইন করে নতুন পাসওয়ার্ড দিন
2. সেটিংস → mConnex: লগইন নাম আর পাসওয়ার্ড দিয়ে "সেভ করে সংযোগ পরীক্ষা করুন"
3. সেটিংস → SIP সার্ভার আর মাদার নাম্বার
4. ইউজার ও এজেন্ট: এজেন্ট বানান, প্রত্যেকের SIP নাম্বার ও পাসওয়ার্ড দিন, টিমে ভাগ করুন

## ব্যাকআপ

দুটো জিনিস একসাথে ব্যাকআপে রাখুন, একটা ছাড়া অন্যটা অসম্পূর্ণ:

- ডেটাবেস: `pg_dump -U crm -h 127.0.0.1 crm | gzip > crm-$(date +%F).sql.gz` (প্রতিদিন)
- `data/secret.key`: SIP আর mConnex এর পাসওয়ার্ড খোলার চাবি। হারালে পাসওয়ার্ডগুলো আবার দিতে হবে।

## আপডেট

```bash
git pull && npm ci --omit=dev && pm2 restart call-center-crm
```
