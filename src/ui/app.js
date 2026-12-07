const api = window.following;
const $ = selector => document.querySelector(selector);
const cards = new Map();
let current = null;
let activeView = 'home';
let homeScroll = 0;

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function httpURL(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function mediaURL(value, host) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host ? url.href : null;
  } catch {
    return null;
  }
}

function link(text, url, className) {
  const el = element('a', className, text);
  const safe = httpURL(url);
  if (safe) {
    el.href = safe;
    el.addEventListener('click', event => {
      event.preventDefault();
      void api.open(safe);
    });
  }
  return el;
}

function userLink(text, user, className) {
  const el = element('a', className, text);
  el.href = `https://x.com/${encodeURIComponent(user.handle)}`;
  el.addEventListener('click', event => {
    event.preventDefault();
    if (!current?.profile?.relationshipBusy) void api.profile(user.handle);
  });
  return el;
}

function avatarFor(user) {
  const avatar = mediaURL(user.avatar, 'pbs.twimg.com');
  const image = element(
    avatar ? 'img' : 'span',
    'avatar',
    avatar ? undefined : user.name.slice(0, 1).toUpperCase(),
  );
  if (avatar) {
    image.src = avatar;
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
  }
  return image;
}

function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#39|#\d+|#x[0-9a-f]+);/gi, (match, code) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
    if (named[code.toLowerCase()]) return named[code.toLowerCase()];
    const number =
      code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : match;
  });
}

function richText(post) {
  const p = element('p', 'post-body');
  const text = decode(post.text);
  const known = new Map((post.links ?? []).map(item => [item.short, item]));
  let offset = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/g)) {
    p.append(document.createTextNode(text.slice(offset, match.index)));
    const entity = known.get(match[0]);
    p.append(link(entity?.label ?? match[0], entity?.url ?? match[0]));
    offset = match.index + match[0].length;
  }
  p.append(document.createTextNode(text.slice(offset)));
  return p;
}

