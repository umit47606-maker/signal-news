/**
 * Naija Signal - Cloudflare Worker
 * /api/*      JSON API (D1 database)
 * /uploads/*  images stored in D1
 * /admin      admin page
 * anything else is served from frontend/ via the ASSETS binding
 *
 * Secrets (Cloudflare dashboard -> Worker -> Settings -> Variables and Secrets):
 *   ADMIN_USERNAME, ADMIN_PASSWORD (secret), JWT_SECRET (secret)
 * Binding: DB -> D1 database "signal-news-db"
 */

const MAX_IMAGE_BYTES = 500 * 1024;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const TOKEN_TTL_SEC = 7 * 24 * 3600;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

const SECTIONS = ['News', 'Politics', 'Entertainment', 'Sports', 'Business', 'Podcast', 'Videos'];
const STORY_TTL_MS = 24 * 3600 * 1000;

// Videos are links (YouTube or a direct .mp4/.webm file), never stored in the database
function cleanVideoUrl(u) {
  if (typeof u !== 'string' || !u.trim()) return null;
  try {
    const x = new URL(u.trim());
    const h = x.hostname.replace(/^www\./, '');
    if (x.protocol !== 'https:') return null;
    if (['youtube.com', 'm.youtube.com', 'youtu.be'].includes(h) || /\.(mp4|webm)$/i.test(x.pathname)) return x.href;
  } catch { /* invalid */ }
  return null;
}
const cleanImageUrl = u => (typeof u === 'string' && /^(\/uploads\/|https:\/\/)/.test(u.trim()) ? u.trim() : null);

const enc = new TextEncoder();
const dec = new TextDecoder();

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });

// ---------- Base64url + JWT (HS256) ----------
function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function signToken(claims, secret) {
  const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`${header}.${body}`)));
  return `${header}.${body}.${b64url(sig)}`;
}
async function verifyToken(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64url(s), enc.encode(`${h}.${p}`));
  if (!ok) return null;
  const payload = JSON.parse(dec.decode(unb64url(p)));
  if (!payload.exp || payload.exp < Date.now() / 1000) return null;
  return payload;
}
async function requireAdmin(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ') || !env.JWT_SECRET) return null;
  try { return await verifyToken(auth.slice(7), env.JWT_SECRET); } catch { return null; }
}

// Constant-time string comparison (hash both sides first so lengths don't leak)
async function sha256(str) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}
async function safeEqual(a, b) {
  const x = await sha256(a), y = await sha256(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---------- Images ----------
function detectImage(buf) {
  const u = new Uint8Array(buf);
  const starts = sig => sig.every((b, i) => u[i] === b);
  if (u.length < 12) return null;
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) return 'image/webp';
  return null;
}

async function upload(request, env) {
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) return json({ error: 'No image received' }, 400);
  if (buf.byteLength > MAX_IMAGE_BYTES) return json({ error: 'Image must be 500 KB or smaller' }, 413);
  const mime = detectImage(buf);
  if (!mime) return json({ error: 'Only JPG, PNG, WEBP or GIF images are allowed' }, 400);
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO images (id, mime, data, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, mime, buf, Date.now()).run();
  return json({ url: `/uploads/${id}.${EXT[mime]}` }, 201);
}

async function serveImage(pathname, env) {
  const id = pathname.slice('/uploads/'.length).replace(/\.(jpg|png|gif|webp)$/, '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response('Not found', { status: 404 });
  const row = await env.DB.prepare('SELECT mime, data FROM images WHERE id = ?').bind(id).first();
  if (!row) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(row.data), {
    headers: { 'Content-Type': row.mime, 'Cache-Control': 'public, max-age=2592000, immutable' }
  });
}

