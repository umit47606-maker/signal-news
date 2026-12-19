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

// ---------- Roles, team passwords and activity log ----------
// The owner signs in with the Cloudflare secrets (ADMIN_USERNAME / ADMIN_PASSWORD) and is always "super".
// Team accounts live in the users table. Journalists can only write their own drafts; editors can publish.
const PERMS = {
  super: ['posts.write', 'posts.publish', 'posts.delete', 'stories', 'push', 'users', 'log', 'import'],
  editor: ['posts.write', 'posts.publish', 'posts.delete', 'stories', 'push'],
  journalist: ['posts.write']
};
const TEAM_ROLES = ['editor', 'journalist'];
const can = (role, perm) => (Array.isArray(perm) ? perm : [perm]).some(x => (PERMS[role] || []).includes(x));
const PBKDF2_ITER = 100000; // the most the Workers runtime allows

async function hashPassword(password, saltB64) {
  const salt = saltB64 ? unb64url(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256));
  return `pbkdf2$${PBKDF2_ITER}$${b64url(salt)}$${b64url(bits)}`;
}
async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  return safeEqual(await hashPassword(password, parts[2]), stored);
}

async function logActivity(env, request, actor, action, target, detail) {
  try {
    const ip = request.headers.get('CF-Connecting-IP') || null;
    await env.DB.prepare('INSERT INTO activity_log (at, actor, role, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(Date.now(), actor?.username ?? null, actor?.role ?? null, action, target ?? null, detail ? String(detail).slice(0, 200) : null, ip).run();
    if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM activity_log WHERE id NOT IN (SELECT id FROM activity_log ORDER BY id DESC LIMIT 3000)').run();
  } catch { /* logging must never break the action itself */ }
}

// Returns { username, role, uid? } for a valid session, or null. Suspended team accounts stop working at once.
async function authenticate(request, env) {
  const claims = await requireAdmin(request, env);
  if (!claims) return null;
  if (claims.sub === 'admin') return { username: claims.username, role: 'super' };
  if (claims.sub === 'user' && claims.uid) {
    const u = await env.DB.prepare('SELECT id, username, role, status FROM users WHERE id = ?').bind(claims.uid).first();
    if (u && u.status === 'active' && TEAM_ROLES.includes(u.role)) return { username: u.username, role: u.role, uid: u.id };
  }
  return null;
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
  let team = null;
  if (!userOk) {
    // Not the owner's username: check the team accounts (a dummy hash keeps timing similar when the name is unknown)
    const u = await env.DB.prepare('SELECT id, username, password_hash, role, status FROM users WHERE username = ?').bind(String(username).toLowerCase().slice(0, 40)).first();
    const good = await verifyPassword(String(password), u ? u.password_hash : 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAA');
    if (u && good && u.status === 'active' && TEAM_ROLES.includes(u.role)) team = u;
  }
  if (!(userOk && passOk) && !team) {
    await logActivity(env, request, { username: String(username).slice(0, 40), role: null }, 'login_failed', null, null);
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
  if (team) {
    await env.DB.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(now, team.id).run();
    await logActivity(env, request, { username: team.username, role: team.role }, 'login_ok', null, null);
    return json({ token: await signToken({ sub: 'user', uid: team.id, username: team.username }, env.JWT_SECRET), username: team.username, role: team.role });
  }
  await logActivity(env, request, { username: env.ADMIN_USERNAME, role: 'super' }, 'login_ok', null, null);
  const token = await signToken({ sub: 'admin', username: env.ADMIN_USERNAME }, env.JWT_SECRET);
  return json({ token, username: env.ADMIN_USERNAME, role: 'super' });
}

// ---------- Posts ----------
// ---------- Posts: drafts, scheduling, editing, pinning ----------
// status: NULL or 'published' = live, 'draft', 'scheduled' (live automatically at publish_at), 'archived'
const STATUSES = ['draft', 'published', 'scheduled', 'archived'];
const VISIBLE = "(status IS NULL OR status = 'published' OR (status = 'scheduled' AND publish_at <= ?))";
const WHEN = 'COALESCE(publish_at, created_at)';

async function getPosts(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, caption, image_url, video_url, section, likes, pinned, breaking, ${WHEN} AS created_at, updated_at
       FROM posts WHERE ${VISIBLE} ORDER BY pinned DESC, ${WHEN} DESC`
  ).bind(Date.now()).all();
  return json(results.map(r => ({ ...r, url: postPath(r) })));
}

async function adminPosts(env, actor) {
  const mine = !can(actor.role, 'posts.publish');
  const { results } = await env.DB.prepare(
    `SELECT id, caption, image_url, video_url, section, status, publish_at, pinned, breaking, author, created_at, updated_at FROM posts ${mine ? 'WHERE author = ?' : ''} ORDER BY ${WHEN} DESC`
  ).bind(...(mine ? [actor.username] : [])).all();
  return json(results.map(r => ({ ...r, status: r.status || 'published', url: postPath(r) })));
}

async function dropImage(env, url) {
  const m = (url || '').match(/^\/uploads\/([0-9a-f-]{36})\.(jpg|png|gif|webp)$/);
  if (m) await env.DB.prepare('DELETE FROM images WHERE id = ?').bind(m[1]).run();
}

// Checks the fields an editor may send. Returns { error } or { f } (only the fields that were sent).
function readPostFields(body, now) {
  const f = {};
  if (body.caption !== undefined) {
    const caption = String(body.caption ?? '').trim();
    if (!caption) return { error: 'Caption is required' };
    if (caption.length > 5000) return { error: 'Caption is too long (5,000 characters max)' };
    f.caption = caption;
  }
  if (body.section !== undefined) f.section = SECTIONS.includes(body.section) ? body.section : 'News';
  if (body.videoUrl !== undefined) {
    const v = body.videoUrl ? cleanVideoUrl(body.videoUrl) : null;
    if (body.videoUrl && !v) return { error: 'Video must be a YouTube link or a direct https .mp4/.webm link' };
    f.video_url = v;
  }
  if (body.imageUrl !== undefined) f.image_url = body.imageUrl ? cleanImageUrl(body.imageUrl) : null;
  if (body.pinned !== undefined) f.pinned = body.pinned ? 1 : 0;
  if (body.breaking !== undefined) f.breaking = body.breaking ? 1 : 0;
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return { error: 'Unknown status' };
    f.status = body.status;
    if (body.status === 'scheduled') {
      const at = Number(body.publishAt);
      if (!Number.isFinite(at) || at <= now) return { error: 'Pick a publish time in the future' };
      if (at > now + 366 * 86400000) return { error: 'Scheduling is limited to one year ahead' };
      f.publish_at = Math.floor(at);
    } else f.publish_at = null;
  }
  return { f };
}

async function pushForPost(request, env, post, body) {
  const lines = post.caption.split('\n').map(x => x.trim()).filter(Boolean);
  const head = lines[0].replace(/^(news|politics|business|sports|entertainment|podcast|videos)\s*:\s*/i, '');
  const r = await sendPush(env, new URL(request.url).origin, {
    title: body.notifyTitle || head, message: body.notifyMessage || lines.slice(1).join(' ') || 'Tap to read the full story',
    path: postPath(post), postId: post.id, kind: 'article'
  });
  return r.ok ? { sent: true, recipients: r.recipients } : { sent: false, error: r.error };
}

async function createPost(request, env, actor) {
  const body = await request.json().catch(() => ({}));
  if (!can(actor.role, 'posts.publish')) { body.status = 'draft'; delete body.pinned; delete body.breaking; delete body.notify; } // journalists save drafts only
  if (body.caption === undefined) return json({ error: 'Caption is required' }, 400);
  const now = Date.now();
  const { error, f } = readPostFields({ status: 'published', ...body }, now);
  if (error) return json({ error }, 400);
  const post = {
    id: crypto.randomUUID(), caption: f.caption, image_url: f.image_url ?? null, video_url: f.video_url ?? null,
    section: f.section ?? 'News', likes: 0, author: actor.username, status: f.status, publish_at: f.publish_at ?? null,
    pinned: f.pinned ?? 0, breaking: f.breaking ?? 0, created_at: now, updated_at: null
  };
  await env.DB.prepare('INSERT INTO posts (id, caption, image_url, video_url, section, likes, status, publish_at, pinned, breaking, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(post.id, post.caption, post.image_url, post.video_url, post.section, 0, post.status, post.publish_at, post.pinned, post.breaking, actor.username, now).run();
  await logActivity(env, request, actor, 'post_create', post.id.slice(0, 8), `${post.status}: ${parseArticle(post).head}`);
  const push = body.notify && post.status === 'published' ? await pushForPost(request, env, post, body) : null;
  return json({ ...post, url: postPath(post), push }, 201);
}

async function updatePost(id, request, env, actor) {
  const old = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!old) return json({ error: 'Post not found' }, 404);
  const body = await request.json().catch(() => ({}));
  if (!can(actor.role, 'posts.publish')) {
    if (old.author !== actor.username || (old.status && old.status !== 'draft')) return json({ error: 'You can only edit your own drafts' }, 403);
    body.status = 'draft'; delete body.pinned; delete body.breaking; delete body.notify;
  }
  const now = Date.now();
  const { error, f } = readPostFields(body, now);
  if (error) return json({ error }, 400);
  const wasLive = !old.status || old.status === 'published';
  if (f.status === 'published' && !wasLive && old.status !== 'archived') f.created_at = now; // publishing a draft or scheduled story: it is new now
  f.updated_at = now;
  const cols = Object.keys(f);
  await env.DB.prepare(`UPDATE posts SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).bind(...cols.map(c => f[c]), id).run();
  if (f.image_url !== undefined && old.image_url && old.image_url !== f.image_url) await dropImage(env, old.image_url);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  const was = old.status || 'published', now_ = post.status || 'published';
  await logActivity(env, request, actor, was !== now_ ? 'post_status' : 'post_update', id.slice(0, 8), was !== now_ ? `${was} → ${now_}: ${parseArticle(post).head}` : parseArticle(post).head);
  const live = !post.status || post.status === 'published';
  const push = body.notify && live ? await pushForPost(request, env, post, body) : null;
  return json({ ...post, status: post.status || 'published', url: postPath(post), push });
}

async function deletePost(id, env, actor, request) {
  const post = await env.DB.prepare('SELECT image_url FROM posts WHERE id = ?').bind(id).first();
  if (!post) return json({ error: 'Post not found' }, 404);
  await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id).run();
  const m = (post.image_url || '').match(/^\/uploads\/([0-9a-f-]{36})\.(jpg|png|gif|webp)$/);
  if (m) await env.DB.prepare('DELETE FROM images WHERE id = ?').bind(m[1]).run();
  await logActivity(env, request, actor, 'post_delete', id.slice(0, 8), null);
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
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: (/^os_v2_/.test(env.ONESIGNAL_API_KEY.trim()) ? "Key " : "Basic ") + env.ONESIGNAL_API_KEY.trim() },
      body: JSON.stringify({
        app_id: env.ONESIGNAL_APP_ID, target_channel: 'push', included_segments: ['Subscribed Users'],
        headings: { en: title }, contents: { en: message }, url, idempotency_key: id
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.errors && !data.id)) {
      const why = JSON.stringify(data.errors || data).slice(0, 200);
      await finish('failed', why);
      return { ok: false, status: 502, error: (res.status === 401 || res.status === 403 ? 'OneSignal rejected the API key. Re-copy the REST API Key into the ONESIGNAL_API_KEY secret. ' : 'OneSignal refused the alert: ') + why };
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

async function pushManual(request, env, actor) {
  const b = await request.json().catch(() => ({}));
  const r = await sendPush(env, new URL(request.url).origin, { title: b.title, message: b.message, path: b.path, kind: 'manual' });
  await logActivity(env, request, actor, r.ok ? 'push_send' : 'push_failed', null, String(b.title || '').slice(0, 80));
  return r.ok ? json(r, 201) : json({ error: r.error }, r.status);
}

// ---------- Import of old posts (admin only, keeps original dates, safe to re-run) ----------
async function importPost(request, env, actor) {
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

async function createStory(request, env, actor) {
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
  await logActivity(env, request, actor, 'story_create', story.id.slice(0, 8), story.caption.slice(0, 60));
  return json(story, 201);
}

async function deleteStory(id, env, actor, request) {
  const row = await env.DB.prepare('SELECT id, image_url FROM stories WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Story not found' }, 404);
  await removeStoryRows(env, [row]);
  await logActivity(env, request, actor, 'story_delete', id.slice(0, 8), null);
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

// ---------- Article pages, sitemap and robots (server-rendered so Google and WhatsApp can read them) ----------
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function parseArticle(post) {
  let text = String(post.caption || '').trim().replace(/\s*#[\p{L}\d_]+/gu, '').trim();
  let section = SECTIONS.includes(post.section) ? post.section : null;
  const prefix = text.match(/^(?:naija signal\s+)?(news|business|politics|podcast|videos|sports|entertainment|trends|updates|features)\s*[:\-–—]\s*/i);
  if (prefix) {
    if (!section) section = SECTIONS.find(x => x.toLowerCase() === prefix[1].toLowerCase()) || null;
    text = text.slice(prefix[0].length);
  }
  let head, rest;
  const nl = text.indexOf('\n');
  const sentence = text.match(/^([\s\S]{8,140}?[.!?])(?:\s+|$)/);
  if (nl > 0 && nl <= 140) { head = text.slice(0, nl); rest = text.slice(nl + 1); }
  else if (sentence) { head = sentence[1]; rest = text.slice(sentence[0].length); }
  else if (text.length <= 140) { head = text; rest = ''; }
  else { const cut = text.lastIndexOf(' ', 110); head = text.slice(0, cut > 40 ? cut : 110) + '…'; rest = text.slice(head.length - 1).trim(); }
  return { head: head.trim().replace(/[.]$/, ''), rest: rest.trim(), section: section || 'News' };
}
const slugify = t => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '');
const postPath = post => `/s/${slugify(parseArticle(post).head) || 'story'}-${String(post.id).slice(0, 8)}`;
const absUrl = (origin, u) => (u && u.startsWith('/') ? origin + u : u);
function youtubeId(u) {
  try {
    const x = new URL(u), h = x.hostname.replace(/^www\./, '');
    if (h === 'youtu.be') return x.pathname.slice(1).split('/')[0];
    if (h.endsWith('youtube.com')) return x.searchParams.get('v') || (x.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/) || [])[1] || null;
  } catch { /* not a URL */ }
  return null;
}
const htmlResponse = (body, status = 200, cache = 'public, max-age=60, s-maxage=300') =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cache } });

