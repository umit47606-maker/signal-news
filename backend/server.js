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
const ONESIGNAL_APP_ID = process.env.ONESIGNAL_APP_ID || '';
const ONESIGNAL_API_KEY = process.env.ONESIGNAL_API_KEY || '';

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
// Add push fields without disturbing existing JSON data.
if (!Array.isArray(db.push_campaigns)) db.push_campaigns = [];
if (!Array.isArray(db.followers)) db.followers = [];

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

// Uploaded photos live next to the database (on the volume in production)
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));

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

// ---------- Photo upload (admin only) ----------
function detectImageExt(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  if (buf.length > 12 && buf.slice(0, 3).toString() === 'GIF') return 'gif';
  return null;
}

app.post('/api/upload', requireAdmin,
  express.raw({ type: () => true, limit: '15mb' }),
  (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return res.status(400).json({ error: 'No image received' });
    }
    const ext = detectImageExt(buf);
    if (!ext) {
      return res.status(400).json({ error: 'Only JPG, PNG, WEBP or GIF images are allowed' });
    }
    const name = `${uuidv4()}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    res.status(201).json({ url: `/uploads/${name}` });
  }
);

// ---------- Posts ----------
app.get('/api/push/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ enabled: Boolean(ONESIGNAL_APP_ID), appId: ONESIGNAL_APP_ID || null });
});

function validSubscriptionId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function pushSubscribers() {
  return [...new Set(db.followers.filter(f => f.active !== false && f.push_subscription_id).map(f => f.push_subscription_id))];
}

function validPushInput(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '/';
  if (!title || title.length > 80) return { error: 'Title is required and must be 80 characters or fewer' };
  if (!message || message.length > 240) return { error: 'Message is required and must be 240 characters or fewer' };
  if (url.length > 2048 || !url.startsWith('/') || url.startsWith('//') || /[\r\n]/.test(url)) return { error: 'Link must be a site-relative path' };
  return { title, message, url };
}

async function sendPush(title, message, url, name, subscriptionIds = pushSubscribers()) {
  if (!ONESIGNAL_APP_ID || !ONESIGNAL_API_KEY) throw new Error('OneSignal is not configured. Set ONESIGNAL_APP_ID and ONESIGNAL_API_KEY.');
  if (!subscriptionIds.length) return { id: null, recipients: 0 };
  if (subscriptionIds.length > 20000) throw new Error('This campaign exceeds OneSignal’s 20,000-subscription request limit.');
  const response = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST',
    headers: { Authorization: `Key ${ONESIGNAL_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: ONESIGNAL_APP_ID, include_subscription_ids: subscriptionIds, headings: { en: title }, contents: { en: message }, url, name })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.errors) {
    const errors = result.errors;
    const invalidIds = errors && !Array.isArray(errors) && (errors.invalid_subscription_ids || errors.invalid_player_ids);
    if (Array.isArray(invalidIds) && invalidIds.length) {
      const invalid = new Set(invalidIds);
      db.followers = db.followers.map(f => invalid.has(f.push_subscription_id) ? { ...f, push_subscription_id: null, updated_at: Date.now() } : f);
      saveDb(db);
    }
    throw new Error((Array.isArray(errors) ? errors.join(', ') : typeof errors === 'string' ? errors : 'OneSignal request failed').slice(0, 300));
  }
  return { id: result.id || null, recipients: subscriptionIds.length };
}

app.get('/api/followers/count', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ count: db.followers.filter(f => f.active !== false).length });
});

app.get('/api/posts', (req, res) => {
  const posts = [...db.posts].sort((a, b) => b.created_at - a.created_at);
  res.json(posts);
});

