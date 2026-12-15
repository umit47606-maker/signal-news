/**
 * Signal News Backend
 * ------------------
 * Real API for the Instagram-style news site.
 * Uses simple JSON file storage (easy to run anywhere).
 * Later you can swap the storage layer for SQLite / Postgres.
 *
 * Features:
 * - Admin login (JWT + hashed password)
 * - Create / list / delete posts
 * - Follow system (unique token per visitor)
 * - Notifications created for all followers when a post is published
 */

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
// In production the admin password must come from ADMIN_PASSWORD (never a built-in default).
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (IS_PROD ? null : 'signal2026');

if (IS_PROD && (!process.env.ADMIN_PASSWORD || !process.env.JWT_SECRET)) {
  console.error('ADMIN_PASSWORD and JWT_SECRET must be set in production.');
  process.exit(1);
}

// ---------- Simple JSON database ----------
// Point DATA_DIR at a mounted volume so posts survive redeploys.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = {
      admins: [],
      posts: [],
      followers: [],
      notifications: []
    };
    // Seed default admin
    const hash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
    initial.admins.push({
      id: uuidv4(),
      username: ADMIN_USERNAME,
      password_hash: hash
    });
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    console.log(`Admin user created: ${ADMIN_USERNAME}`);
    return initial;
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

let db = loadDb();

// Keep the admin login in sync with ADMIN_USERNAME / ADMIN_PASSWORD
(function syncAdmin() {
  if (!process.env.ADMIN_PASSWORD) return;
  let admin = db.admins[0];
  if (!admin) { admin = { id: uuidv4() }; db.admins.push(admin); }
  if (admin.username !== ADMIN_USERNAME || !bcrypt.compareSync(ADMIN_PASSWORD, admin.password_hash || '')) {
    admin.username = ADMIN_USERNAME;
    admin.password_hash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
    saveDb(db);
  }
})();

// ---------- Middleware ----------
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// Serve frontend
app.use(express.static(path.join(__dirname, '../frontend')));

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const token = auth.slice(7);
    const payload = jwt.verify(token, JWT_SECRET);
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// ---------- Auth ----------
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  const admin = db.admins.find(a => a.username === username);
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = jwt.sign(
    { id: admin.id, username: admin.username },
    JWT_SECRET,
    { expiresIn: '7d' }
  );

  res.json({ token, username: admin.username });
});

// ---------- Posts ----------
app.get('/api/posts', (req, res) => {
  const posts = [...db.posts].sort((a, b) => b.created_at - a.created_at);
  res.json(posts);
});

app.post('/api/posts', requireAdmin, (req, res) => {
  const { caption, imageUrl } = req.body;
  if (!caption || !caption.trim()) {
    return res.status(400).json({ error: 'Caption is required' });
  }

  const post = {
    id: uuidv4(),
    caption: caption.trim(),
    image_url: imageUrl || null,
    likes: Math.floor(Math.random() * 300) + 40,
    created_at: Date.now()
  };

  db.posts.push(post);

  // Create notifications for every current follower
  const message = `New post: ${post.caption.substring(0, 80)}${post.caption.length > 80 ? '…' : ''}`;
  for (const f of db.followers) {
    db.notifications.push({
      id: uuidv4(),
      follower_token: f.follower_token,
      post_id: post.id,
      message,
      read: 0,
      created_at: post.created_at
    });
  }

  saveDb(db);
  res.status(201).json(post);
});

app.delete('/api/posts/:id', requireAdmin, (req, res) => {
  const before = db.posts.length;
  db.posts = db.posts.filter(p => p.id !== req.params.id);
  db.notifications = db.notifications.filter(n => n.post_id !== req.params.id);
  if (db.posts.length === before) {
    return res.status(404).json({ error: 'Post not found' });
  }
  saveDb(db);
  res.json({ success: true });
});

// ---------- Follow ----------
app.post('/api/follow', (req, res) => {
  let { followerToken } = req.body;

  if (!followerToken) {
    followerToken = uuidv4();
  }

  const existing = db.followers.find(f => f.follower_token === followerToken);
  if (existing) {
    return res.json({ followerToken, alreadyFollowing: true });
  }

  db.followers.push({
    id: uuidv4(),
    follower_token: followerToken,
    created_at: Date.now()
  });
  saveDb(db);

  res.json({ followerToken, alreadyFollowing: false });
});

app.post('/api/unfollow', (req, res) => {
  const { followerToken } = req.body;
  if (!followerToken) {
    return res.status(400).json({ error: 'followerToken required' });
  }
  db.followers = db.followers.filter(f => f.follower_token !== followerToken);
  db.notifications = db.notifications.filter(n => n.follower_token !== followerToken);
  saveDb(db);
  res.json({ success: true });
});

app.get('/api/follow/status', (req, res) => {
  const token = req.query.token;
  if (!token) return res.json({ following: false });
  const found = db.followers.some(f => f.follower_token === token);
  res.json({ following: found });
});

// ---------- Notifications ----------
app.get('/api/notifications', (req, res) => {
  const token = req.query.token;
  if (!token) return res.json([]);

  const notifs = db.notifications
    .filter(n => n.follower_token === token && n.read === 0)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 20);

  res.json(notifs);
});

app.post('/api/notifications/read', (req, res) => {
  const { followerToken, ids } = req.body;
  if (!followerToken) return res.status(400).json({ error: 'followerToken required' });

  if (Array.isArray(ids) && ids.length > 0) {
    db.notifications.forEach(n => {
      if (n.follower_token === followerToken && ids.includes(n.id)) {
        n.read = 1;
      }
    });
  } else {
    db.notifications.forEach(n => {
      if (n.follower_token === followerToken) n.read = 1;
    });
  }
  saveDb(db);
  res.json({ success: true });
});

// Health
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    time: new Date().toISOString(),
    posts: db.posts.length,
    followers: db.followers.length
  });
});

// Admin lives on its own page, not linked from the public feed
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/admin.html'));
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

app.listen(PORT, () => {
  console.log(`\n🚀 Signal News backend running on http://localhost:${PORT}`);
  console.log(`   Data file: ${DB_FILE}\n`);
});
