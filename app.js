/**
 * Naija Signal – public news feed
 * Same-origin API: GET /api/posts, POST /api/follow, ...
 */

const API_BASE = '';
const $ = id => document.getElementById(id);

// ---------- Helpers ----------
function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.t);
  showToast.t = setTimeout(() => toast.classList.remove('show'), 3200);
}

function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getCookie(name) {
  const m = document.cookie.split('; ').find(c => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}
function setCookie(name, value, days) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${days * 86400}; Path=/; SameSite=Lax${secure}`;
}
function deleteCookie(name) {
  document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
}

$('today').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// ---------- Follow (cookie: signal_followed=true, 1 year) ----------
const FOLLOW_COOKIE = 'signal_followed';
const followBtn = $('followBtn');
const statusBar = $('statusBar');

const getToken = () => localStorage.getItem('signal_follower_token');
const setToken = t => localStorage.setItem('signal_follower_token', t);

function isFollowing() {
  return getCookie(FOLLOW_COOKIE) === 'true';
}

function updateFollowUI(following, justFollowed) {
  followBtn.textContent = following ? 'Following' : 'Follow';
  followBtn.classList.toggle('following', following);
  const msg = statusBar.querySelector('.wrap');
  if (following) {
    msg.textContent = justFollowed
      ? 'You are now following Naija Signal.'
      : 'You are following Naija Signal.';
  }
  statusBar.classList.toggle('visible', following);
}

// ---------- Push notifications (OneSignal): loaded only when someone presses Follow ----------
const ONESIGNAL_APP_ID = 'e1040dfb-4438-45cb-b435-168d00f3a915';
let pushReady;
function loadPush() {
  if (pushReady) return pushReady;
  pushReady = new Promise((resolve, reject) => {
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(async OS => {
      try { await OS.init({ appId: ONESIGNAL_APP_ID, serviceWorkerPath: 'OneSignalSDKWorker.js', notifyButton: { enable: false } }); resolve(OS); }
      catch (e) { reject(e); }
    });
    const sc = document.createElement('script');
    sc.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
    sc.defer = true; sc.onerror = () => reject(new Error('blocked'));
    document.head.appendChild(sc);
  });
  return pushReady;
}
async function askPush() {
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
  if (Notification.permission === 'denied') return showToast('Notifications are blocked in your browser settings.');
  try {
    const OS = await loadPush();
    await OS.Notifications.requestPermission();
    if (OS.User.PushSubscription.optedIn) showToast('Notifications are on. We will alert you to big stories.');
  } catch { /* offline or blocked by an ad blocker: following still works */ }
}
async function stopPush() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try { (await loadPush()).User.PushSubscription.optOut(); } catch { /* ignore */ }
}

followBtn.addEventListener('click', async () => {
  followBtn.disabled = true;
  if (!isFollowing()) {
    setCookie(FOLLOW_COOKIE, 'true', 365);
    updateFollowUI(true, true);
    showToast('You are now following Naija Signal');
    // Best effort: register for new-post notifications
    try {
      const res = await fetch(`${API_BASE}/api/follow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: getToken() || undefined })
      });
      const data = await res.json();
      if (data.followerToken) setToken(data.followerToken);
    } catch { /* cookie is the source of truth for the UI */ }
    askPush();
  } else {
    deleteCookie(FOLLOW_COOKIE);
    updateFollowUI(false);
    showToast('You unfollowed Naija Signal');
    try {
      await fetch(`${API_BASE}/api/unfollow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: getToken() })
      });
    } catch {}
    stopPush();
  }
  followBtn.disabled = false;
});

// Remember on reload
if (isFollowing()) updateFollowUI(true, false);

// ---------- Turning a caption into a news story ----------
const SECTIONS = ['News', 'Politics', 'Entertainment', 'Sports', 'Business', 'Podcast', 'Videos'];

function parsePost(post) {
  let text = (post.caption || '').trim();
  const tags = (text.match(/#[\p{L}\d_]+/gu) || []).map(t => t.slice(1).toLowerCase());
  text = text.replace(/\s*#[\p{L}\d_]+/gu, '').trim();

  let section = SECTIONS.includes(post.section) ? post.section : null;
  const prefix = text.match(/^(?:naija signal\s+)?(news|business|politics|podcast|videos|sports|entertainment|trends|updates|features)\s*[:\-–—]\s*/i);
  if (prefix) {
    if (!section) section = SECTIONS.find(s => s.toLowerCase() === prefix[1].toLowerCase());
    text = text.slice(prefix[0].length);
  }
  if (!section) section = SECTIONS.find(s => tags.includes(s.toLowerCase()));
  if (!section) {
    const lower = text.toLowerCase();
    section = SECTIONS.find(s => s !== 'News' && new RegExp('\\b' + s.toLowerCase() + '\\b').test(lower));
  }
  if (!section) section = 'News';

  let head, rest;
  const nl = text.indexOf('\n');
  const sentence = text.match(/^([\s\S]{8,140}?[.!?])(?:\s+|$)/);
  if (nl > 0 && nl <= 140) { head = text.slice(0, nl); rest = text.slice(nl + 1); }
  else if (sentence) { head = sentence[1]; rest = text.slice(sentence[0].length); }
  else if (text.length <= 140) { head = text; rest = ''; }
  else {
    const cut = text.lastIndexOf(' ', 110);
    head = text.slice(0, cut > 40 ? cut : 110) + '…';
    rest = text.slice(head.length - 1).trim();
  }
  head = head.trim().replace(/[.]$/, '');
  return { head, rest: rest.trim(), section, text };
}

// ---------- State ----------
let allPosts = [];     // newest first, each with .p (parsed)
let activeSection = 'All';
let visible = [];
let rendered = 0;
const PAGE = 8;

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

// ---------- Video helpers ----------
function ytId(u) {
  try {
    const x = new URL(u), h = x.hostname.replace(/^www\./, '');
    if (h === 'youtu.be') return x.pathname.slice(1).split('/')[0];
    if (h.endsWith('youtube.com')) {
      if (x.searchParams.get('v')) return x.searchParams.get('v');
      const m = x.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
      return m ? m[1] : null;
    }
  } catch { /* not a URL */ }
  return null;
}
function videoHtml(url, title) {
  const id = ytId(url);
  if (id && /^[\w-]{6,}$/.test(id)) {
    return `<button class="video yt" data-yt="${id}" aria-label="Play video: ${escapeHtml(title)}"><img loading="lazy" src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="" /><span class="play"></span></button>`;
  }
  return `<video class="video-file" controls preload="metadata" playsinline src="${escapeHtml(url)}"></video>`;
}
const likesLabel = (post, liked) => {
  const n = (post.likes || 0) + (liked ? 1 : 0);
  return n ? `${n.toLocaleString()} ${n === 1 ? 'like' : 'likes'}` : 'Be the first to like';
};
async function sharePost(post) {
  const data = { title: post.p.head, text: post.p.head, url: location.origin + (post.url || '/#post-' + post.id) };
  try {
    if (navigator.share) await navigator.share(data);
    else { await navigator.clipboard.writeText(data.url); showToast('Link copied'); }
  } catch { /* cancelled */ }
}

// ---------- Post card ----------
function renderPost(post, i) {
  const { head, rest, section } = post.p;
  const liked = store.get('ns_liked').includes(post.id);
  const saved = store.get('ns_saved').includes(post.id);
  const fresh = Date.now() - post.created_at < 6 * 3600 * 1000;
  const kicker = `<div class="kicker">${post.breaking ? '<span class="pill brk">Breaking</span>' : fresh ? '<span class="pill">Latest</span>' : ''}${post.pinned ? '<span class="pill pin">Pinned</span>' : ''}<button class="kick-link" data-section="${escapeHtml(section)}">${escapeHtml(section)}</button></div>`;

  let media, body = '';
  if (post.video_url || post.image_url) {
    media = post.video_url ? videoHtml(post.video_url, head) : `<img class="post-image" loading="lazy" src="${escapeHtml(post.image_url)}" alt="${escapeHtml(head)}" onerror="this.outerHTML='<div class=\\'post-image placeholder\\'>Naija Signal</div>'" />`;
    body = `<div class="story-text">${kicker}<h2 class="headline" tabindex="0" role="link">${escapeHtml(head)}</h2>${rest ? `<p class="excerpt">${escapeHtml(rest)}</p>` : ''}</div>`;
  } else {
    media = `<div class="hero"><span class="badge-logo"></span>${kicker}<h2 tabindex="0" role="link">${escapeHtml(head)}</h2></div>`;
    if (rest) body = `<div class="story-text"><p class="excerpt">${escapeHtml(rest)}</p></div>`;
  }

  const el = document.createElement('article');
  el.className = 'post';
  el.id = 'post-' + post.id;
  el.style.animationDelay = Math.min(i % PAGE, 6) * 50 + 'ms';
  el.innerHTML = `
    <div class="post-header">
      <div class="avatar"><img src="img/logo.png" alt="" /></div>
      <div>
        <div class="post-user">naijasignal <span class="tick"></span></div>
        <button class="post-sub kick-link" data-section="${escapeHtml(section)}">${escapeHtml(section)}</button>
      </div>
      <div class="post-time">${timeAgo(post.created_at)}</div>
    </div>
    <div class="media">${media}<div class="heart-pop">${ICON.heart}</div></div>
    ${body}
    <button class="read-link">Read full story →</button>
    <div class="post-actions">
      <button class="action-btn like ${liked ? 'liked' : ''}" title="Like" aria-label="Like">${ICON.heart}</button>
      <button class="action-btn comment" title="Comment" aria-label="Comment">${ICON.comment}</button>
      <button class="action-btn share" title="Share" aria-label="Share">${ICON.share}</button>
      <button class="action-btn spacer save ${saved ? 'saved' : ''}" title="Save" aria-label="Save">${ICON.save}</button>
    </div>
    <div class="post-likes">${likesLabel(post, liked)}</div>
    <div class="post-foot">${new Date(post.created_at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · WAT</div>
  `;

  // long excerpts collapse
  const ex = el.querySelector('.story-text .excerpt');
  if (ex && rest.length > 260) {
    const full = rest;
    ex.innerHTML = `${escapeHtml(full.slice(0, 220))}…<button class="more">Read more</button>`;
    ex.querySelector('.more').onclick = () => { ex.textContent = full; };
  }

  const likeBtn = el.querySelector('.like');
  const nEl = el.querySelector('.post-likes');
  const doLike = onlyOn => {
    if (onlyOn && likeBtn.classList.contains('liked')) return;
    const now = store.toggle('ns_liked', post.id);
    likeBtn.classList.toggle('liked', now);
    nEl.textContent = likesLabel(post, now);
  };
  likeBtn.onclick = () => doLike(false);
  el.querySelector('.media').ondblclick = () => {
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
  el.querySelector('.share').onclick = () => sharePost(post);
  return el;
}

// ---------- Feed rendering (infinite scroll) ----------
const feed = $('feed');

function renderMore(count = PAGE) {
  const end = Math.min(rendered + count, visible.length);
  for (; rendered < end; rendered++) feed.appendChild(renderPost(visible[rendered], rendered));
}

function applyFilter() {
  visible = activeSection === 'All' ? allPosts : allPosts.filter(p => p.p.section === activeSection);
  feed.innerHTML = '';
  rendered = 0;
  $('filterNote').classList.toggle('visible', activeSection !== 'All');
  $('filterNote').innerHTML = activeSection === 'All' ? '' :
    `Showing ${escapeHtml(activeSection)} · ${visible.length} ${visible.length === 1 ? 'story' : 'stories'}<button id="clearFilter">Show all</button>`;
  if (activeSection !== 'All') $('clearFilter').onclick = () => setSection('All');

  if (!visible.length) {
    feed.innerHTML = `<div class="empty-feed">${allPosts.length ? 'Nothing here yet.' : 'No stories yet. Check back soon.'}</div>`;
    return;
  }
  renderMore();
}

function renderTabs() {
  const names = ['Home', ...SECTIONS];
  const selected = activeSection === 'All' ? 'Home' : activeSection;
  $('tabs').innerHTML = names.map(n => `<button class="tab ${n === selected ? 'active' : ''}" data-s="${n === 'Home' ? 'All' : n}">${n}</button>`).join('');
}
$('tabs').addEventListener('click', e => {
  const t = e.target.closest('.tab');
  if (t) setSection(t.dataset.s);
});
function setSection(s) {
  activeSection = s;
  renderTabs();
  applyFilter();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

new IntersectionObserver(entries => {
  if (entries[0].isIntersecting && rendered < visible.length) renderMore();
}, { rootMargin: '600px' }).observe($('sentinel'));

function renderLatest() {
  $('latestList').innerHTML = allPosts.slice(0, 5).map(p =>
    `<li data-id="${p.id}"><div>${escapeHtml(p.p.head)}<small>${escapeHtml(p.p.section)} · ${timeAgo(p.created_at)}</small></div></li>`).join('');
}
$('latestList').addEventListener('click', e => {
  const li = e.target.closest('li');
  if (li) jumpTo(li.dataset.id);
});

function jumpTo(id) {
  const post = allPosts.find(p => p.id === id);
  if (!post) return;
  if (activeSection !== 'All' && post.p.section !== activeSection) { activeSection = 'All'; renderTabs(); applyFilter(); }
  const idx = visible.findIndex(p => p.id === id);
  if (idx >= rendered) renderMore(idx - rendered + 1);
  const el = $('post-' + id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

async function loadFollowerCount() {
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (!res.ok) return;
    const data = await res.json();
    $('statFollowers').textContent = Number(data.followers || 0).toLocaleString();
  } catch { /* keep default 0 */ }
}

async function loadFeed() {
  try {
    const res = await fetch(`${API_BASE}/api/posts`);
    if (!res.ok) throw new Error('Failed to load posts');
    const posts = await res.json();
    allPosts = posts.sort((a, b) => (b.pinned || 0) - (a.pinned || 0) || b.created_at - a.created_at).map(p => ({ ...p, p: parsePost(p) }));
    $('statPosts').textContent = allPosts.length.toLocaleString();
    renderTabs();
    renderLatest();
    if (!allPosts.length) $('latestList').innerHTML = '<li class="empty-latest">No headlines yet. Check back soon.</li>';
    applyFilter();
    if (location.hash.startsWith('#post-')) setTimeout(() => openReader(location.hash.slice(6)), 300);
  } catch (err) {
    feed.innerHTML = '<div class="empty-feed">Could not load stories. Please try again.</div>';
    console.error(err);
  }
}

// ---------- Search ----------
const searchEl = $('search');
const searchInput = $('searchInput');
const resultsEl = $('searchResults');
let selected = -1;
let currentResults = [];

function openSearch() {
  searchEl.hidden = false;
  document.body.style.overflow = 'hidden';
  searchInput.focus();
  runSearch();
}
function closeSearch() {
  searchEl.hidden = true;
  document.body.style.overflow = '';
}

function highlight(text, terms) {
  let html = escapeHtml(text);
  terms.forEach(t => {
    const safe = escapeHtml(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (safe) html = html.replace(new RegExp(`(${safe})(?![^<]*>)`, 'gi'), '<mark>$1</mark>');
  });
  return html;
}

function runSearch() {
  const q = searchInput.value.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  selected = -1;

  if (!terms.length) {
    currentResults = allPosts.slice(0, 6);
    resultsEl.innerHTML = allPosts.length
      ? `<div class="search-count">Latest stories</div>${currentResults.map((p, i) => resultHtml(p, [], i)).join('')}`
      : '<div class="search-empty">No stories to search yet.</div>';
    return;
  }
  currentResults = allPosts.filter(p => {
    const hay = (p.caption + ' ' + p.p.section).toLowerCase();
    return terms.every(t => hay.includes(t));
  });
  resultsEl.innerHTML = currentResults.length
    ? `<div class="search-count">${currentResults.length} ${currentResults.length === 1 ? 'result' : 'results'}</div>${currentResults.map((p, i) => resultHtml(p, terms, i)).join('')}`
    : `<div class="search-empty">No stories match “${escapeHtml(searchInput.value.trim())}”.<br>Try a different word.</div>`;
}

function resultHtml(p, terms, i) {
  const thumb = p.image_url ? `style="background-image:url('${escapeHtml(p.image_url).replace(/'/g, '%27')}')"` : '';
  return `<div class="result" data-i="${i}"><div class="thumb" ${thumb}></div>
    <div><b>${highlight(p.p.head, terms)}</b><small>${escapeHtml(p.p.section)} · ${timeAgo(p.created_at)}</small></div></div>`;
}

function pick(i) {
  const p = currentResults[i];
  if (!p) return;
  closeSearch();
  jumpTo(p.id);
}

function moveSel(d) {
  const items = resultsEl.querySelectorAll('.result');
  if (!items.length) return;
  selected = (selected + d + items.length) % items.length;
  items.forEach((el, i) => el.classList.toggle('sel', i === selected));
  items[selected].scrollIntoView({ block: 'nearest' });
}

$('searchBtn').onclick = openSearch;
$('searchClose').onclick = closeSearch;
searchEl.addEventListener('mousedown', e => { if (e.target === searchEl) closeSearch(); });
searchInput.addEventListener('input', runSearch);
resultsEl.addEventListener('click', e => {
  const r = e.target.closest('.result');
  if (r) pick(+r.dataset.i);
});
document.addEventListener('keydown', e => {
  const typing = /input|textarea/i.test(document.activeElement.tagName);
  if (e.key === '/' && !typing && searchEl.hidden) { e.preventDefault(); openSearch(); }
  else if (e.key === 'Escape' && !searchEl.hidden) closeSearch();
  else if (!searchEl.hidden && e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); }
  else if (!searchEl.hidden && e.key === 'ArrowUp') { e.preventDefault(); moveSel(-1); }
  else if (!searchEl.hidden && e.key === 'Enter') pick(selected >= 0 ? selected : 0);
});

// ---------- Notifications ----------
async function checkNotifications() {
  const token = getToken();
  if (!token) return;
  try {
    const res = await fetch(`${API_BASE}/api/notifications?token=${encodeURIComponent(token)}`);
    const notifs = await res.json();
    if (notifs.length > 0) {
      showToast('🔔 ' + (notifs[0].message || 'New story published'));
      await fetch(`${API_BASE}/api/notifications/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: token, ids: notifs.map(n => n.id) })
      });
    }
  } catch { /* silent */ }
}

