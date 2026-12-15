/**
 * Signal News – Public feed
 * Talks to the real backend API
 */

const API_BASE = window.location.origin.includes('localhost') || window.location.protocol === 'file:'
  ? 'http://localhost:3000'
  : ''; // same origin when served by the backend

// ---------- Helpers ----------
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3200);
}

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

function getFollowerToken() {
  return localStorage.getItem('signal_follower_token');
}

function setFollowerToken(token) {
  localStorage.setItem('signal_follower_token', token);
}

// ---------- Follow logic ----------
const followBtn = document.getElementById('followBtn');
const statusBar = document.getElementById('statusBar');

async function checkFollowStatus() {
  const token = getFollowerToken();
  if (!token) {
    updateFollowUI(false);
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/api/follow/status?token=${encodeURIComponent(token)}`);
    const data = await res.json();
    updateFollowUI(data.following);
  } catch {
    updateFollowUI(false);
  }
}

function updateFollowUI(isFollowing) {
  if (isFollowing) {
    followBtn.textContent = 'Following';
    followBtn.classList.add('following');
    statusBar.textContent = '✓ You are following Signal News. You will receive notifications for new posts.';
    statusBar.classList.add('visible');
  } else {
    followBtn.textContent = 'Follow';
    followBtn.classList.remove('following');
    statusBar.classList.remove('visible');
  }
}

followBtn.addEventListener('click', async () => {
  const token = getFollowerToken();
  const currentlyFollowing = followBtn.classList.contains('following');

  followBtn.disabled = true;

  try {
    if (currentlyFollowing) {
      await fetch(`${API_BASE}/api/unfollow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: token })
      });
      updateFollowUI(false);
      showToast('Unfollowed. Notifications turned off.');
    } else {
      const res = await fetch(`${API_BASE}/api/follow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: token || undefined })
      });
      const data = await res.json();
      if (data.followerToken) {
        setFollowerToken(data.followerToken);
      }
      updateFollowUI(true);
      showToast('You are now following Signal News!');
    }
  } catch (err) {
    showToast('Could not connect to server. Is the backend running?');
    console.error(err);
  } finally {
    followBtn.disabled = false;
  }
});

// ---------- Feed ----------
async function loadFeed() {
  const feed = document.getElementById('feed');
  try {
    const res = await fetch(`${API_BASE}/api/posts`);
    if (!res.ok) throw new Error('Failed to load posts');
    const posts = await res.json();

    if (posts.length === 0) {
      feed.innerHTML = `<div class="empty-feed">No posts yet. Check back soon.</div>`;
      return;
    }

    feed.innerHTML = '';
    posts.forEach(post => {
      const imageHtml = post.image_url
        ? `<img class="post-image" src="${escapeHtml(post.image_url)}" alt="Post image" onerror="this.outerHTML='<div class=\\'post-image placeholder\\'>Image not available</div>'" />`
        : `<div class="post-image placeholder">News Image Placeholder</div>`;

      const article = document.createElement('article');
      article.className = 'post';
      article.innerHTML = `
        <div class="post-header">
          <div class="avatar">SN</div>
          <div class="post-user">signalnews</div>
          <div class="post-time">${timeAgo(post.created_at)}</div>
        </div>
        ${imageHtml}
        <div class="post-actions">
          <button class="action-btn" title="Like">♡</button>
          <button class="action-btn" title="Comment">💬</button>
          <button class="action-btn" title="Share">➤</button>
        </div>
        <div class="post-likes">${(post.likes || 0).toLocaleString()} likes</div>
        <div class="post-caption">
          <strong>signalnews</strong>
          ${escapeHtml(post.caption)}
        </div>
      `;
      feed.appendChild(article);
    });
  } catch (err) {
    feed.innerHTML = `<div class="empty-feed">Could not load posts.<br>Make sure the backend is running.</div>`;
    console.error(err);
  }
}

// ---------- Notifications check ----------
async function checkNotifications() {
  const token = getFollowerToken();
  if (!token) return;

  try {
    const res = await fetch(`${API_BASE}/api/notifications?token=${encodeURIComponent(token)}`);
    const notifs = await res.json();
    if (notifs.length > 0) {
      const latest = notifs[0];
      showToast('🔔 ' + (latest.message || 'New post published!'));

      // Mark as read
      await fetch(`${API_BASE}/api/notifications/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: token, ids: notifs.map(n => n.id) })
      });
    }
  } catch {
    // silent
  }
}

// Init
checkFollowStatus();
loadFeed();
setTimeout(checkNotifications, 600);
