/** Naija Signal admin dashboard (same-origin API) */
const $ = id => document.getElementById(id);
const getToken = () => localStorage.getItem('signal_admin_token');
const esc = t => { const d = document.createElement('div'); d.textContent = t ?? ''; return d.innerHTML; };

function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

function flash(text, bad) {
  const f = $('flash');
  f.textContent = text; f.className = 'msg ' + (bad ? 'err' : 'ok'); f.hidden = false;
  clearTimeout(flash.t); flash.t = setTimeout(() => (f.hidden = true), 4000);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { Authorization: `Bearer ${getToken()}`, ...(opts.headers || {}) } });
  if (res.status === 401) { signOut(); throw new Error('Session expired. Please sign in again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
const postJson = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// ---------- Sign in / out ----------
function showApp() { $('login').hidden = true; $('app').hidden = false; applyRole().then(() => go('overview')); }
async function applyRole() {
  try { ME = await api('/api/admin/me'); ME.perms = Array.isArray(ME.perms) ? ME.perms : []; } catch { return; }
  $('whoami').textContent = `${ME.username} · ${ME.role === 'super' ? 'owner' : ME.role}`;
  document.querySelectorAll('#nav [data-perm]').forEach(b => (b.hidden = !ME.perms.includes(b.dataset.perm)));
  document.querySelectorAll('#nav [data-role-not]').forEach(b => (b.hidden = ME.role === b.dataset.roleNot));
  const canPublish = ME.perms.includes('posts.publish');
  [...$('status').options].forEach(o => (o.hidden = o.disabled = !canPublish && o.value !== 'draft'));
  if (!canPublish) $('status').value = 'draft';
  ['breaking', 'pinned'].forEach(id => ($(id).closest('label').hidden = !canPublish));
  document.querySelectorAll('[data-go="stories"], [data-go="manage"]').forEach(b => { if (b.dataset.go === 'stories') b.hidden = !ME.perms.includes('stories'); });
  syncPostForm();
}
function signOut() {
  localStorage.removeItem('signal_admin_token');
  $('app').hidden = true; $('login').hidden = false; $('password').value = '';
}
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('loginError').hidden = true; $('loginBtn').disabled = true;
  try {
    const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('username').value.trim(), password: $('password').value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Sign in failed');
    localStorage.setItem('signal_admin_token', data.token);
    showApp();
  } catch (err) {
    $('loginError').textContent = err.message; $('loginError').hidden = false;
  } finally { $('loginBtn').disabled = false; }
});
$('logoutBtn').onclick = signOut;

// ---------- Tabs ----------
const TABS = ['overview', 'post', 'stories', 'push', 'manage', 'team', 'activity', 'account', 'import'];
let ME = { role: 'super', perms: [] };
function go(tab) {
  TABS.forEach(t => ($('tab-' + t).hidden = t !== tab));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  window.scrollTo(0, 0);
  if (tab === 'overview' || tab === 'manage') loadPosts();
  if (tab === 'overview' || tab === 'stories') loadStories();
  if (tab === 'overview') loadFollowers();
  if (tab === 'push') loadPushTab();
  if (tab === 'team') loadTeam();
  if (tab === 'activity') loadLog();
}
$('nav').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.tab); });
document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });

// ---------- Photo picker (shrinks big photos so they fit the free database) ----------
async function prepImage(file) {
  if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) throw new Error('Please choose a JPG, PNG, WEBP or GIF image.');
  if (file.size <= 450 * 1024) return file;
  if (file.type === 'image/gif') throw new Error('This GIF is over 500 KB. Use a smaller GIF or a JPG.');
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  for (let q = 0.85; q >= 0.4; q -= 0.1) {
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 480 * 1024) return blob;
    scale *= 0.85;
  }
  throw new Error('Could not shrink this photo enough. Try a smaller one.');
}

function picker(id) {
  const box = $(id), input = box.querySelector('input'), img = box.querySelector('img'),
        hint = box.querySelector('.drop-hint'), rm = box.querySelector('.rm');
  const p = { file: null, preset: null,
    show(url) { p.preset = url; img.src = url; img.hidden = rm.hidden = false; hint.hidden = true; },
    clear() { if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); p.file = null; p.preset = null; input.value = '';
      img.hidden = rm.hidden = true; hint.hidden = false; img.removeAttribute('src'); } };
  input.onchange = async () => {
    const f = input.files[0]; if (!f) return;
    try {
      const out = await prepImage(f);
      p.clear(); p.file = out; img.src = URL.createObjectURL(out); img.hidden = rm.hidden = false; hint.hidden = true;
    } catch (err) { p.clear(); flash(err.message, true); }
  };
  rm.onclick = e => { e.preventDefault(); e.stopPropagation(); p.clear(); };
  return p;
}
const postPhoto = picker('postDrop'), storyPhoto = picker('storyDrop');