app.post('/api/posts', requireAdmin, (req, res) => {
  const { caption, imageUrl, section, notifySubscribers = true } = req.body;
  const postSection = ['News', 'Business', 'Politics', 'Podcast', 'Videos'].includes(section) ? section : 'News';
  if (!caption || !caption.trim()) {
    return res.status(400).json({ error: 'Caption is required' });
  }

  const post = {
    id: uuidv4(),
    caption: caption.trim(),
    image_url: imageUrl || null,
    section: postSection,
    likes: Math.floor(Math.random() * 300) + 40,
    created_at: Date.now(),
    notify_subscribers: notifySubscribers !== false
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
  if (post.notify_subscribers && pushSubscribers().length) {
    const headline = post.caption.split(/[\n.!?]/, 1)[0].trim().slice(0, 80) || 'New Naija Signal story';
    sendPush(headline, post.caption.slice(0, 240), `/#post-${post.id}`, `post-${post.id}`)
      .then(result => {
        post.push_message_id = result.id;
        post.push_sent_at = Date.now();
        post.push_recipient_count = result.recipients;
        saveDb(db);
      })
      .catch(error => { post.push_error = error.message; saveDb(db); console.error('Automatic push failed:', error.message); });
  }
  res.status(201).json(post);
});

app.delete('/api/posts/:id', requireAdmin, (req, res) => {
  const before = db.posts.length;
  const removed = db.posts.find(p => p.id === req.params.id);
  if (removed && /^\/uploads\/[\w-]+\.(jpg|png|webp|gif)$/.test(removed.image_url || '')) {
    fs.unlink(path.join(UPLOAD_DIR, path.basename(removed.image_url)), () => {});
  }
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
  let { followerToken, subscriptionId } = req.body;
  if (subscriptionId && !validSubscriptionId(subscriptionId)) return res.status(400).json({ error: 'Invalid push subscription ID' });

  if (!followerToken) {
    followerToken = uuidv4();
  }

  const existing = db.followers.find(f => f.follower_token === followerToken);
  if (existing) {
    existing.active = true;
    if (subscriptionId) {
      if (req.body.subscribed === false) {
        db.followers = db.followers.map(f => f.push_subscription_id === subscriptionId ? { ...f, push_subscription_id: null, updated_at: Date.now() } : f);
      } else existing.push_subscription_id = subscriptionId;
    }
    existing.updated_at = Date.now();
    saveDb(db);
    return res.json({ followerToken, alreadyFollowing: true });
  }

  db.followers.push({
    id: uuidv4(),
    follower_token: followerToken,
    push_subscription_id: subscriptionId || null,
    active: true,
    created_at: Date.now()
  });
  saveDb(db);

  res.json({ followerToken, alreadyFollowing: false });
});

app.post('/api/unfollow', (req, res) => {
  const { followerToken, subscriptionId } = req.body;
  if (!followerToken) {
    return res.status(400).json({ error: 'followerToken required' });
  }
  db.followers = db.followers.filter(f => f.follower_token !== followerToken && (!subscriptionId || f.push_subscription_id !== subscriptionId));
  db.notifications = db.notifications.filter(n => n.follower_token !== followerToken);
  saveDb(db);
  res.json({ success: true });
});

app.get('/api/follow/status', (req, res) => {
  const token = req.query.token;
  if (!token) return res.json({ following: false });
  const found = db.followers.some(f => f.follower_token === token && f.active !== false);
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

// ---------- Admin push campaigns ----------
app.get('/api/admin/push/stats', requireAdmin, (req, res) => {
  res.json({ followers: db.followers.filter(f => f.active !== false).length, subscribers: pushSubscribers().length, campaigns: db.push_campaigns.length, configured: Boolean(ONESIGNAL_APP_ID && ONESIGNAL_API_KEY) });
});

app.get('/api/admin/push/campaigns', requireAdmin, (req, res) => {
  res.json(db.push_campaigns.slice().sort((a, b) => b.created_at - a.created_at));
});

app.post('/api/admin/push/campaigns', requireAdmin, async (req, res) => {
  const input = validPushInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const recipients = pushSubscribers();
  if (!recipients.length) return res.status(400).json({ error: 'There are no active push subscribers yet' });
  const campaign = { id: uuidv4(), title: input.title, message: input.message, url: input.url, type: req.body.type === 'breaking' ? 'breaking' : 'campaign', created_at: Date.now(), recipients, stats: null };
  try {
    const result = await sendPush(input.title, input.message, input.url, campaign.id, recipients);
    campaign.onesignal_message_id = result.id;
    db.push_campaigns.push(campaign);
    saveDb(db);
    res.status(201).json(campaign);
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.get('/api/admin/push/campaigns/:id/stats', requireAdmin, async (req, res) => {
  const campaign = db.push_campaigns.find(c => c.id === req.params.id);
  if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
  if (!campaign.onesignal_message_id) return res.json({ stats: campaign.stats, unavailable: true });
  if (!ONESIGNAL_APP_ID || !ONESIGNAL_API_KEY) return res.status(503).json({ error: 'OneSignal is not configured' });
  try {
    const response = await fetch(`https://api.onesignal.com/notifications/${encodeURIComponent(campaign.onesignal_message_id)}?app_id=${encodeURIComponent(ONESIGNAL_APP_ID)}`, { headers: { Authorization: `Key ${ONESIGNAL_API_KEY}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return res.status(502).json({ error: 'Could not load delivery statistics' });
    campaign.stats = { successful: data.successful ?? null, failed: data.failed ?? null, errored: data.errored ?? null, received: data.received ?? null, converted: data.converted ?? null };
    saveDb(db);
    res.json({ stats: campaign.stats });
  } catch {
    res.status(502).json({ error: 'Could not load delivery statistics' });
  }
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
