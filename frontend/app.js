/**
 * Naija Signal – Public feed
 * Talks to the real backend API
 */

const API_BASE = ''; // same origin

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
    statusBar.textContent = '✓ You are following Naija Signal. We will notify you about new posts.';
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
      showToast('You are now following Naija Signal!');
    }
  } catch (err) {
    showToast('Could not connect to server. Is the backend running?');
    console.error(err);
  } finally {
    followBtn.disabled = false;
  }
});

// ---------- Stories (section filters) ----------
const SECTIONS = [
  { key: 'updates',  label: 'Updates',  img: 'img/updates.png' },
  { key: 'news',     label: 'News',     img: 'img/news.png' },
  { key: 'signal',   label: 'Naija Signal', img: 'img/signal.png' },
  { key: 'features', label: 'Features', img: 'img/features.png' },
  { key: 'trends',   label: 'Trends',   img: 'img/trends.png' }
];
let allPosts = [];
let activeSection = null;

const storiesEl = document.getElementById('stories');
storiesEl.innerHTML = SECTIONS.map(s => `
  <button class="story" data-key="${s.key}">
    <div class="ring"><img src="${s.img}" alt="" /></div>
    <span>${s.label}</span>
  </button>`).join('');
storiesEl.addEventListener('click', e => {
  const btn = e.target.closest('.story');
  if (!btn) return;
  const key = btn.dataset.key;
  activeSection = activeSection === key ? null : key;
  storiesEl.querySelectorAll('.story').forEach(b => b.classList.toggle('active', b.dataset.key === activeSection));
  renderFeed();
});

// ---------- Local likes / saves ----------
const store = {
  get: k => JSON.parse(localStorage.getItem(k) || '[]'),
  toggle(k, id) {
    const list = this.get(k);
    const i = list.indexOf(id);
    i >= 0 ? list.splice(i, 1) : list.push(id);
    localStorage.setItem(k, JSON.stringify(list));
    return i < 0;
  }
};

const ICON = {
  heart: '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3 5 6.4 5c2 0 3.5 1.1 4.6 2.7h2C14.1 6.1 15.6 5 17.6 5 21 5 22.8 8.6 21.5 11.8 19.5 16.4 12 21 12 21z"/></svg>',
  comment: '<svg viewBox="0 0 24 24"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 20.5l1.6-5A8.5 8.5 0 1 1 21 11.5z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M22 3 11 14M22 3l-7 18-4-7-7-4 18-7z"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>'
};

function renderPost(post, i) {
  const liked = store.get('ns_liked').includes(post.id);
  const saved = store.get('ns_saved').includes(post.id);
  const likes = (post.likes || 0) + (liked ? 1 : 0);
  const media = post.image_url
    ? `<img class="post-image" loading="lazy" src="${escapeHtml(post.image_url)}" alt="" onerror="this.outerHTML='<div class=\'post-image placeholder\'>Image not available</div>'" />`
    : `<div class="text-card">${escapeHtml(post.caption.length > 140 ? post.caption.slice(0, 137) + '…' : post.caption)}</div>`;
  const long = post.caption.length > 140 && post.image_url;
  const caption = long
    ? `${escapeHtml(post.caption.slice(0, 120))}<span class="dots">… </span><button class="more">more</button><span class="rest" hidden>${escapeHtml(post.caption.slice(120))}</span>`
    : escapeHtml(post.caption);

  const el = document.createElement('article');
  el.className = 'post';
  el.dataset.id = post.id;
  el.style.animationDelay = Math.min(i, 6) * 60 + 'ms';
  el.innerHTML = `
    <div class="post-header">
      <div class="avatar"><img src="img/logo.png" alt="" /></div>
      <div>
        <div class="post-user">naijasignal <span class="tick"></span></div>
        <div class="post-sub">News · Trends · Updates</div>
      </div>
      <div class="post-time">${timeAgo(post.created_at)}</div>
    </div>
    <div class="media">${media}
      <div class="heart-pop">${ICON.heart}</div>
    </div>
    <div class="post-actions">
      <button class="action-btn like ${liked ? 'liked' : ''}" title="Like">${ICON.heart}</button>
      <button class="action-btn comment" title="Comment">${ICON.comment}</button>
      <button class="action-btn share" title="Share">${ICON.share}</button>
      <button class="action-btn spacer save ${saved ? 'saved' : ''}" title="Save">${ICON.save}</button>
    </div>
    <div class="post-likes"><span class="n">${likes.toLocaleString()}</span> likes</div>
    ${post.image_url ? `<div class="post-caption"><strong>naijasignal</strong>${caption}</div>` : ''}
    <div class="post-foot">${new Date(post.created_at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · WAT</div>
  `;

  const likeBtn = el.querySelector('.like');
  const nEl = el.querySelector('.n');
  const doLike = (forceOn) => {
    const isLiked = likeBtn.classList.contains('liked');
    if (forceOn && isLiked) return;
    const now = store.toggle('ns_liked', post.id);
    likeBtn.classList.toggle('liked', now);
    nEl.textContent = ((post.likes || 0) + (now ? 1 : 0)).toLocaleString();
  };
  likeBtn.onclick = () => doLike(false);
  const media_ = el.querySelector('.media');
  media_.ondblclick = () => {
    doLike(true);
    const h = el.querySelector('.heart-pop');
    h.classList.remove('go'); void h.offsetWidth; h.classList.add('go');
  };
  el.querySelector('.save').onclick = e => {
    const now = store.toggle('ns_saved', post.id);
    e.currentTarget.classList.toggle('saved', now);
    showToast(now ? 'Saved' : 'Removed from saved');
  };
  el.querySelector('.comment').onclick = () => showToast('Comments are coming soon');
  el.querySelector('.share').onclick = async () => {
    const data = { title: 'Naija Signal', text: post.caption.slice(0, 120), url: location.origin };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(location.origin); showToast('Link copied'); }
    } catch {}
  };
  const more = el.querySelector('.more');
  if (more) more.onclick = () => {
    el.querySelector('.dots').remove();
    el.querySelector('.rest').hidden = false;
    more.remove();
  };
  return el;
}

function renderFeed() {
  const feed = document.getElementById('feed');
  const note = document.getElementById('filterNote');
  const sec = SECTIONS.find(s => s.key === activeSection);
  let posts = allPosts;
  if (sec && sec.key !== 'signal') posts = posts.filter(p => p.caption.toLowerCase().includes(sec.key));
  note.classList.toggle('visible', !!sec);
  if (sec) note.innerHTML = `Showing ${escapeHtml(sec.label)}<button onclick="document.querySelector('.story.active').click()">Clear</button>`;

  feed.innerHTML = '';
  if (posts.length === 0) {
    feed.innerHTML = `<div class="empty-feed">${sec ? 'Nothing in ' + escapeHtml(sec.label) + ' yet.' : 'No posts yet. Check back soon.'}</div>`;
    return;
  }
  posts.forEach((p, i) => feed.appendChild(renderPost(p, i)));
}

async function loadFeed() {
  const feed = document.getElementById('feed');
  try {
    const res = await fetch(`${API_BASE}/api/posts`);
    if (!res.ok) throw new Error('Failed to load posts');
    allPosts = await res.json();
    document.getElementById('statPosts').textContent = allPosts.length.toLocaleString();
    renderFeed();
  } catch (err) {
    feed.innerHTML = `<div class="empty-feed">Could not load posts. Please try again.</div>`;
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