async function upload(file) {
  return (await api('/api/upload', { method: 'POST', headers: { 'Content-Type': file.type }, body: file })).url;
}

// ---------- Posts ----------
let editingId = null, postsCache = [];
const STATUS_LABEL = { published: 'Live', draft: 'Draft', scheduled: 'Scheduled', archived: 'Archived' };
const putJson = (path, body) => api(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function toLocalInput(ms) { const d = new Date(ms - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); }

function postRow(p) {
  const li = document.createElement('li'); li.className = 'item';
  const sec = p.section || 'News', status = p.status || 'published';
  const thumb = p.image_url ? `style="background-image:url('${esc(p.image_url).replace(/'/g, '%27')}')"` : '';
  const when = status === 'scheduled' ? `goes live ${new Date(p.publish_at).toLocaleString()}` : ago(p.created_at);
  li.innerHTML = `<div class="th" ${thumb}>${p.image_url ? '' : p.video_url ? '▶' : '📰'}</div>
    <div class="tx"><b>${esc((p.caption || '').split('\n')[0].slice(0, 90))}</b>
    <span><span class="tag ${status === 'published' ? '' : 'bad'}">${STATUS_LABEL[status] || status}</span>${p.breaking ? ' <span class="tag bad">Breaking</span>' : ''}${p.pinned ? ' <span class="tag">Pinned</span>' : ''}
    ${esc(sec)}${p.video_url ? ' · video' : ''} · ${when}</span></div>
    <div class="acts"><button class="btn alt small" data-a="edit">Edit</button>
    ${ME.perms.includes('posts.publish') ? `<button class="btn alt small" data-a="toggle">${status === 'published' ? 'Unpublish' : 'Publish'}</button>` : ''}
    ${ME.perms.includes('posts.delete') ? '<button class="btn danger small" data-a="del">Delete</button>' : ''}</div>`;
  li.querySelector('[data-a="edit"]').onclick = () => startEdit(p);
  const tg = li.querySelector('[data-a="toggle"]');
  if (tg) tg.onclick = async () => {
    try { await putJson('/api/posts/' + p.id, { status: status === 'published' ? 'draft' : 'published' }); flash(status === 'published' ? 'Unpublished. It is now a draft.' : 'Published.'); loadPosts(); }
    catch (e) { flash(e.message, true); }
  };
  const dl = li.querySelector('[data-a="del"]');
  if (dl) dl.onclick = async () => {
    if (!confirm('Delete this post permanently?')) return;
    try { await api('/api/posts/' + p.id, { method: 'DELETE' }); flash('Post deleted'); loadPosts(); } catch (e) { flash(e.message, true); }
  };
  return li;
}
async function loadPosts() {
  try {
    postsCache = await api('/api/admin/posts');
    $('sPosts').textContent = postsCache.filter(p => p.status === 'published').length + (ME.perms.includes('posts.publish') ? '' : ' (yours)');
    const fill = (el, list) => { el.innerHTML = ''; list.length ? list.forEach(p => el.appendChild(postRow(p))) : (el.innerHTML = '<li class="muted">No posts yet.</li>'); };
    fill($('recentList'), postsCache.slice(0, 5)); fill($('postList'), postsCache);
  } catch (e) { flash(e.message || 'Could not load posts', true); }
}
async function loadFollowers() {
  try { $('sFollowers').textContent = (await (await fetch('/api/health')).json()).followers; } catch {}
}

function syncPostForm() {
  const st = $('status').value;
  $('schedBox').hidden = st !== 'scheduled';
  $('notifyRow').hidden = st !== 'published';
  if (st !== 'published') { $('notify').checked = false; $('notifyBox').hidden = true; }
  $('publishBtn').textContent = editingId ? 'Save changes' : st === 'draft' ? 'Save draft' : st === 'scheduled' ? 'Schedule post' : st === 'archived' ? 'Archive post' : 'Publish post';
}
$('status').onchange = syncPostForm;

function resetPostForm() {
  editingId = null; postPhoto.clear();
  ['caption', 'videoUrl', 'notifyTitle', 'notifyMsg', 'publishAt'].forEach(id => ($(id).value = ''));
  $('status').value = 'published'; $('section').value = 'News';
  ['notify', 'breaking', 'pinned'].forEach(id => ($(id).checked = false));
  $('notifyBox').hidden = true; $('editBanner').hidden = true; $('postTitle').textContent = 'New post';
  syncPostForm();
}
function startEdit(p) {
  resetPostForm();
  editingId = p.id;
  $('caption').value = p.caption; $('section').value = p.section || 'News'; $('videoUrl').value = p.video_url || '';
  $('status').value = p.status || 'published';
  if (p.status === 'scheduled' && p.publish_at) $('publishAt').value = toLocalInput(p.publish_at);
  $('breaking').checked = !!p.breaking; $('pinned').checked = !!p.pinned;
  if (p.image_url) postPhoto.show(p.image_url);
  $('editTitle').textContent = (p.caption || '').split('\n')[0].slice(0, 60);
  $('editBanner').hidden = false; $('postTitle').textContent = 'Edit post';
  syncPostForm(); go('post');
}
document.addEventListener('click', e => { if (e.target.closest('[data-go="post"]') && editingId) resetPostForm(); });
$('cancelEdit').onclick = () => { resetPostForm(); go('manage'); };
document.querySelector('#nav [data-tab="post"]').addEventListener('click', () => { if (editingId) resetPostForm(); });

$('publishBtn').onclick = async () => {
  const caption = $('caption').value.trim();
  if (!caption) return flash('Please write the story first.', true);
  const status = $('status').value;
  let publishAt = null;
  if (status === 'scheduled') {
    publishAt = new Date($('publishAt').value).getTime();
    if (!Number.isFinite(publishAt)) return flash('Choose the date and time to publish.', true);
  }
  const wasEditing = !!editingId;
  const btn = $('publishBtn'); btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const body = { caption, section: $('section').value, videoUrl: $('videoUrl').value.trim() || null, status, publishAt,
      breaking: $('breaking').checked, pinned: $('pinned').checked,
      notify: $('notify').checked, notifyTitle: $('notifyTitle').value.trim(), notifyMessage: $('notifyMsg').value.trim() };
    if (postPhoto.file) body.imageUrl = await upload(postPhoto.file);
    else if (editingId) body.imageUrl = postPhoto.preset || null;
    const out = editingId ? await putJson('/api/posts/' + editingId, body) : await postJson('/api/posts', body);
    const note = !body.notify ? '' : out.push?.sent ? ' Notification sent.' : ' The notification was not sent: ' + (out.push?.error || 'unknown error');
    const said = { published: 'Published. It is live on the website.', draft: 'Saved as a draft. It is not public.', scheduled: 'Scheduled. It will appear automatically.', archived: 'Archived. It is hidden from the site.' }[status];
    resetPostForm();
    flash((wasEditing ? 'Changes saved.' : said) + note, body.notify && !out.push?.sent); go(wasEditing ? 'manage' : 'overview');
  } catch (e) { flash(e.message, true); }
  finally { btn.disabled = false; syncPostForm(); }
};

