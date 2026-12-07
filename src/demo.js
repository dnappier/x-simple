export function demoPosts() {
  const now = Date.now();
  const author = (name, handle) => ({ id: handle, name, handle, avatar: '', following: true });
  const post = (id, minutes, name, handle, text) => ({
    id,
    eventId: id,
    eventTime: now - minutes * 60000,
    createdAt: now - minutes * 60000,
    author: author(name, handle),
    text,
    url: `https://x.com/${handle}/status/${id}`,
    links: [],
    media: [],
    quote: null,
    replyTo: null,
    repostedBy: null,
    sensitive: false,
  });
  return [
    post(
      '103',
      2,
      'Demo · Field Notes',
      'demo_fieldnotes',
      'A quieter place to keep up.\n\nOnly the people you chose, in the order they posted. When you reach the end, you’re done.',
    ),
    {
      ...post(
        '102',
        14,
        'Demo · Open Workshop',
        'demo_workshop',
        'Small tools, built with care.\n\nToday’s experiment: a reading app that respects your attention. No recommendations. No trending sidebar. Just your feed.',
      ),
      createdAt: now - 86400000,
      repostedBy: author('Demo · Alex Morgan', 'demo_alex'),
    },
    {
      ...post(
        '101',
        38,
        'Demo · Alex Morgan',
        'demo_alex',
        'Chronological means newest first. Reposts belong at the moment someone you follow shared them, even when the original post is older.',
      ),
      quote: {
        ...post(
          '100',
          90,
          'Demo · Field Notes',
          'demo_fieldnotes',
          'Your following list is the filter.',
        ),
      },
    },
  ];
}

export function demoProfile(handle) {
  const all = demoPosts();
  const users = all
    .flatMap(post => [post.author, post.repostedBy, post.quote?.author])
    .filter(Boolean);
  const user = users.find(user => user.handle.toLowerCase() === handle.toLowerCase()) ?? {
    id: handle,
    handle,
    name: handle,
    avatar: '',
    following: false,
  };
  const posts = all.filter(post => (post.repostedBy ?? post.author).handle === user.handle);
  return {
    ...user,
    bio: 'A sample profile. Follow controls in demo mode only change the preview.',
    posts,
    phase: 'ready',
    message: 'Demo profile · sample posts, not a live X account.',
    hasMore: false,
    updatedAt: Date.now(),
    followRequested: false,
    protected: false,
    isSelf: false,
    relationshipBusy: false,
    relationshipError: false,
    relationshipMessage: '',
  };
}
