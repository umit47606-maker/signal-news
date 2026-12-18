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
function showApp() { $('login').hidden = true; $('app').hidden = false; go('overview'); }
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
const TABS = ['overview', 'post', 'stories', 'push', 'manage', 'import'];
function go(tab) {
  TABS.forEach(t => ($('tab-' + t).hidden = t !== tab));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  window.scrollTo(0, 0);
  if (tab === 'overview' || tab === 'manage') loadPosts();
  if (tab === 'overview' || tab === 'stories') loadStories();
  if (tab === 'overview') loadFollowers();
  if (tab === 'push') loadPushTab();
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
  const p = { file: null,
    clear() { if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); p.file = null; input.value = '';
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
function postRow(p, withView) {
  const li = document.createElement('li'); li.className = 'item';
  const sec = p.section || 'News';
  const thumb = p.image_url ? `style="background-image:url('${esc(p.image_url).replace(/'/g, '%27')}')"` : '';
  li.innerHTML = `<div class="th" ${thumb}>${p.image_url ? '' : p.video_url ? '▶' : '📰'}</div>
    <div class="tx"><b>${esc((p.caption || '').split('\n')[0].slice(0, 90))}</b>
    <span>${esc(sec)}${p.video_url ? ' · video' : ''} · ${ago(p.created_at)}</span></div>
    <div class="acts">${withView ? `<a class="btn alt small" href="/#post-${esc(p.id)}" target="_blank" rel="noopener">View</a>` : ''}
    <button class="btn danger small">Delete</button></div>`;
  li.querySelector('.danger').onclick = async () => {
    if (!confirm('Delete this post permanently?')) return;
    try { await api('/api/posts/' + p.id, { method: 'DELETE' }); flash('Post deleted'); loadPosts(); } catch (e) { flash(e.message, true); }
  };
  return li;
}
async function loadPosts() {
  try {
    const posts = await (await fetch('/api/posts')).json();
    $('sPosts').textContent = posts.length;
    const fill = (el, list) => { el.innerHTML = ''; list.length ? list.forEach(p => el.appendChild(postRow(p, true))) : (el.innerHTML = '<li class="muted">No posts yet.</li>'); };
    fill($('recentList'), posts.slice(0, 5)); fill($('postList'), posts);
  } catch { flash('Could not load posts', true); }
}
async function loadFollowers() {
  try { $('sFollowers').textContent = (await (await fetch('/api/health')).json()).followers; } catch {}
}

$('publishBtn').onclick = async () => {
  const caption = $('caption').value.trim();
  if (!caption) return flash('Please write the story first.', true);
  const btn = $('publishBtn'); btn.disabled = true; btn.textContent = 'Publishing…';
  try {
    const imageUrl = postPhoto.file ? await upload(postPhoto.file) : null;
    const notify = $('notify').checked;
    const out = await postJson('/api/posts', { caption, imageUrl, videoUrl: $('videoUrl').value.trim() || null, section: $('section').value,
      notify, notifyTitle: $('notifyTitle').value.trim(), notifyMessage: $('notifyMsg').value.trim() });
    $('caption').value = ''; $('videoUrl').value = ''; postPhoto.clear();
    $('notify').checked = false; $('notifyBox').hidden = true; $('notifyTitle').value = ''; $('notifyMsg').value = '';
    const note = !notify ? '' : out.push?.sent ? ' Notification sent.' : ' Published, but the notification was not sent: ' + (out.push?.error || 'unknown error');
    flash('Published. It is live on the website.' + note, notify && !out.push?.sent); go('overview');
  } catch (e) { flash(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Publish post'; }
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