// ---------- Stories ----------
async function loadStories() {
  try {
    const list = await (await fetch('/api/stories')).json();
    $('sStories').textContent = list.length;
    const ul = $('storyList'); ul.innerHTML = '';
    if (!list.length) ul.innerHTML = '<li class="muted">No live stories.</li>';
    list.slice().reverse().forEach(s => {
      const left = Math.max(0, Math.ceil((s.created_at + 86400000 - Date.now()) / 3600000));
      const li = document.createElement('li'); li.className = 'item';
      li.innerHTML = `<div class="th" style="background-image:url('${esc(s.image_url).replace(/'/g, '%27')}')"></div>
        <div class="tx"><b>${esc(s.caption || '(no caption)')}</b><span>${ago(s.created_at)} · disappears in about ${left}h</span></div>
        <div class="acts"><button class="btn danger small">Delete</button></div>`;
      li.querySelector('button').onclick = async () => {
        if (!confirm('Delete this story?')) return;
        try { await api('/api/stories/' + s.id, { method: 'DELETE' }); flash('Story deleted'); loadStories(); } catch (e) { flash(e.message, true); }
      };
      ul.appendChild(li);
    });
  } catch { /* leave as is */ }
}
$('storyBtn').onclick = async () => {
  if (!storyPhoto.file) return flash('Choose a photo for the story.', true);
  const btn = $('storyBtn'); btn.disabled = true; btn.textContent = 'Posting…';
  try {
    const imageUrl = await upload(storyPhoto.file);
    await postJson('/api/stories', { imageUrl, caption: $('storyCaption').value.trim() });
    $('storyCaption').value = ''; storyPhoto.clear(); flash('Story is live for 24 hours.'); loadStories();
  } catch (e) { flash(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Post story'; }
};

// ---------- Import from the old Railway site ----------
$('impBtn').onclick = async () => {
  const btn = $('impBtn'), logEl = $('impLog');
  const log = t => { logEl.textContent += t + '\n'; logEl.scrollTop = logEl.scrollHeight; };
  logEl.hidden = false; logEl.textContent = ''; btn.disabled = true;
  let done = 0, skipped = 0, failed = 0;
  try {
    const base = $('impUrl').value.trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^/]+$/.test(base)) throw new Error('Enter the address like https://your-site.up.railway.app');
    let posts;
    const file = $('impFile').files[0];
    if (file) {
      const data = JSON.parse(await file.text());
      posts = Array.isArray(data) ? data : data.posts;
      log(`Read ${posts.length} posts from ${file.name}`);
    } else {
      log('Contacting the old site…');
      const res = await fetch(base + '/api/posts');
      if (!res.ok) throw new Error('The old site answered with an error (' + res.status + ')');
      posts = await res.json();
      log(`Found ${posts.length} posts.`);
    }
    posts.sort((a, b) => a.created_at - b.created_at);
    for (const [i, p] of posts.entries()) {
      const label = `[${i + 1}/${posts.length}] ${(p.caption || '').split('\n')[0].slice(0, 50)}`;
      try {
        let imageUrl = null;
        if (p.image_url && /^\/uploads\//.test(p.image_url)) {
          const r = await fetch(base + p.image_url);
          if (!r.ok) throw new Error('photo not available (' + r.status + ')');
          const blob = await r.blob();
          imageUrl = await upload(await prepImage(new File([blob], 'photo', { type: blob.type })));
        } else if (p.image_url && /^https:\/\//.test(p.image_url)) imageUrl = p.image_url;
        const out = await postJson('/api/admin/import', { caption: p.caption, imageUrl, section: p.section, createdAt: p.created_at });
        out.skipped ? (skipped++, log(label + '  – already here, skipped')) : (done++, log(label + '  ✓'));
      } catch (e) { failed++; log(label + '  ✗ ' + e.message); }
    }
    log(`\nFinished: ${done} imported, ${skipped} already present, ${failed} failed.` + (failed ? ' Run it again to retry the failed ones.' : ''));
    loadPosts();
  } catch (e) { log('Stopped: ' + e.message + (/fetch|network/i.test(e.message) ? ' (the old site may be down; try the db.json option)' : '')); }
  finally { btn.disabled = false; }
};

// ---------- Team (owner) ----------
async function loadTeam() {
  try {
    const list = await api('/api/admin/users');
    const ul = $('teamList'); ul.innerHTML = '';
    if (!list.length) ul.innerHTML = '<li class="muted">No team accounts yet.</li>';
    list.forEach(u => {
      const li = document.createElement('li'); li.className = 'item';
      li.innerHTML = `<div class="tx"><b>${esc(u.username)}</b><span><span class="tag ${u.status === 'active' ? '' : 'bad'}">${esc(u.status)}</span> ${esc(u.role)} · ${u.last_login ? 'last sign-in ' + ago(u.last_login) : 'never signed in'}</span></div>
        <div class="acts"><button class="btn alt small" data-a="role">Make ${u.role === 'editor' ? 'journalist' : 'editor'}</button>
        <button class="btn alt small" data-a="sus">${u.status === 'active' ? 'Suspend' : 'Reactivate'}</button>
        <button class="btn alt small" data-a="pw">Reset password</button>
        <button class="btn danger small" data-a="del">Delete</button></div>`;
      const act = (sel, fn) => (li.querySelector(`[data-a="${sel}"]`).onclick = async () => { try { await fn(); loadTeam(); } catch (e) { flash(e.message, true); } });
      act('role', async () => { await putJson('/api/admin/users/' + u.id, { role: u.role === 'editor' ? 'journalist' : 'editor' }); flash('Role changed'); });
      act('sus', async () => { await putJson('/api/admin/users/' + u.id, { status: u.status === 'active' ? 'suspended' : 'active' }); flash(u.status === 'active' ? 'Suspended. They are signed out now.' : 'Reactivated'); });
      act('pw', async () => { const pw = prompt(`New password for ${u.username} (at least 10 characters):`); if (pw) { await putJson('/api/admin/users/' + u.id, { password: pw }); flash('Password reset. Tell them privately.'); } });
      act('del', async () => { if (confirm(`Delete the account ${u.username}? Their stories stay on the site.`)) { await api('/api/admin/users/' + u.id, { method: 'DELETE' }); flash('Account deleted'); } });
      ul.appendChild(li);
    });
  } catch (e) { flash(e.message, true); }
}
$('tCreate').onclick = async () => {
  const btn = $('tCreate'); btn.disabled = true;
  try {
    await postJson('/api/admin/users', { username: $('tUser').value, password: $('tPass').value, role: $('tRole').value });
    $('tUser').value = ''; $('tPass').value = ''; flash('Account created. Give them the username and password privately.'); loadTeam();
  } catch (e) { flash(e.message, true); } finally { btn.disabled = false; }
};
const ACTION_TEXT = { login_ok: 'signed in', login_failed: 'failed sign-in', post_create: 'created a story', post_update: 'edited a story', post_status: 'changed story status', post_delete: 'deleted a story',
  story_create: 'posted a story (24h)', story_delete: 'deleted a 24h story', push_send: 'sent a notification', push_failed: 'notification failed', user_create: 'created an account', user_update: 'changed an account', user_delete: 'deleted an account', password_change: 'changed own password' };
async function loadLog() {
  try {
    const rows = await api('/api/admin/log');
    const ul = $('logList'); ul.innerHTML = '';
    if (!rows.length) ul.innerHTML = '<li class="muted">Nothing recorded yet.</li>';
    rows.forEach(r => {
      const li = document.createElement('li'); li.className = 'item';
      const bad = /failed/.test(r.action);
      li.innerHTML = `<div class="tx"><b>${esc(r.actor || 'unknown')} ${esc(ACTION_TEXT[r.action] || r.action)}</b><span>${esc([r.target, r.detail].filter(Boolean).join(' · '))}</span><br><span>${new Date(r.at).toLocaleString()}${r.ip ? ' · ' + esc(r.ip) : ''}</span></div><span class="tag ${bad ? 'bad' : ''}">${esc(r.role || 'visitor')}</span>`;
      ul.appendChild(li);
    });
  } catch (e) { flash(e.message, true); }
}
$('pwBtn').onclick = async () => {
  try { await postJson('/api/admin/password', { current: $('pwCur').value, next: $('pwNew').value }); $('pwCur').value = ''; $('pwNew').value = ''; flash('Password changed.'); }
  catch (e) { flash(e.message, true); }
};

// ---------- Notifications ----------
$('notify').onchange = () => ($('notifyBox').hidden = !$('notify').checked);
async function loadPushTab() {
  try {
    const d = await api('/api/admin/push');
    const st = $('pushStatus');
    st.hidden = false;
    st.className = 'msg ' + (d.configured ? 'ok' : 'err');
    st.textContent = d.configured ? 'Push notifications are connected.' : 'Push is not connected yet: the ONESIGNAL_API_KEY secret is missing in Cloudflare.';
    const ul = $('pushList'); ul.innerHTML = '';
    if (!d.history.length) ul.innerHTML = '<li class="muted">Nothing sent yet.</li>';
    d.history.forEach(n => {
      const li = document.createElement('li'); li.className = 'item';
      const bad = n.status !== 'sent';
      li.innerHTML = `<div class="tx"><b>${esc(n.title)}</b><span>${esc(n.message)}</span><br><span>${ago(n.created_at)} · ${esc(n.kind)}${n.recipients != null ? ' · ' + n.recipients + ' recipients' : ''}${n.error ? ' · ' + esc(n.error) : ''}</span></div><span class="tag ${bad ? 'bad' : ''}">${esc(n.status)}</span>`;
      ul.appendChild(li);
    });
  } catch (e) { flash(e.message, true); }
}
$('pushBtn').onclick = async () => {
  const title = $('pushTitle').value.trim(), message = $('pushMsg').value.trim();
  if (!title || !message) return flash('Write a title and a message first.', true);
  if (!confirm('Send this notification to all followers now?')) return;
  const btn = $('pushBtn'); btn.disabled = true; btn.textContent = 'Sending…';
  try { await postJson('/api/admin/push', { title, message }); $('pushTitle').value = ''; $('pushMsg').value = ''; flash('Notification sent.'); loadPushTab(); }
  catch (e) { flash(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Send notification'; }
};

if (getToken()) showApp();