// ---------- Auth ----------
async function login(request, env) {
  if (!env.JWT_SECRET || !env.ADMIN_PASSWORD) return json({ error: 'Server not configured' }, 500);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();
  const row = await env.DB.prepare('SELECT fails, locked_until FROM login_attempts WHERE ip = ?').bind(ip).first();
  if (row && row.locked_until > now) {
    return json({ error: 'Too many failed attempts. Try again in 15 minutes.' }, 429);
  }
  const { username, password } = await request.json().catch(() => ({}));
  if (!username || !password) return json({ error: 'Username and password required' }, 400);

  const userOk = await safeEqual(String(username), env.ADMIN_USERNAME || '');
  const passOk = await safeEqual(String(password), env.ADMIN_PASSWORD);
  if (!userOk || !passOk) {
    // A lock that has expired starts the count again
    const base = row && row.locked_until && row.locked_until <= now ? 0 : (row?.fails || 0);
    const fails = base + 1;
    const lockedUntil = fails >= LOGIN_MAX_FAILS ? now + LOGIN_LOCK_MS : 0;
    await env.DB.prepare(
      'INSERT INTO login_attempts (ip, fails, locked_until) VALUES (?, ?, ?) ' +
      'ON CONFLICT(ip) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until'
    ).bind(ip, fails, lockedUntil).run();
    return json({ error: 'Invalid credentials' }, 401);
  }

  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  const token = await signToken({ sub: 'admin', username: env.ADMIN_USERNAME }, env.JWT_SECRET);
  return json({ token, username: env.ADMIN_USERNAME });
}

// ---------- Posts ----------
async function getPosts(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, caption, image_url, video_url, section, likes, created_at FROM posts ORDER BY created_at DESC'
  ).all();
  return json(results);
}

async function createPost(request, env) {
  const body = await request.json().catch(() => ({}));
  const caption = String(body.caption ?? '').trim();
  if (!caption) return json({ error: 'Caption is required' }, 400);
  if (caption.length > 5000) return json({ error: 'Caption is too long (5,000 characters max)' }, 400);
  const videoUrl = cleanVideoUrl(body.videoUrl);
  if (body.videoUrl && !videoUrl) return json({ error: 'Video must be a YouTube link or a direct https .mp4/.webm link' }, 400);
  const post = {
    id: crypto.randomUUID(),
    caption,
    image_url: cleanImageUrl(body.imageUrl),
    video_url: videoUrl,
    section: SECTIONS.includes(body.section) ? body.section : 'News',
    likes: 0,
    created_at: Date.now()
  };
  await env.DB.prepare('INSERT INTO posts (id, caption, image_url, video_url, section, likes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(post.id, post.caption, post.image_url, post.video_url, post.section, post.likes, post.created_at).run();
  let push = null;
  if (body.notify) {
    const lines = caption.split('\n').map(x => x.trim()).filter(Boolean);
    const head = lines[0].replace(/^(news|politics|business|sports|entertainment|podcast|videos)\s*:\s*/i, '');
    const r = await sendPush(env, new URL(request.url).origin, {
      title: body.notifyTitle || head, message: body.notifyMessage || lines.slice(1).join(' ') || 'Tap to read the full story',
      path: '/#post-' + post.id, postId: post.id, kind: 'article'
    });
    push = r.ok ? { sent: true, recipients: r.recipients } : { sent: false, error: r.error };
  }
  return json({ ...post, push }, 201);
}

async function deletePost(id, env) {
  const post = await env.DB.prepare('SELECT image_url FROM posts WHERE id = ?').bind(id).first();
  if (!post) return json({ error: 'Post not found' }, 404);
  await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id).run();
  const m = (post.image_url || '').match(/^\/uploads\/([0-9a-f-]{36})\.(jpg|png|gif|webp)$/);
  if (m) await env.DB.prepare('DELETE FROM images WHERE id = ?').bind(m[1]).run();
  return json({ success: true });
}

// ---------- Push notifications (OneSignal) ----------
// Needs the secret ONESIGNAL_API_KEY and the variable ONESIGNAL_APP_ID. Never sent from the browser.
const PUSH_URL = 'https://api.onesignal.com/notifications?c=push';
const pushConfigured = env => !!(env.ONESIGNAL_APP_ID && env.ONESIGNAL_API_KEY);