const PAGE_CSS = `*{box-sizing:border-box}body{margin:0;font:17px/1.7 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#17211b;background:#f3f6f4}
a{color:#0b6b34}.top{background:#fff;border-bottom:1px solid #e1e8e3;padding:10px 16px}.top a{display:inline-flex;align-items:center;gap:10px;text-decoration:none;font-weight:800;color:#06461f}
.top img{height:40px}main{max-width:720px;margin:0 auto;padding:20px 16px 60px}.crumbs{font-size:13px;color:#5f6d65;margin-bottom:10px}.crumbs a{color:#5f6d65}
h1{font-size:clamp(26px,6vw,38px);line-height:1.15;margin:6px 0 10px}.meta{color:#5f6d65;font-size:14px;margin-bottom:16px}
.media img,.media video,.media iframe{width:100%;border:0;border-radius:14px;display:block;margin:0 0 20px;background:#000}.media iframe{aspect-ratio:16/9}
article p{margin:0 0 16px}.share{display:flex;flex-wrap:wrap;gap:8px;margin:26px 0;padding-top:18px;border-top:1px solid #e1e8e3}
.share a,.share button{font:700 14px Inter,system-ui,sans-serif;padding:10px 16px;border-radius:999px;border:1px solid #0b6b34;background:#fff;color:#0b6b34;text-decoration:none;cursor:pointer}
.share a.wa{background:#0b6b34;color:#fff}h2{font-size:18px;margin:34px 0 10px}.rel{list-style:none;padding:0;margin:0;display:grid;gap:8px}
.rel a{display:block;background:#fff;border:1px solid #e1e8e3;border-radius:12px;padding:12px 14px;text-decoration:none;color:#17211b;font-weight:700}
.rel small{display:block;color:#5f6d65;font-weight:400}footer{text-align:center;color:#5f6d65;font-size:13px;padding:20px}`;