function relative(time) {
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes === 0) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d`;
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function timeElement(time, className, text = relative(time)) {
  const el = element('time', className, text);
  el.dateTime = new Date(time).toISOString();
  el.title = new Date(time).toLocaleString();
  return el;
}

function authorHeader(post, quoted = false) {
  const header = element('div', 'post-header');
  const image = userLink('', post.author, 'avatar-link');
  image.setAttribute('aria-label', `View @${post.author.handle} profile`);
  image.append(avatarFor(post.author));
  const info = element('div', 'author-info');
  info.append(
    userLink(post.author.name, post.author, 'author-name'),
    userLink(`@${post.author.handle}`, post.author, 'handle'),
  );
  header.append(image, info, timeElement(quoted ? post.createdAt : post.eventTime, 'post-time'));
  return header;
}

function mediaContent(post) {
  const wrap = element('div', 'media');
  for (const item of post.media ?? []) {
    const image = mediaURL(item.url, 'pbs.twimg.com');
    const video = mediaURL(item.video, 'video.twimg.com');
    if (!image && !video) continue;
    if (item.type !== 'photo' && video) {
      const el = element('video');
      el.controls = true;
      el.preload = 'none';
      el.playsInline = true;
      el.src = video;
      if (image) el.poster = image;
      el.setAttribute('aria-label', item.alt || 'Post video');
      wrap.append(el);
    } else if (image) {
      const anchor = link('', image);
      const el = element('img');
      el.src = image;
      el.alt = item.alt || 'Image attached to post';
      el.loading = 'lazy';
      el.referrerPolicy = 'no-referrer';
      anchor.append(el);
      wrap.append(anchor);
    }
  }
  return wrap;
}

function addMedia(container, post) {
  if (!post.media?.length) return;
  if (post.sensitive) {
    const reveal = element('button', 'sensitive', 'Show sensitive media');
    reveal.addEventListener('click', () => reveal.replaceWith(mediaContent(post)));
    container.append(reveal);
  } else container.append(mediaContent(post));
}

function postCard(post) {
  const article = element('article', 'post');
  article.dataset.eventId = post.eventId;
  article.tabIndex = -1;
  article.setAttribute(
    'aria-label',
    `Post by ${post.author.name}${post.repostedBy ? `, reposted by ${post.repostedBy.name}` : ''}`,
  );
  if (post.repostedBy) {
    const line = element('div', 'repost');
    line.append(
      element('span', '', '↻'),
      userLink(post.repostedBy.name, post.repostedBy),
      document.createTextNode('reposted'),
      timeElement(post.eventTime, '', `· ${relative(post.eventTime)}`),
    );
    article.append(line);
  }
  article.append(authorHeader(post));
  if (post.replyTo) {
    const reply = element('div', 'reply-to', 'Replying to ');
    reply.append(userLink(`@${post.replyTo}`, { handle: post.replyTo }));
    article.append(reply);
  }
  article.append(richText(post));
  addMedia(article, post);
  if (post.quote) {
    const quote = element('section', 'quote');
    quote.setAttribute('aria-label', 'Quoted post');
    quote.append(authorHeader(post.quote, true), richText(post.quote));
    addMedia(quote, post.quote);
    article.append(quote);
  }
  const bottom = element('div', 'post-bottom');
  bottom.append(
    timeElement(
      post.createdAt,
      '',
      `${post.repostedBy ? 'Originally ' : ''}${new Date(post.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`,
    ),
    link('Open on X ↗', post.url),
  );
  article.append(bottom);
  return article;
}

function renderProfile(profile) {
  $('#home-header').hidden = Boolean(profile);
  $('#profile-header').hidden = !profile;
  if (!profile) return;
  $('#profile-name').textContent = profile.name;
  $('#profile-handle').textContent = `@${profile.handle}`;
  $('#profile-avatar').replaceChildren(avatarFor(profile));
  $('#profile-bio').textContent = decode(profile.bio);
  $('#profile-bio').hidden = !profile.bio;
  $('#profile-details').textContent = [
    profile.protected && 'Protected account',
    profile.isSelf && 'Your profile',
    profile.followRequested
      ? 'Follow request pending'
      : profile.following && 'You follow this account',
  ]
    .filter(Boolean)
    .join(' · ');
  const button = $('#follow-user');
  button.hidden = profile.isSelf;
  button.disabled =
    profile.relationshipBusy ||
    profile.relationshipError ||
    profile.followRequested ||
    profile.blocked ||
    typeof profile.following !== 'boolean' ||
    profile.phase === 'loading';
  button.textContent = profile.relationshipBusy
    ? 'Updating…'
    : profile.blocked
      ? 'Blocked'
      : profile.followRequested
        ? 'Requested'
        : profile.relationshipError
          ? 'Refresh to check'
          : profile.following === true
            ? 'Unfollow'
            : profile.following === false
              ? 'Follow'
              : 'Loading…';
  button.className = profile.following ? 'older-button' : 'primary-button';
  button.setAttribute('aria-label', `${button.textContent} @${profile.handle}`);
  $('#relationship-status').textContent = profile.relationshipMessage;
  $('#relationship-status').classList.toggle('relationship-error', profile.relationshipError);
  $('#back-following').disabled = profile.relationshipBusy;
}

function render(snapshot) {
  const nextView = snapshot.profile?.handle.toLowerCase() ?? 'home';
  const viewChanged = activeView !== nextView;
  if (viewChanged && activeView === 'home') homeScroll = window.scrollY;
  current = snapshot;
  const state = { ...(snapshot.profile ?? snapshot), demo: snapshot.demo };
  renderProfile(snapshot.profile);
  const loading = state.phase === 'loading';
  const changingFollow = Boolean(snapshot.profile?.relationshipBusy);
  $('#status').className = `status ${state.phase}`;
  $('#status-text').textContent = state.message;
  $('#status-text').title = state.updatedAt
    ? `Last updated ${new Date(state.updatedAt).toLocaleString()}`
    : '';
  $('#post-count').textContent = state.posts.length ? `${state.posts.length} posts` : '';
  $('#refresh').disabled = loading || changingFollow || snapshot.phase === 'signed-out';
  $('#account').textContent = snapshot.phase === 'signed-out' ? 'Sign in' : 'Session';
  $('#account').disabled = changingFollow;
  $('#following-nav').disabled = changingFollow;
  $('#account').hidden = state.demo;
  $('#demo-label').hidden = !state.demo;
  $('#welcome').hidden =
    Boolean(snapshot.profile) || state.posts.length > 0 || state.phase !== 'signed-out';
  $('#feed').setAttribute('aria-busy', String(loading));
  $('#feed').setAttribute(
    'aria-label',
    snapshot.profile ? `Posts by @${snapshot.profile.handle}` : 'Following posts',
  );
  const ids = new Set(state.posts.map(post => post.eventId));
  for (const [id, card] of cards) {
    if (!ids.has(id)) {
      card.node.remove();
      cards.delete(id);
    }
  }
  // Keyed updates preserve playing videos and scroll position while older posts load.
  let previous = null;
  for (const post of state.posts) {
    const fingerprint = JSON.stringify(post);
    let card = cards.get(post.eventId);
    if (!card || card.fingerprint !== fingerprint) {
      const node = postCard(post);
      if (card) card.node.replaceWith(node);
      card = { node, fingerprint };
      cards.set(post.eventId, card);
    }
    const expected = previous ? previous.nextElementSibling : $('#feed').firstElementChild;
    if (expected !== card.node) $('#feed').insertBefore(card.node, expected);
    previous = card.node;
  }
  $('#feed-footer').hidden = state.phase === 'signed-out' || (!state.posts.length && loading);
  $('#older').hidden = !state.hasMore || state.demo;
  $('#older').disabled = loading || changingFollow || state.phase !== 'ready';
  $('#older').textContent = loading ? 'Loading…' : 'Load older posts ↓';
  $('#end-message').textContent = state.demo
    ? 'Demo preview · these are sample posts.'
    : state.hasMore
      ? 'A good place to pause.'
      : 'End of the posts X has returned.';
  if (viewChanged) {
    activeView = nextView;
    window.scrollTo({ top: nextView === 'home' ? homeScroll : 0, behavior: 'instant' });
    if (snapshot.profile) $('#profile-name').focus({ preventScroll: true });
    else $('#home').focus({ preventScroll: true });
  }
}

function refresh() {
  if ($('#refresh').disabled) return;
  window.scrollTo({ top: 0, behavior: 'instant' });
  void api.refresh();
}
$('#refresh').addEventListener('click', refresh);
$('#older').addEventListener('click', () => void api.older());
$('#connect').addEventListener('click', () => void api.signIn());
$('#account').addEventListener('click', () => {
  if (current?.phase === 'signed-out') void api.signIn();
  else $('#account-dialog').showModal();
});
$('#close-account').addEventListener('click', () => $('#account-dialog').close());
$('#reconnect').addEventListener('click', () => {
  $('#account-dialog').close();
  void api.signIn();
});
$('#sign-out').addEventListener('click', () => {
  $('#account-dialog').close();
  void api.signOut();
});
function home() {
  if (current?.profile) void api.home();
  else window.scrollTo({ top: 0, behavior: 'instant' });
}
$('#home').addEventListener('click', event => {
  event.preventDefault();
  home();
});
$('#following-nav').addEventListener('click', home);
$('#back-following').addEventListener('click', home);
$('#follow-user').addEventListener('click', () => {
  if (current?.profile && !$('#follow-user').disabled)
    void api.setFollowing(current.profile.id, !current.profile.following);
});
document.addEventListener('keydown', event => {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    document.querySelector('dialog[open]') ||
    /INPUT|TEXTAREA|BUTTON|VIDEO/.test(event.target.tagName)
  )
    return;
  if (event.key.toLowerCase() === 'r') {
    event.preventDefault();
    refresh();
  }
  if (['j', 'k'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    const posts = [...document.querySelectorAll('#feed > article')];
    const focused = posts.indexOf(document.activeElement);
    const visible = posts.findIndex(post => post.getBoundingClientRect().top >= 70);
    const index = focused >= 0 ? focused : Math.max(0, visible) - (event.key === 'j' ? 1 : -1);
    const next =
      posts[
        Math.max(0, Math.min(posts.length - 1, index + (event.key.toLowerCase() === 'j' ? 1 : -1)))
      ];
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
});
api.subscribe(render);
render(await api.state());