loadFeed();
loadFollowerCount();
setTimeout(checkNotifications, 800);


// ---------- Pressable everything: delegated clicks ----------
function postIdFrom(node) {
  const a = node.closest('article.post');
  return a ? a.id.slice(5) : null;
}
document.addEventListener('click', e => {
  const yt = e.target.closest('.video.yt');
  if (yt) {
    const f = document.createElement('iframe');
    f.src = `https://www.youtube-nocookie.com/embed/${yt.dataset.yt}?autoplay=1&rel=0`;
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true; f.className = 'video yt-frame'; f.title = 'Video';
    yt.replaceWith(f);
    return;
  }
  const kick = e.target.closest('.kick-link');
  if (kick) { closeReader(); setSection(kick.dataset.section); return; }
  const open = e.target.closest('#feed .headline, #feed .hero h2, #feed .read-link');
  if (open) { const id = postIdFrom(open); if (id) openReader(id); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.headline, .hero h2')) {
    const id = postIdFrom(e.target); if (id) openReader(id);
  }
});

// ---------- Full story reader ----------
const reader = $('reader');
function openReader(id) {
  const post = allPosts.find(p => p.id === id);
  if (!post) return;
  const { head, rest, section } = post.p;
  const media = post.video_url ? videoHtml(post.video_url, head)
    : post.image_url ? `<img class="post-image" src="${escapeHtml(post.image_url)}" alt="${escapeHtml(head)}" />` : '';
  $('readerBody').innerHTML = `
    <div class="kicker"><button class="kick-link" data-section="${escapeHtml(section)}">${escapeHtml(section)}</button></div>
    <h2>${escapeHtml(head)}</h2>
    <div class="r-meta">${timeAgo(post.created_at)} · Naija Signal</div>
    ${media}
    ${rest ? `<div class="r-text">${escapeHtml(rest)}</div>` : ''}
    <div class="r-actions"><button class="btn-solid" id="readerShare">Share this story</button><a class="btn-ghost" href="${escapeHtml(post.url || '#')}" style="text-decoration:none">Open article page</a><button class="btn-ghost" id="readerBack">Back to feed</button></div>`;
  $('readerShare').onclick = () => sharePost(post);
  $('readerBack').onclick = closeReader;
  reader.hidden = false;
  document.body.style.overflow = 'hidden';
  reader.scrollTop = 0;
  history.replaceState(null, '', '#post-' + id);
}
function closeReader() {
  if (reader.hidden) return;
  reader.hidden = true;
  $('readerBody').innerHTML = '';
  document.body.style.overflow = '';
  history.replaceState(null, '', location.pathname);
}
$('readerClose').onclick = closeReader;
reader.addEventListener('mousedown', e => { if (e.target === reader) closeReader(); });

