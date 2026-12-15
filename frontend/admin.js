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
          <div class="meta">${escapeHtml(post.section || 'News')} · ${timeAgo(post.created_at)} · ${(post.likes || 0).toLocaleString()} likes</div>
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
        section: sectionInput.value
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
