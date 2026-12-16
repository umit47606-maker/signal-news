/**
 * Signal News – Admin panel
 */

const API_BASE = ''; // same origin

const loginScreen = document.getElementById('loginScreen');
const adminScreen = document.getElementById('adminScreen');
const loginError = document.getElementById('loginError');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const loginBtn = document.getElementById('loginBtn');
const logoutBtn = document.getElementById('logoutBtn');
const publishBtn = document.getElementById('publishBtn');
const captionInput = document.getElementById('caption');
const imageUrlInput = document.getElementById('imageUrl');
const sectionInput = document.getElementById('section');

// ---------- Photo picker ----------
const dropzone = document.getElementById('dropzone');
const photoFile = document.getElementById('photoFile');
const photoPreview = document.getElementById('photoPreview');
const photoImg = document.getElementById('photoImg');
const dropHint = document.getElementById('dropHint');
let selectedPhoto = null;

function setPhoto(file) {
  if (file && !/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
    alert('Please choose a JPG, PNG, WEBP or GIF image.');
    return;
  }
  if (file && file.size > 15 * 1024 * 1024) {
    alert('That photo is over 15 MB. Please choose a smaller one.');
    return;
  }
  if (photoImg.src.startsWith('blob:')) URL.revokeObjectURL(photoImg.src);
  selectedPhoto = file || null;
  photoPreview.hidden = !file;
  dropHint.hidden = !!file;
  if (file) photoImg.src = URL.createObjectURL(file);
  else { photoFile.value = ''; photoImg.removeAttribute('src'); }
}

dropzone.addEventListener('click', e => { if (!e.target.closest('#removePhoto')) photoFile.click(); });
dropzone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); photoFile.click(); } });
photoFile.addEventListener('change', () => setPhoto(photoFile.files[0]));
document.getElementById('removePhoto').addEventListener('click', () => setPhoto(null));
['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove('drag'); }));
dropzone.addEventListener('drop', e => setPhoto(e.dataTransfer.files[0]));

async function uploadPhoto(file) {
  const res = await fetch(`${API_BASE}/api/upload`, {
    method: 'POST',
    headers: { 'Content-Type': file.type, Authorization: `Bearer ${getToken()}` },
    body: file
  });
  if (res.status === 401) throw Object.assign(new Error('expired'), { expired: true });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Photo upload failed');
  return data.url;
}
const successMsg = document.getElementById('successMsg');
const postList = document.getElementById('postList');
const emptyState = document.getElementById('emptyState');

function getToken() {
  return localStorage.getItem('signal_admin_token');
}

function setToken(token) {
  localStorage.setItem('signal_admin_token', token);
}

function clearToken() {
  localStorage.removeItem('signal_admin_token');
}

function showAdmin() {
  loginScreen.classList.add('hidden');
  adminScreen.classList.remove('hidden');
  loadPosts();
  loadPushDashboard();
}

function showLogin() {
  adminScreen.classList.add('hidden');
  loginScreen.classList.remove('hidden');
  passwordInput.value = '';
  loginError.classList.remove('show');
}

// Auto-login if token exists
if (getToken()) {
  showAdmin();
}

loginBtn.addEventListener('click', tryLogin);
passwordInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') tryLogin();
});

async function tryLogin() {
  loginError.classList.remove('show');
  loginBtn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: usernameInput.value.trim(),
        password: passwordInput.value
      })
    });

    const data = await res.json();
    if (!res.ok) {
      loginError.classList.add('show');
      return;
    }

    setToken(data.token);
    showAdmin();
  } catch (err) {
    alert('Cannot reach the server. Make sure the backend is running on port 3000.');
    console.error(err);
  } finally {
    loginBtn.disabled = false;
  }
}

logoutBtn.addEventListener('click', () => {
  clearToken();
  showLogin();
});

function timeAgo(ts) {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
  return Math.floor(seconds / 86400) + 'd';
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

async function loadPosts() {
  try {
    const res = await fetch(`${API_BASE}/api/posts`);
    const posts = await res.json();

    postList.innerHTML = '';
    if (posts.length === 0) {
      emptyState.style.display = 'block';
      return;
    }
    emptyState.style.display = 'none';

    posts.forEach(post => {
      const li = document.createElement('li');
      li.className = 'post-item';
      li.innerHTML = `
        <div class="post-preview">
          <strong>${escapeHtml(post.caption.substring(0, 90))}${post.caption.length > 90 ? '…' : ''}</strong>
          <div class="meta">${escapeHtml(post.section || 'News')} · ${timeAgo(post.created_at)} · ${(post.likes || 0).toLocaleString()} likes · ${post.notify_subscribers === false ? 'push skipped' : post.push_message_id ? 'push sent' : post.push_error ? 'push failed' : 'push pending / no subscribers'}</div>
        </div>
        <button class="btn btn-danger" data-id="${post.id}">Delete</button>
      `;
      postList.appendChild(li);
    });

    postList.querySelectorAll('.btn-danger').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this post permanently?')) return;
        const id = btn.getAttribute('data-id');
        await fetch(`${API_BASE}/api/posts/${id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${getToken()}` }
        });
        loadPosts();
      });
    });
  } catch (err) {
    console.error(err);
  }
}

