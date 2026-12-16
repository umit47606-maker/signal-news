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

// ---------- OneSignal Web Push ----------
let oneSignalInstance = null;
let pushConfigured = false;
let pushSetupError = null;
(async () => {
  try {
    const configRes = await fetch(`${API_BASE}/api/push/config`);
    const config = await configRes.json();
    pushConfigured = Boolean(config.enabled && config.appId);
    if (!pushConfigured) return;
    if (isFollowing()) updateFollowUI(true, false);
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    const ready = new Promise((resolve, reject) => {
      window.OneSignalDeferred.push(async OneSignal => {
        try {
          await OneSignal.init({ appId: config.appId, serviceWorkerPath: 'OneSignalSDKWorker.js', serviceWorkerParam: { scope: '/' }, autoResubscribe: true, welcomeNotification: { disable: true } });
          oneSignalInstance = OneSignal;
          resolve(OneSignal);
        } catch (error) { reject(error); }
      });
    });
    const sdk = document.createElement('script');
    sdk.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
    sdk.defer = true;
    sdk.onerror = () => pushSetupError = new Error('Could not load the notification service');
    document.head.appendChild(sdk);
    await ready;
    OneSignalDeferred.push(OneSignal => {
      OneSignal.User.PushSubscription.addEventListener('change', async event => {
        const token = getToken();
        const subscriptionId = event.current.id || event.previous.id;
        if (!token || !subscriptionId) return;
        try { await fetch(`${API_BASE}/api/follow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ followerToken: token, subscriptionId, subscribed: event.current.optedIn === true }) }); } catch {}
      });
    });
  } catch (error) { pushSetupError = error; console.warn('Push notifications unavailable:', error); }
})();

function isAppleMobile() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isHomeScreenApp() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
}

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
  const msg = statusBar.querySelector('.status-message');
  document.getElementById('enablePushBtn').hidden = !pushConfigured;
  if (following) msg.textContent = 'You are following Naija Signal.';
  statusBar.classList.toggle('visible', following);
}

followBtn.addEventListener('click', async () => {
  followBtn.disabled = true;
  if (!isFollowing()) {
    let subscriptionId = null;
    let pushMessage = 'You are now following Naija Signal';
    if (oneSignalInstance) {
      try {
        if (!oneSignalInstance.Notifications.isPushSupported()) {
          pushMessage = isAppleMobile() && !isHomeScreenApp() ? 'Followed. On iPhone or iPad, add Naija Signal to your Home Screen to enable push notifications.' : 'Followed. Push notifications are not supported in this browser.';
        } else {
          await oneSignalInstance.Notifications.requestPermission();
          if (oneSignalInstance.Notifications.permission) {
            await oneSignalInstance.User.PushSubscription.optIn();
            subscriptionId = oneSignalInstance.User.PushSubscription.id;
            pushMessage = subscriptionId ? 'Following with notifications enabled' : 'Followed. Permission granted; push subscription is still being prepared.';
          } else pushMessage = 'Followed. Notifications are blocked; enable them in your browser settings to receive news alerts.';
        }
      } catch { pushMessage = 'Followed. Push setup failed; please try again later.'; }
    } else if (isAppleMobile() && !isHomeScreenApp()) pushMessage = 'Followed. On iPhone or iPad, use Share → Add to Home Screen, open the icon, then tap Follow to enable push.';
    else if (!pushConfigured) pushMessage = 'You are following Naija Signal. Push alerts will be available after setup.';
    else if (pushSetupError) pushMessage = 'Followed. Push service is not available right now.';
    setCookie(FOLLOW_COOKIE, 'true', 365);
    updateFollowUI(true, true);
    showToast(pushMessage);
    try {
      const res = await fetch(`${API_BASE}/api/follow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: getToken() || undefined, subscriptionId })
      });
      const data = await res.json();
      if (data.followerToken) setToken(data.followerToken);
      refreshFollowerCount();
    } catch { /* cookie is the source of truth for the UI */ }
  } else {
    deleteCookie(FOLLOW_COOKIE);
    updateFollowUI(false);
    showToast('Unfollowed. Notifications turned off.');
    let subscriptionId = null;
    try {
      if (oneSignalInstance) {
        subscriptionId = oneSignalInstance.User.PushSubscription.id;
        await oneSignalInstance.User.PushSubscription.optOut();
      }
      await fetch(`${API_BASE}/api/unfollow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ followerToken: getToken(), subscriptionId })
      });
      refreshFollowerCount();
    } catch {}
  }
  followBtn.disabled = false;
});

document.getElementById('unfollowBtn').addEventListener('click', () => followBtn.click());
document.getElementById('enablePushBtn').addEventListener('click', async () => {
  if (!oneSignalInstance) { showToast('Push service is still starting. Please try again shortly.'); return; }
  if (!oneSignalInstance.Notifications.isPushSupported()) {
    showToast(isAppleMobile() && !isHomeScreenApp() ? 'Use Share → Add to Home Screen, open that icon, then enable alerts.' : 'Push notifications are not supported in this browser.');
    return;
  }
  try {
    await oneSignalInstance.Notifications.requestPermission();
    if (!oneSignalInstance.Notifications.permission) { showToast('Notifications are blocked. Enable them in your browser settings.'); return; }
    await oneSignalInstance.User.PushSubscription.optIn();
    const subscriptionId = oneSignalInstance.User.PushSubscription.id;
    if (subscriptionId && getToken()) await fetch(`${API_BASE}/api/follow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ followerToken: getToken(), subscriptionId }) });
    showToast(subscriptionId ? 'Notifications enabled for Naija Signal' : 'Permission granted; your push subscription is being prepared.');
  } catch { showToast('Push setup failed. Please try again later.'); }
});

