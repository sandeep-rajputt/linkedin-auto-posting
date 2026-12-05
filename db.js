const dns = require('dns');
const { Pool } = require('pg');

dns.setDefaultResultOrder('ipv4first');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS linkedin_accounts (
      id SERIAL PRIMARY KEY,
      author_urn TEXT UNIQUE NOT NULL,
      name TEXT,
      email TEXT,
      picture TEXT,
      access_token TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS scheduled_posts (
      id SERIAL PRIMARY KEY,
      author_urn TEXT NOT NULL,
      commentary TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'PUBLIC',
      scheduled_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      linkedin_post_id TEXT,
      error_message TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );
  `);

  await pool.query(`
    ALTER TABLE scheduled_posts
    ADD COLUMN IF NOT EXISTS image_url TEXT;
  `);
}

module.exports = { pool, initDb };