async function sendPush(env, origin, { title, message, path, postId, kind }) {
  if (!pushConfigured(env)) return { ok: false, status: 503, error: 'Push is not set up yet. The ONESIGNAL_API_KEY secret is missing.' };
  title = String(title ?? '').trim().slice(0, 80);
  message = String(message ?? '').trim().slice(0, 200);
  if (!title || !message) return { ok: false, status: 400, error: 'A notification needs a title and a message' };
  // Duplicate prevention: one alert per post, and no identical manual alert within 10 minutes
  const dup = postId
    ? await env.DB.prepare("SELECT id FROM notifications WHERE post_id = ? AND status != 'failed'").bind(postId).first()
    : await env.DB.prepare("SELECT id FROM notifications WHERE title = ? AND message = ? AND status != 'failed' AND created_at > ?")
        .bind(title, message, Date.now() - 600000).first();
  if (dup) return { ok: false, status: 409, error: postId ? 'An alert was already sent for this story' : 'The same alert was just sent. Wait 10 minutes or change the text.' };

  const id = crypto.randomUUID();
  const url = origin + (path && String(path).startsWith('/') ? path : '/');
  await env.DB.prepare("INSERT INTO notifications (id, post_id, kind, title, message, url, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'sending', ?)")
    .bind(id, postId || null, kind, title, message, url, Date.now()).run();
  const finish = (status, error, osId, recipients) =>
    env.DB.prepare('UPDATE notifications SET status = ?, error = ?, onesignal_id = ?, recipients = ? WHERE id = ?')
      .bind(status, error || null, osId || null, recipients ?? null, id).run();
  try {
    const res = await fetch(PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Key ${env.ONESIGNAL_API_KEY}` },
      body: JSON.stringify({
        app_id: env.ONESIGNAL_APP_ID, target_channel: 'push', included_segments: ['Subscribed Users'],
        headings: { en: title }, contents: { en: message }, url, idempotency_key: id
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.errors && !data.id)) {
      const why = JSON.stringify(data.errors || data).slice(0, 200);
      await finish('failed', why);
      return { ok: false, status: 502, error: 'OneSignal refused the alert: ' + why };
    }
    await finish('sent', null, data.id, Number.isFinite(data.recipients) ? data.recipients : null);
    return { ok: true, id, recipients: data.recipients ?? null };
  } catch (e) {
    await finish('failed', 'Could not reach OneSignal');
    return { ok: false, status: 502, error: 'Could not reach OneSignal. Try again.' };
  }
}

async function pushOverview(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, post_id, kind, title, message, status, error, recipients, created_at FROM notifications ORDER BY created_at DESC LIMIT 30'
  ).all();
  return json({ configured: pushConfigured(env), history: results });
}

async function pushManual(request, env) {
  const b = await request.json().catch(() => ({}));
  const r = await sendPush(env, new URL(request.url).origin, { title: b.title, message: b.message, path: b.path, kind: 'manual' });
  return r.ok ? json(r, 201) : json({ error: r.error }, r.status);
}

// ---------- Import of old posts (admin only, keeps original dates, safe to re-run) ----------
async function importPost(request, env) {
  const b = await request.json().catch(() => ({}));
  const caption = String(b.caption ?? '').trim();
  if (!caption || caption.length > 5000) return json({ error: 'Invalid caption' }, 400);
  const created = Number.isFinite(b.createdAt) && b.createdAt > 0 && b.createdAt <= Date.now() + 60000 ? Math.floor(b.createdAt) : Date.now();
  const dup = await env.DB.prepare('SELECT id FROM posts WHERE created_at = ? AND caption = ?').bind(created, caption).first();
  if (dup) return json({ skipped: true, id: dup.id });
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO posts (id, caption, image_url, video_url, section, likes, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .bind(id, caption, cleanImageUrl(b.imageUrl), cleanVideoUrl(b.videoUrl), SECTIONS.includes(b.section) ? b.section : null, created).run();
  return json({ skipped: false, id }, 201);
}

// ---------- Stories (24 hours) ----------
async function getStories(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, image_url, caption, created_at FROM stories WHERE created_at > ? ORDER BY created_at ASC'
  ).bind(Date.now() - STORY_TTL_MS).all();
  return json(results);
}

async function removeStoryRows(env, rows) {
  for (const r of rows) {
    await env.DB.prepare('DELETE FROM stories WHERE id = ?').bind(r.id).run();
    const m = (r.image_url || '').match(/^\/uploads\/([0-9a-f-]{36})\.(jpg|png|gif|webp)$/);
    if (m) await env.DB.prepare('DELETE FROM images WHERE id = ?').bind(m[1]).run();
  }
}

async function createStory(request, env) {
  const body = await request.json().catch(() => ({}));
  const image = cleanImageUrl(body.imageUrl);
  if (!image) return json({ error: 'A story needs a photo' }, 400);
  const caption = String(body.caption ?? '').trim().slice(0, 280);
  // Tidy up stories older than 24 hours while we are here
  const { results } = await env.DB.prepare('SELECT id, image_url FROM stories WHERE created_at <= ?')
    .bind(Date.now() - STORY_TTL_MS).all();
  await removeStoryRows(env, results);
  const story = { id: crypto.randomUUID(), image_url: image, caption, created_at: Date.now() };
  await env.DB.prepare('INSERT INTO stories (id, image_url, caption, created_at) VALUES (?, ?, ?, ?)')
    .bind(story.id, story.image_url, story.caption, story.created_at).run();
  return json(story, 201);
}

async function deleteStory(id, env) {
  const row = await env.DB.prepare('SELECT id, image_url FROM stories WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Story not found' }, 404);
  await removeStoryRows(env, [row]);
  return json({ success: true });
}

// ---------- Followers ----------
function cleanToken(t) {
  return typeof t === 'string' && t.length >= 8 && t.length <= 64 ? t : crypto.randomUUID();
}

async function follow(request, env) {
  const body = await request.json().catch(() => ({}));
  const token = cleanToken(body.followerToken);
  const exists = await env.DB.prepare('SELECT 1 FROM followers WHERE follower_token = ?').bind(token).first();
  if (exists) return json({ followerToken: token, alreadyFollowing: true });
  await env.DB.prepare('INSERT INTO followers (follower_token, created_at) VALUES (?, ?)').bind(token, Date.now()).run();
  return json({ followerToken: token, alreadyFollowing: false });
}

async function unfollow(request, env) {
  const body = await request.json().catch(() => ({}));
  if (typeof body.followerToken !== 'string') return json({ error: 'followerToken required' }, 400);
  await env.DB.prepare('DELETE FROM followers WHERE follower_token = ?').bind(body.followerToken).run();
  return json({ success: true });
}

async function followStatus(url, env) {
  const token = url.searchParams.get('token');
  if (!token) return json({ following: false });
  const row = await env.DB.prepare('SELECT 1 FROM followers WHERE follower_token = ?').bind(token).first();
  return json({ following: !!row });
}

// ---------- Health ----------
async function health(env) {
  const p = await env.DB.prepare('SELECT COUNT(*) AS n FROM posts').first();
  const f = await env.DB.prepare('SELECT COUNT(*) AS n FROM followers').first();
  return json({ status: 'ok', time: new Date().toISOString(), posts: p.n, followers: f.n });
}

// ---------- Router ----------
async function handleApi(request, env, url) {
  const { pathname } = url;
  const m = request.method;
  const adminOnly = async fn => (await requireAdmin(request, env)) ? fn() : json({ error: 'Unauthorized' }, 401);

  if (pathname === '/api/health' && m === 'GET') return health(env);
  if (pathname === '/api/posts' && m === 'GET') return getPosts(env);
  if (pathname === '/api/posts' && m === 'POST') return adminOnly(() => createPost(request, env));
  if (pathname.startsWith('/api/posts/') && m === 'DELETE') {
    const id = pathname.slice('/api/posts/'.length);
    return adminOnly(() => deletePost(id, env));
  }
  if (pathname === '/api/admin/push' && m === 'GET') return adminOnly(() => pushOverview(env));
  if (pathname === '/api/admin/push' && m === 'POST') return adminOnly(() => pushManual(request, env));
  if (pathname === '/api/admin/import' && m === 'POST') return adminOnly(() => importPost(request, env));
  if (pathname === '/api/stories' && m === 'GET') return getStories(env);
  if (pathname === '/api/stories' && m === 'POST') return adminOnly(() => createStory(request, env));
  if (pathname.startsWith('/api/stories/') && m === 'DELETE') {
    const id = pathname.slice('/api/stories/'.length);
    return adminOnly(() => deleteStory(id, env));
  }
  if (pathname === '/api/admin/login' && m === 'POST') return login(request, env);
  if (pathname === '/api/upload' && m === 'POST') return adminOnly(() => upload(request, env));
  if (pathname === '/api/follow' && m === 'POST') return follow(request, env);
  if (pathname === '/api/unfollow' && m === 'POST') return unfollow(request, env);
  if (pathname === '/api/follow/status' && m === 'GET') return followStatus(url, env);
  // Browser push replaces these in-app notifications (OneSignal); kept as empty so the frontend stays quiet
  if (pathname === '/api/notifications' && m === 'GET') return json([]);
  if (pathname === '/api/notifications/read' && m === 'POST') return json({ success: true });

  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      if (url.pathname.startsWith('/uploads/')) return await serveImage(url.pathname, env);
      if (url.pathname === '/admin') {
        return env.ASSETS.fetch(new Request(new URL('/admin.html', url), request));
      }
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return json({ error: 'Server error' }, 500);
    }
  }
};