function refreshFollowerCount() {
  fetch(`${API_BASE}/api/followers/count`).then(r => r.json()).then(data => {
    const el = $('statFollowers');
    if (el) el.textContent = Number(data.count || 0).toLocaleString();
    const header = $('statFollowersHeader');
    if (header) header.textContent = Number(data.count || 0).toLocaleString();
  }).catch(() => {});
}
refreshFollowerCount();

// Remember on reload
if (isFollowing()) updateFollowUI(true, false);

// ---------- Turning a caption into a news story ----------
const SECTIONS = ['News', 'Business', 'Politics', 'Podcast', 'Videos'];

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

// ---------- Post card ----------
function renderPost(post, i) {
  const { head, rest, section } = post.p;
  const liked = store.get('ns_liked').includes(post.id);
  const saved = store.get('ns_saved').includes(post.id);
  const fresh = Date.now() - post.created_at < 6 * 3600 * 1000;
  const kicker = `<div class="kicker">${fresh ? '<span class="pill">Latest</span>' : ''}${escapeHtml(section)}</div>`;

  let media, body = '';
  if (post.image_url) {
    media = `<img class="post-image" loading="lazy" src="${escapeHtml(post.image_url)}" alt="${escapeHtml(head)}" onerror="this.outerHTML='<div class=\\'post-image placeholder\\'>Naija Signal</div>'" />`;
    body = `<div class="story-text">${kicker}<h2 class="headline">${escapeHtml(head)}</h2>${rest ? `<p class="excerpt">${escapeHtml(rest)}</p>` : ''}</div>`;
  } else {
    media = `<div class="hero"><span class="badge-logo"></span>${kicker}<h2>${escapeHtml(head)}</h2></div>`;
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
        <div class="post-sub">${escapeHtml(section)}</div>
      </div>
      <div class="post-time">${timeAgo(post.created_at)}</div>
    </div>
    <div class="media">${media}<div class="heart-pop">${ICON.heart}</div></div>
    ${body}
    <div class="post-actions">
      <button class="action-btn like ${liked ? 'liked' : ''}" title="Like" aria-label="Like">${ICON.heart}</button>
      <button class="action-btn comment" title="Comment" aria-label="Comment">${ICON.comment}</button>
      <button class="action-btn share" title="Share" aria-label="Share">${ICON.share}</button>
      <button class="action-btn spacer save ${saved ? 'saved' : ''}" title="Save" aria-label="Save">${ICON.save}</button>
    </div>
    <div class="post-likes"><span class="n">${((post.likes || 0) + (liked ? 1 : 0)).toLocaleString()}</span> likes</div>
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
  const nEl = el.querySelector('.n');
  const doLike = onlyOn => {
    if (onlyOn && likeBtn.classList.contains('liked')) return;
    const now = store.toggle('ns_liked', post.id);
    likeBtn.classList.toggle('liked', now);
    nEl.textContent = ((post.likes || 0) + (now ? 1 : 0)).toLocaleString();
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
  el.querySelector('.share').onclick = async () => {
    const data = { title: head, text: head, url: location.origin + '/#post-' + post.id };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(data.url); showToast('Link copied'); }
    } catch {}
  };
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

async function loadFeed() {
  try {
    const res = await fetch(`${API_BASE}/api/posts`);
    if (!res.ok) throw new Error('Failed to load posts');
    const posts = await res.json();
    allPosts = posts.sort((a, b) => b.created_at - a.created_at).map(p => ({ ...p, p: parsePost(p) }));
    $('statPosts').textContent = allPosts.length.toLocaleString();
    renderTabs();
    renderLatest();
    applyFilter();
    if (location.hash.startsWith('#post-')) setTimeout(() => jumpTo(location.hash.slice(6)), 300);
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
setTimeout(checkNotifications, 800);
