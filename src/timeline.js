// Only the Following operation may enter the home feed. Never accept HomeTimeline.
export function isFollowingURL(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      ['x.com', 'api.x.com', 'twitter.com'].includes(url.hostname) &&
      /^\/i\/api\/graphql\/[^/]+\/HomeLatestTimeline$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function unwrap(result) {
  for (let i = 0; result && i < 4; i++) {
    if (result.__typename === 'TweetTombstone' || result.__typename === 'TweetUnavailable')
      return null;
    if (result.tweet) result = result.tweet;
    else if (result.result) result = result.result;
    else return result.legacy ? result : null;
  }
  return null;
}

export function normalizeUser(user) {
  if (!user || user.__typename === 'UserUnavailable') return null;
  const legacy = user.legacy ?? {};
  const handle = user.core?.screen_name ?? legacy.screen_name;
  if (!handle) return null;
  return {
    id: user.rest_id,
    name: user.core?.name ?? legacy.name ?? handle,
    handle,
    avatar: user.avatar?.image_url ?? legacy.profile_image_url_https ?? '',
    following: user.relationship_perspectives?.following ?? legacy.following,
  };
}

function userOf(tweet) {
  return normalizeUser(tweet?.core?.user_results?.result);
}

function snowflakeTime(id) {
  if (!/^\d{15,22}$/.test(id ?? '')) return 0;
  try {
    const time = Number((BigInt(id) >> 22n) + 1288834974657n);
    return time <= Date.now() + 86400000 ? time : 0;
  } catch {
    return 0;
  }
}

function timestamp(tweet) {
  // Outer retweet ID represents the repost event, not the original publication.
  return snowflakeTime(tweet.rest_id) || Date.parse(tweet.legacy?.created_at) || 0;
}

function contentOf(tweet, depth = 0) {
  const author = userOf(tweet);
  if (!author || !tweet.rest_id) return null;
  const legacy = tweet.legacy;
  const note = tweet.note_tweet?.note_tweet_results?.result;
  const entities = note?.entity_set ?? legacy.entities ?? {};
  const media = (legacy.extended_entities?.media ?? legacy.entities?.media ?? []).map(item => {
    const videos = (item.video_info?.variants ?? [])
      .filter(v => v.content_type === 'video/mp4')
      .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
    return {
      type: item.type,
      url: item.media_url_https,
      video: videos[0]?.url,
      alt: item.ext_alt_text ?? '',
    };
  });
  const quoted = depth === 0 ? unwrap(tweet.quoted_status_result) : null;
  return {
    id: tweet.rest_id,
    author,
    text: note?.text ?? legacy.full_text ?? '',
    createdAt: timestamp(tweet),
    url: `https://x.com/${encodeURIComponent(author.handle)}/status/${tweet.rest_id}`,
    links: (entities.urls ?? []).map(item => ({
      short: item.url,
      url: item.expanded_url ?? item.url,
      label: item.display_url ?? item.expanded_url ?? item.url,
    })),
    media,
    quote: quoted ? contentOf(quoted, depth + 1) : null,
    replyTo: legacy.in_reply_to_screen_name ?? null,
    sensitive: Boolean(legacy.possibly_sensitive),
  };
}

function parseItem(item, inConversation, { viewerId, profileId }) {
  if (!item || item.promotedMetadata || item.promoted_metadata) return null;
  const outer = unwrap(item.tweet_results?.result);
  if (!outer) return null;
  const actor = userOf(outer);
  if (!actor) return null;
  // The Following endpoint is authoritative for standalone items with no flag.
  // Conversation parents need affirmative evidence; never import unrelated context.
  if (profileId) {
    if (actor.id !== profileId) return null;
  } else {
    if (actor.following === false && actor.id !== viewerId) return null;
    if (inConversation && actor.following !== true && actor.id !== viewerId) return null;
  }
  const repostedResult = outer.legacy.retweeted_status_result ?? outer.retweeted_status_result;
  const original = repostedResult ? unwrap(repostedResult) : outer;
  if (!original) return null;
  const post = contentOf(original);
  if (!post) return null;
  const time = timestamp(outer);
  if (!time) return null;
  return {
    ...post,
    eventId: outer.rest_id,
    eventTime: time,
    repostedBy: repostedResult ? actor : null,
  };
}

export function parseFollowing(payload, { viewerId } = {}) {
  const instructions =
    payload?.data?.home?.home_timeline_urt?.instructions ??
    payload?.data?.home?.home_timeline?.instructions;
  return parseInstructions(instructions, { viewerId, kind: 'Following' });
}

export function parseUserPosts(payload, profileId) {
  const user = payload?.data?.user?.result;
  if (!profileId || (user?.rest_id && user.rest_id !== profileId)) {
    throw new Error('X returned posts for a different profile.');
  }
  const instructions =
    user?.timeline_v2?.timeline?.instructions ??
    user?.timeline?.timeline?.instructions ??
    user?.timeline?.instructions;
  return parseInstructions(instructions, { profileId, kind: 'profile' });
}

function parseInstructions(instructions, options) {
  const { kind, profileId } = options;
  const conversation = profileId ? /^profile-(?:originals-)?conversation-/ : /^home-conversation-/;
  if (!Array.isArray(instructions)) {
    throw new Error(
      `X’s ${kind} response changed or is unavailable. No other feed was substituted.`,
    );
  }
  const posts = [];
  let bottomCursor = null;
  let recognized = false;
  function entry(entry) {
    if (!entry || entry.promotedMetadata || /promoted/i.test(entry.entryId ?? '')) return;
    const content = entry.content ?? {};
    if (content.cursorType === 'Bottom') {
      bottomCursor = content.value || null;
      recognized = true;
    }
    if (content.itemContent) {
      recognized = true;
      const post = parseItem(content.itemContent, false, options);
      if (post) posts.push(post);
    }
    // Only conversation modules; not follow recommendations or other carousels.
    if (conversation.test(entry.entryId ?? '')) {
      recognized = true;
      for (const child of content.items ?? []) {
        const post = parseItem(child.item?.itemContent, true, options);
        if (post) posts.push(post);
      }
    }
  }
  for (const instruction of instructions) {
    if (instruction.type === 'TimelineAddEntries') {
      if (instruction.entries?.length === 0) recognized = true;
      for (const item of instruction.entries ?? []) entry(item);
    } else if (
      instruction.type === 'TimelineReplaceEntry' ||
      (profileId && instruction.type === 'TimelinePinEntry')
    ) {
      entry(instruction.entry);
    } else if (instruction.type === 'TimelineTerminateTimeline') {
      recognized = true;
    } else if (
      instruction.type === 'TimelineAddToModule' &&
      conversation.test(instruction.moduleEntryId ?? '')
    ) {
      recognized = true;
      for (const child of instruction.moduleItems ?? []) {
        const post = parseItem(child.item?.itemContent, true, options);
        if (post) posts.push(post);
      }
    }
  }
  if (!recognized && instructions.length) {
    throw new Error(`X returned an unfamiliar ${kind} layout. The reader needs an adapter update.`);
  }
  return { posts: mergePosts([], posts), bottomCursor };
}

export function mergePosts(existing, incoming) {
  const events = new Map(existing.map(post => [post.eventId, post]));
  for (const post of incoming) events.set(post.eventId, post);
  return [...events.values()].sort((a, b) => {
    if (a.eventTime !== b.eventTime) return b.eventTime - a.eventTime;
    // IDs exceed Number's integer precision.
    if (/^\d+$/.test(a.eventId) && /^\d+$/.test(b.eventId)) {
      return BigInt(a.eventId) > BigInt(b.eventId)
        ? -1
        : BigInt(a.eventId) < BigInt(b.eventId)
          ? 1
          : 0;
    }
    return b.eventId.localeCompare(a.eventId);
  });
}