function notFoundPage(origin) {
  return htmlResponse(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Story not found · Naija Signal</title><style>${PAGE_CSS}</style></head><body><div class="top"><a href="/"><img src="/img/logo-small.png" alt="">Naija Signal</a></div><main><h1>We could not find that story</h1><p>It may have been removed or the link may be wrong.</p><p><a href="/">Go to the Naija Signal homepage</a></p></main></body></html>`, 404, 'no-store');
}

async function articlePage(pathname, env, origin) {
  const m = pathname.match(/^\/s\/(?:.*-)?([0-9a-f]{8})$/);
  if (!m) return notFoundPage(origin);
  const post = await env.DB.prepare(`SELECT id, caption, image_url, video_url, section, COALESCE(publish_at, created_at) AS created_at, updated_at FROM posts WHERE substr(id, 1, 8) = ? AND ${VISIBLE}`).bind(m[1], Date.now()).first();
  if (!post) return notFoundPage(origin);
  if (pathname !== postPath(post)) return Response.redirect(origin + postPath(post), 301);

  const a = parseArticle(post);
  const canonical = origin + postPath(post);
  const image = absUrl(origin, post.image_url) || origin + '/img/logo.png';
  const desc = (a.rest || a.head).replace(/\s+/g, ' ').slice(0, 160);
  const iso = new Date(post.created_at).toISOString();
  const dateLabel = new Date(post.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });

  const { results: more } = await env.DB.prepare(`SELECT id, caption, section FROM posts WHERE id != ? AND ${VISIBLE} ORDER BY ${WHEN} DESC LIMIT 30`).bind(post.id, Date.now()).all();
  const same = more.filter(r => parseArticle(r).section === a.section);
  const related = [...same, ...more.filter(r => !same.includes(r))].slice(0, 4);

  let media = '';
  const yt = post.video_url && youtubeId(post.video_url);
  if (yt && /^[\w-]{6,}$/.test(yt)) media = `<div class="media"><iframe src="https://www.youtube-nocookie.com/embed/${yt}" title="${esc(a.head)}" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`;
  else if (post.video_url) media = `<div class="media"><video controls preload="none" playsinline poster="${esc(image)}" src="${esc(post.video_url)}"></video></div>`;
  else if (post.image_url) media = `<div class="media"><img src="${esc(post.image_url)}" alt="${esc(a.head)}" width="720" height="480" fetchpriority="high"></div>`;

  const body = a.rest.split(/\n+/).map(x => x.trim()).filter(Boolean).map(x => `<p>${esc(x)}</p>`).join('');
  const ld = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'NewsArticle', headline: a.head.slice(0, 110), description: desc,
    image: [image], datePublished: iso, dateModified: new Date(post.updated_at || post.created_at).toISOString(), mainEntityOfPage: canonical, articleSection: a.section,
    author: { '@type': 'Organization', name: 'Naija Signal' },
    publisher: { '@type': 'Organization', name: 'Naija Signal', logo: { '@type': 'ImageObject', url: origin + '/img/logo.png' } }
  }).replace(/</g, '\\u003c');
  const shareText = encodeURIComponent(`${a.head} ${canonical}`);

  return htmlResponse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(a.head)} · Naija Signal</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="article"><meta property="og:site_name" content="Naija Signal">
<meta property="og:title" content="${esc(a.head)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canonical)}"><meta property="og:image" content="${esc(image)}">
<meta property="article:published_time" content="${iso}"><meta property="article:section" content="${esc(a.section)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(a.head)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="icon" href="/img/signal.png"><style>${PAGE_CSS}</style>
<script type="application/ld+json">${ld}</script></head>
<body><div class="top"><a href="/"><img src="/img/logo-small.png" alt="" width="40" height="40">Naija Signal</a></div>
<main><div class="crumbs"><a href="/">Home</a> › <a href="/?section=${encodeURIComponent(a.section)}">${esc(a.section)}</a></div>
<article><h1>${esc(a.head)}</h1><div class="meta">${esc(a.section)} · <time datetime="${iso}">${dateLabel}</time> · Naija Signal</div>
${media}${body}</article>
<div class="share"><a class="wa" href="https://wa.me/?text=${shareText}" rel="noopener">Share on WhatsApp</a>
<a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(canonical)}" rel="noopener">Facebook</a>
<a href="https://twitter.com/intent/tweet?text=${shareText}" rel="noopener">X</a>
<button type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(canonical)}').then(()=>{this.textContent='Link copied'})">Copy link</button></div>
${related.length ? `<h2>More from Naija Signal</h2><ul class="rel">${related.map(r => { const ra = parseArticle(r); return `<li><a href="${esc(postPath(r))}">${esc(ra.head)}<small>${esc(ra.section)}</small></a></li>`; }).join('')}</ul>` : ''}
</main><footer>© Naija Signal · Your Nation. Your Stories. Your Signal. · <a href="/">Home</a></footer></body></html>`);
}

