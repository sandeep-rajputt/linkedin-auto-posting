require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const path = require('path');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { pool, initDb } = require('./db');
const {
  getAuthUrl,
  exchangeCodeForToken,
  getUserInfo,
  publishPost,
} = require('./linkedin');
const {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  getSessionUser,
  requireAuth,
} = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// App Auth: Check if one-time setup is needed or user is logged in
app.get('/api/auth/status', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM app_users');
    const setupRequired = rows[0].count === 0;
    const sessionUser = getSessionUser(req);
    res.json({
      setupRequired,
      authenticated: !setupRequired && Boolean(sessionUser),
      username: sessionUser?.username || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// App Auth: One-time account creation (permanently disabled once 1 user exists)
app.post('/api/auth/setup', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !username.trim() || !password || password.length < 6) {
    return res.status(400).json({ error: 'Username and password (min 6 chars) are required.' });
  }

  try {
    const { rows: existing } = await pool.query('SELECT COUNT(*)::int AS count FROM app_users');
    if (existing[0].count > 0) {
      return res.status(403).json({ error: 'Setup already completed. No new accounts allowed.' });
    }

    const passwordHash = hashPassword(password);
    const { rows } = await pool.query(
      'INSERT INTO app_users (username, password_hash) VALUES ($1, $2) RETURNING id, username',
      [username.trim(), passwordHash]
    );

    setSessionCookie(res, rows[0]);
    res.status(201).json({ ok: true, username: rows[0].username });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// App Auth: Login
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  try {
    const { rows } = await pool.query(
      'SELECT id, username, password_hash FROM app_users WHERE username = $1',
      [username.trim()]
    );
    if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    setSessionCookie(res, rows[0]);
    res.json({ ok: true, username: rows[0].username });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// App Auth: Logout
app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// OAuth: Start LinkedIn login
app.get('/auth/linkedin', requireAuth, (req, res) => {
  res.redirect(getAuthUrl());
});

// OAuth: Callback from LinkedIn
app.get('/auth/linkedin/callback', requireAuth, async (req, res) => {
  const { code, error, error_description } = req.query;
  if (error) {
    return res.redirect(`/?error=${encodeURIComponent(error_description || error)}`);
  }
  if (!code) {
    return res.redirect('/?error=Missing+authorization+code');
  }

  try {
    const tokenData = await exchangeCodeForToken(code);
    const accessToken = tokenData.access_token;
    const expiresIn = tokenData.expires_in || 5184000; // 60 days default
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    const userInfo = await getUserInfo(accessToken);
    const authorUrn = `urn:li:person:${userInfo.sub}`;

    await pool.query(
      `INSERT INTO linkedin_accounts (author_urn, name, email, picture, access_token, expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (author_urn)
       DO UPDATE SET
         name = EXCLUDED.name,
         email = EXCLUDED.email,
         picture = EXCLUDED.picture,
         access_token = EXCLUDED.access_token,
         expires_at = EXCLUDED.expires_at,
         updated_at = NOW()`,
      [
        authorUrn,
        userInfo.name || 'LinkedIn User',
        userInfo.email || null,
        userInfo.picture || null,
        accessToken,
        expiresAt,
      ]
    );

    res.redirect('/?connected=true');
  } catch (err) {
    console.error('OAuth callback error:', err.response?.data || err.message);
    res.redirect(`/?error=${encodeURIComponent('Failed to connect LinkedIn account')}`);
  }
});

// Get connected LinkedIn account
app.get('/api/account', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT author_urn, name, email, picture, expires_at, updated_at
       FROM linkedin_accounts
       ORDER BY updated_at DESC
       LIMIT 1`
    );
    if (rows.length === 0) {
      return res.json({ connected: false });
    }
    const account = rows[0];
    res.json({
      connected: true,
      ...account,
      is_expired: new Date(account.expires_at) <= new Date(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Disconnect account
app.post('/api/account/disconnect', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM linkedin_accounts');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload image to Cloudinary
app.post('/api/upload', requireAuth, upload.single('image'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image file provided.' });
  }
  if (!process.env.CLOUDINARY_CLOUD_NAME || process.env.CLOUDINARY_CLOUD_NAME === 'your_cloud_name') {
    return res.status(500).json({ error: 'CLOUDINARY_CLOUD_NAME is not configured.' });
  }

  const stream = cloudinary.uploader.upload_stream(
    { folder: 'linkedin-auto-posting' },
    (err, result) => {
      if (err) {
        console.error('Cloudinary upload error:', err.message);
        return res.status(500).json({ error: 'Failed to upload image to Cloudinary.' });
      }
      res.json({ imageUrl: result.secure_url });
    }
  );
  stream.end(req.file.buffer);
});

// List posts
app.get('/api/posts', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM scheduled_posts ORDER BY scheduled_at DESC`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create or immediately publish a post
app.post('/api/posts', requireAuth, async (req, res) => {
  const { commentary, scheduledAt, visibility = 'PUBLIC', postNow = false, imageUrl = null } = req.body;

  if (!commentary || !commentary.trim()) {
    return res.status(400).json({ error: 'Post commentary is required.' });
  }

  try {
    const { rows: accounts } = await pool.query(
      `SELECT author_urn, access_token, expires_at
       FROM linkedin_accounts
       ORDER BY updated_at DESC
       LIMIT 1`
    );

    if (accounts.length === 0) {
      return res.status(400).json({ error: 'Please connect your LinkedIn account first.' });
    }

    const account = accounts[0];
    if (new Date(account.expires_at) <= new Date()) {
      return res.status(400).json({ error: 'LinkedIn access token has expired. Please reconnect.' });
    }

    if (postNow) {
      const linkedinPostId = await publishPost({
        accessToken: account.access_token,
        authorUrn: account.author_urn,
        commentary: commentary.trim(),
        visibility,
        imageUrl,
      });

      const { rows } = await pool.query(
        `INSERT INTO scheduled_posts (author_urn, commentary, visibility, scheduled_at, status, linkedin_post_id, published_at, image_url)
         VALUES ($1, $2, $3, NOW(), 'published', $4, NOW(), $5)
         RETURNING *`,
        [account.author_urn, commentary.trim(), visibility, linkedinPostId, imageUrl]
      );
      return res.status(201).json(rows[0]);
    }

    if (!scheduledAt) {
      return res.status(400).json({ error: 'scheduledAt is required when not posting immediately.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO scheduled_posts (author_urn, commentary, visibility, scheduled_at, status, image_url)
       VALUES ($1, $2, $3, $4, 'scheduled', $5)
       RETURNING *`,
      [account.author_urn, commentary.trim(), visibility, new Date(scheduledAt), imageUrl]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Create post error:', err.response?.data || err.message);
    res.status(500).json({
      error: err.response?.data?.message || err.message || 'Failed to create post',
    });
  }
});

// Delete a post
app.delete('/api/posts/:id', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM scheduled_posts WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Background scheduler: runs every minute
async function processScheduledPosts() {
  try {
    const { rows: duePosts } = await pool.query(
      `SELECT sp.*, la.access_token
       FROM scheduled_posts sp
       JOIN linkedin_accounts la ON sp.author_urn = la.author_urn
       WHERE sp.status = 'scheduled' AND sp.scheduled_at <= NOW()
       ORDER BY sp.scheduled_at ASC`
    );

    for (const post of duePosts) {
      try {
        const linkedinPostId = await publishPost({
          accessToken: post.access_token,
          authorUrn: post.author_urn,
          commentary: post.commentary,
          visibility: post.visibility,
          imageUrl: post.image_url,
        });

        await pool.query(
          `UPDATE scheduled_posts
           SET status = 'published', linkedin_post_id = $1, published_at = NOW(), error_message = NULL
           WHERE id = $2`,
          [linkedinPostId, post.id]
        );
        console.log(`Published scheduled post #${post.id} (${linkedinPostId})`);
      } catch (err) {
        const errMsg = err.response?.data?.message || err.message;
        await pool.query(
          `UPDATE scheduled_posts
           SET status = 'failed', error_message = $1
           WHERE id = $2`,
          [errMsg, post.id]
        );
        console.error(`Failed to publish post #${post.id}:`, errMsg);
      }
    }
  } catch (err) {
    console.error('Scheduler error:', err.message);
  }
}

initDb()
  .then(() => {
    console.log('Database initialized');
    cron.schedule('* * * * *', processScheduledPosts, { timezone: 'Asia/Kolkata' });
    app.listen(PORT, () => {
      console.log(`LinkedIn Auto-Poster running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });
