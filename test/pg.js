// টেস্টের জন্য একটা সাময়িক PostgreSQL ডেটাবেস বানায়, টেস্ট শেষে মুছে ফেলে।
// চালু PostgreSQL লাগবে। ঠিকানা: TEST_DATABASE_URL (না দিলে postgres://postgres:postgres@127.0.0.1:5432/postgres)
const { Client } = require('pg');

async function tempDb() {
  const adminUrl = process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
  const name = `crm_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = async (sql) => {
    const c = new Client({ connectionString: adminUrl });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  try {
    await admin(`CREATE DATABASE ${name}`);
  } catch (e) {
    throw new Error(`টেস্টের জন্য PostgreSQL পাওয়া যায়নি (${e.message})। PostgreSQL চালু করে TEST_DATABASE_URL দিন।`);
  }
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  return { url: u.toString(), drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

module.exports = { tempDb };