async function sitemap(env, origin) {
  const { results } = await env.DB.prepare(`SELECT id, caption, section, ${WHEN} AS created_at FROM posts WHERE ${VISIBLE} ORDER BY ${WHEN} DESC LIMIT 1000`).bind(Date.now()).all();
  const urls = [`<url><loc>${origin}/</loc></url>`, ...results.map(r => `<url><loc>${esc(origin + postPath(r))}</loc><lastmod>${new Date(r.created_at).toISOString()}</lastmod></url>`)];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}
const robots = origin => new Response(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

// ---------- Team accounts (owner only), own account, activity log ----------
const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
const publicUser = u => ({ id: u.id, username: u.username, role: u.role, status: u.status, created_at: u.created_at, last_login: u.last_login });

async function listUsers(env) {
  const { results } = await env.DB.prepare('SELECT id, username, role, status, created_at, last_login FROM users ORDER BY created_at DESC').all();
  return json(results);
}
async function createUser(request, env, actor) {
  const b = await request.json().catch(() => ({}));
  const username = String(b.username ?? '').trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return json({ error: 'Username: 3 to 30 letters, numbers, dots, dashes or underscores' }, 400);
  if (username === String(env.ADMIN_USERNAME || '').toLowerCase()) return json({ error: 'That username is reserved' }, 400);
  if (!TEAM_ROLES.includes(b.role)) return json({ error: 'Role must be editor or journalist' }, 400);
  if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 100) return json({ error: 'Password must be 10 to 100 characters' }, 400);
  if (await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first()) return json({ error: 'That username is taken' }, 409);
  const u = { id: crypto.randomUUID(), username, role: b.role, status: 'active', created_at: Date.now(), last_login: null };
  await env.DB.prepare('INSERT INTO users (id, username, password_hash, role, status, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(u.id, u.username, await hashPassword(b.password), u.role, u.status, u.created_at, actor.username).run();
  await logActivity(env, request, actor, 'user_create', username, u.role);
  return json(publicUser(u), 201);
}
async function updateUser(id, request, env, actor) {
  const u = await env.DB.prepare('SELECT id, username, role, status, created_at, last_login FROM users WHERE id = ?').bind(id).first();
  if (!u) return json({ error: 'Account not found' }, 404);
  const b = await request.json().catch(() => ({}));
  const sets = [], vals = [], notes = [];
  if (b.role !== undefined) { if (!TEAM_ROLES.includes(b.role)) return json({ error: 'Role must be editor or journalist' }, 400); sets.push('role = ?'); vals.push(b.role); notes.push('role ' + b.role); u.role = b.role; }
  if (b.status !== undefined) { if (!['active', 'suspended'].includes(b.status)) return json({ error: 'Status must be active or suspended' }, 400); sets.push('status = ?'); vals.push(b.status); notes.push(b.status); u.status = b.status; }
  if (b.password !== undefined) {
    if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 100) return json({ error: 'Password must be 10 to 100 characters' }, 400);
    sets.push('password_hash = ?'); vals.push(await hashPassword(b.password)); notes.push('password reset');
  }
  if (!sets.length) return json({ error: 'Nothing to change' }, 400);
  await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  await logActivity(env, request, actor, 'user_update', u.username, notes.join(', '));
  return json(publicUser(u));
}
async function deleteUser(id, request, env, actor) {
  const u = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first();
  if (!u) return json({ error: 'Account not found' }, 404);
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
  await logActivity(env, request, actor, 'user_delete', u.username, null);
  return json({ success: true });
}
async function changeOwnPassword(request, env, actor) {
  if (actor.role === 'super') return json({ error: 'The owner password is kept in Cloudflare (ADMIN_PASSWORD), not here.' }, 400);
  const b = await request.json().catch(() => ({}));
  const u = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(actor.uid).first();
  if (!u || !(await verifyPassword(String(b.current ?? ''), u.password_hash))) return json({ error: 'Your current password is not right' }, 400);
  if (typeof b.next !== 'string' || b.next.length < 10 || b.next.length > 100) return json({ error: 'New password must be 10 to 100 characters' }, 400);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.next), actor.uid).run();
  await logActivity(env, request, actor, 'password_change', actor.username, null);
  return json({ success: true });
}
async function activityLog(env) {
  const { results } = await env.DB.prepare('SELECT id, at, actor, role, action, target, detail, ip FROM activity_log ORDER BY id DESC LIMIT 150').all();
  return json(results);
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
  const adminOnly = async (fn, perm) => {
    const actor = await authenticate(request, env);
    if (!actor) return json({ error: 'Unauthorized' }, 401);
    if (perm && !can(actor.role, perm)) return json({ error: 'Your role is not allowed to do that' }, 403);
    return fn(actor);
  };

  if (pathname === '/api/health' && m === 'GET') return health(env);
  if (pathname === '/api/posts' && m === 'GET') return getPosts(env);
  if (pathname === '/api/posts' && m === 'POST') return adminOnly(a => createPost(request, env, a), 'posts.write');
  if (pathname === '/api/admin/posts' && m === 'GET') return adminOnly(a => adminPosts(env, a), 'posts.write');
  if (pathname.startsWith('/api/posts/') && m === 'PUT') {
    const id = pathname.slice('/api/posts/'.length);
    return adminOnly(a => updatePost(id, request, env, a), 'posts.write');
  }
  if (pathname.startsWith('/api/posts/') && m === 'DELETE') {
    const id = pathname.slice('/api/posts/'.length);
    return adminOnly(a => deletePost(id, env, a, request), 'posts.delete');
  }
  if (pathname === '/api/admin/push' && m === 'GET') return adminOnly(() => pushOverview(env), 'push');
  if (pathname === '/api/admin/push' && m === 'POST') return adminOnly(a => pushManual(request, env, a), 'push');
  if (pathname === '/api/admin/import' && m === 'POST') return adminOnly(a => importPost(request, env, a), 'import');
  if (pathname === '/api/stories' && m === 'GET') return getStories(env);
  if (pathname === '/api/stories' && m === 'POST') return adminOnly(a => createStory(request, env, a), 'stories');
  if (pathname.startsWith('/api/stories/') && m === 'DELETE') {
    const id = pathname.slice('/api/stories/'.length);
    return adminOnly(a => deleteStory(id, env, a, request), 'stories');
  }
  if (pathname === '/api/admin/login' && m === 'POST') return login(request, env);
  if (pathname === '/api/admin/me' && m === 'GET') return adminOnly(a => json({ username: a.username, role: a.role, perms: PERMS[a.role] }));
  if (pathname === '/api/admin/password' && m === 'POST') return adminOnly(a => changeOwnPassword(request, env, a));
  if (pathname === '/api/admin/users' && m === 'GET') return adminOnly(() => listUsers(env), 'users');
  if (pathname === '/api/admin/users' && m === 'POST') return adminOnly(a => createUser(request, env, a), 'users');
  if (pathname.startsWith('/api/admin/users/') && m === 'PUT') return adminOnly(a => updateUser(pathname.slice(17), request, env, a), 'users');
  if (pathname.startsWith('/api/admin/users/') && m === 'DELETE') return adminOnly(a => deleteUser(pathname.slice(17), request, env, a), 'users');
  if (pathname === '/api/admin/log' && m === 'GET') return adminOnly(() => activityLog(env), 'log');
  if (pathname === '/api/upload' && m === 'POST') return adminOnly(() => upload(request, env), ['posts.write', 'stories']);
  if (pathname === '/api/follow' && m === 'POST') return follow(request, env);
  if (pathname === '/api/unfollow' && m === 'POST') return unfollow(request, env);
  if (pathname === '/api/follow/status' && m === 'GET') return followStatus(url, env);
  // Browser push replaces these in-app notifications (OneSignal); kept as empty so the frontend stays quiet
  if (pathname === '/api/notifications' && m === 'GET') return json([]);
  if (pathname === '/api/notifications/read' && m === 'POST') return json({ success: true });

  return json({ error: 'Not found' }, 404);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};
function withSecurityHeaders(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

export default {
  async fetch(request, env) { return withSecurityHeaders(await route(request, env)); }
};

async function route(request, env) {
  {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      if (url.pathname.startsWith('/uploads/')) return await serveImage(url.pathname, env);
      if (request.method === 'GET' && url.pathname.startsWith('/s/')) return await articlePage(url.pathname, env, url.origin);
      if (request.method === 'GET' && url.pathname === '/sitemap.xml') return await sitemap(env, url.origin);
      if (request.method === 'GET' && url.pathname === '/robots.txt') return robots(url.origin);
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