// ---------- Stories (24 hours, posted from the admin dashboard) ----------
const storyEl = $('story');
const SEEN_KEY = 'ns_story_seen';
let stories = [], sIdx = 0, sTimer;

function updateRing() {
  const last = stories.length ? stories[stories.length - 1].id : null;
  $('ring').classList.toggle('none', !last);
  $('ring').classList.toggle('live', !!last && localStorage.getItem(SEEN_KEY) !== last);
}
async function loadStories() {
  try {
    const res = await fetch(`${API_BASE}/api/stories`);
    stories = res.ok ? await res.json() : [];
  } catch { stories = []; }
  $('storyCount').textContent = stories.length.toLocaleString();
  updateRing();
}
function showStory() {
  clearTimeout(sTimer);
  const s = stories[sIdx];
  if (!s) return closeStories();
  $('storyBars').innerHTML = stories.map((_, i) => `<i class="${i < sIdx ? 'done' : i === sIdx ? 'run' : ''}"></i>`).join('');
  $('storyImg').src = s.image_url;
  $('storyCap').textContent = s.caption || '';
  $('storyCap').hidden = !s.caption;
  $('storyTime').textContent = timeAgo(s.created_at);
  sTimer = setTimeout(nextStory, 5000);
}
function nextStory() { sIdx < stories.length - 1 ? (sIdx++, showStory()) : closeStories(); }
function prevStory() { if (sIdx > 0) sIdx--; showStory(); }
function openStories() {
  if (!stories.length) return showToast('No stories right now. Check back soon.');
  sIdx = 0; storyEl.hidden = false; document.body.style.overflow = 'hidden'; showStory();
}
function closeStories() {
  clearTimeout(sTimer);
  if (storyEl.hidden) return;
  storyEl.hidden = true;
  document.body.style.overflow = '';
  if (stories.length) localStorage.setItem(SEEN_KEY, stories[stories.length - 1].id);
  updateRing();
}
$('ring').onclick = openStories;
$('statStories').onclick = openStories;
$('storyClose').onclick = closeStories;
$('storyNext').onclick = nextStory;
$('storyPrev').onclick = prevStory;
storyEl.addEventListener('mousedown', e => { if (e.target === storyEl) closeStories(); });

document.addEventListener('keydown', e => {
  if (!storyEl.hidden) {
    if (e.key === 'Escape') closeStories();
    else if (e.key === 'ArrowRight') nextStory();
    else if (e.key === 'ArrowLeft') prevStory();
  } else if (e.key === 'Escape') closeReader();
});

// ---------- Profile tiles, logo and footer ----------
$('statPostsBtn').onclick = () => { setSection('All'); };
$('statFollowersBtn').onclick = () => {
  if (isFollowing()) showToast('You follow Naija Signal. Tap “Following” at the top to unfollow.');
  else followBtn.click();
};
document.querySelector('.brand').addEventListener('click', e => { e.preventDefault(); closeReader(); setSection('All'); });
$('footNav').innerHTML = ['Home', ...SECTIONS].map(n => `<button class="kick-link" data-section="${n === 'Home' ? 'All' : n}">${n}</button>`).join('')
  + '<button id="toTop">Back to top ↑</button>';
$('toTop').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
loadStories();

// Links such as /?section=Politics (used by article pages) open that section
{ const wanted = new URLSearchParams(location.search).get('section'); if (wanted && SECTIONS.includes(wanted)) setSection(wanted); }