async function loadPushDashboard() {
  try {
    const headers = { Authorization: `Bearer ${getToken()}` };
    const [statsRes, campaignsRes] = await Promise.all([
      fetch(`${API_BASE}/api/admin/push/stats`, { headers }),
      fetch(`${API_BASE}/api/admin/push/campaigns`, { headers })
    ]);
    if (statsRes.status === 401 || campaignsRes.status === 401) { clearToken(); showLogin(); return; }
    const stats = await statsRes.json();
    document.getElementById('pushFollowers').textContent = Number(stats.followers || 0).toLocaleString();
    document.getElementById('pushSubscribers').textContent = Number(stats.subscribers || 0).toLocaleString();
    document.getElementById('pushConfigNote').textContent = stats.configured ? 'OneSignal is connected. Delivery results are reported by OneSignal.' : 'Set ONESIGNAL_APP_ID and ONESIGNAL_API_KEY on the server to enable push delivery.';
    const campaigns = await campaignsRes.json();
    const list = document.getElementById('campaignList');
    list.innerHTML = campaigns.length ? campaigns.map(c => {
      const s = c.stats || {};
      const summary = c.onesignal_message_id ? `Successful: ${s.successful ?? 'pending'} · Failed: ${s.failed ?? 'pending'} · Received: ${s.received ?? 'pending'}` : 'Delivery stats unavailable';
      return `<li class="campaign-item"><strong>${escapeHtml(c.title)} <small>(${escapeHtml(c.type)})</small></strong><small>${escapeHtml(c.message)} · ${new Date(c.created_at).toLocaleString()}</small><small>${c.recipients} subscribers · ${summary}</small>${c.onesignal_message_id ? `<button type="button" class="btn btn-secondary refresh-metrics" data-id="${escapeHtml(c.id)}" style="margin-top:8px;padding:6px 10px;font-size:.8rem">Refresh stats</button>` : ''}</li>`;
    }).join('') : '';
    document.getElementById('campaignEmpty').style.display = campaigns.length ? 'none' : 'block';
    list.querySelectorAll('.refresh-metrics').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true;
      try { await fetch(`${API_BASE}/api/admin/push/campaigns/${encodeURIComponent(button.dataset.id)}/stats`, { headers }); await loadPushDashboard(); }
      finally { button.disabled = false; }
    }));
  } catch (error) { console.error('Push dashboard load failed', error); }
}

async function sendCampaign(type) {
  const status = document.getElementById('campaignStatus');
  const buttons = [document.getElementById('sendCampaignBtn'), document.getElementById('sendBreakingBtn')];
  buttons.forEach(button => button.disabled = true);
  status.textContent = 'Sending…';
  try {
    const res = await fetch(`${API_BASE}/api/admin/push/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
      body: JSON.stringify({ title: document.getElementById('campaignTitle').value, message: document.getElementById('campaignMessage').value, url: document.getElementById('campaignUrl').value || '/', type })
    });
    const data = await res.json();
    if (res.status === 401) { clearToken(); showLogin(); return; }
    if (!res.ok) throw new Error(data.error || 'Notification send failed');
    status.textContent = `Sent to ${data.recipients} subscribers.`;
    await loadPushDashboard();
  } catch (error) { status.textContent = error.message; }
  finally { buttons.forEach(button => button.disabled = false); }
}
document.getElementById('sendCampaignBtn').addEventListener('click', () => sendCampaign('campaign'));
document.getElementById('sendBreakingBtn').addEventListener('click', () => sendCampaign('breaking'));

publishBtn.addEventListener('click', async () => {
  const caption = captionInput.value.trim();
  if (!caption) {
    alert('Please write a caption.');
    return;
  }

  publishBtn.disabled = true;
  publishBtn.textContent = selectedPhoto ? 'Uploading photo…' : 'Publishing…';
  try {
    let imageUrl = imageUrlInput.value.trim() || null;
    if (selectedPhoto) imageUrl = await uploadPhoto(selectedPhoto);
    const res = await fetch(`${API_BASE}/api/posts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken()}`
      },
      body: JSON.stringify({
        caption,
        imageUrl,
        section: sectionInput.value,
        notifySubscribers: document.getElementById('notifySubscribers').checked
      })
    });

    if (res.status === 401) {
      clearToken();
      showLogin();
      alert('Session expired. Please log in again.');
      return;
    }

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || 'Failed to publish');
      return;
    }

    captionInput.value = '';
    imageUrlInput.value = '';
    setPhoto(null);
    successMsg.classList.add('show');
    setTimeout(() => successMsg.classList.remove('show'), 3000);
    loadPosts();
  } catch (err) {
    if (err.expired) {
      clearToken();
      showLogin();
      alert('Session expired. Please log in again.');
    } else {
      alert(err.message && err.message !== 'Failed to fetch' ? err.message : 'Could not reach the server.');
    }
    console.error(err);
  } finally {
    publishBtn.disabled = false;
    publishBtn.textContent = 'Publish Post';
  }
});
