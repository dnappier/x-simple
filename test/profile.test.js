import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmedRelationship,
  parseProfile,
  profileRequest,
  validHandle,
} from '../src/profile.js';
import { parseUserPosts } from '../src/timeline.js';
import { tweet, repost, entry, idAt } from './fixtures.js';

const user = (extra = {}) => ({
  __typename: 'User',
  rest_id: '200',
  legacy: { name: 'Outside Person', screen_name: 'outsider', following: false, ...extra },
});
const profilePayload = raw => ({ data: { user: { result: raw } } });
const postPayload = instructions =>
  profilePayload({ rest_id: '200', timeline: { timeline: { instructions } } });
const graphql = (operation, variables) => ({
  method: 'GET',
  url: `https://x.com/i/api/graphql/hash/${operation}?variables=${encodeURIComponent(JSON.stringify(variables))}`,
});

test('profile requests accept only exact operations with explicit target identities', () => {
  assert.equal(
    profileRequest(graphql('UserByScreenName', { screen_name: 'outsider' })).kind,
    'user',
  );
  assert.equal(profileRequest(graphql('UserTweets', { userId: '200' })).kind, 'posts');
  assert.equal(profileRequest(graphql('UserOriginalsTimeline', { userId: '200' })).kind, 'posts');
  for (const request of [
    graphql('HomeTimeline', {}),
    graphql('UserTweetsAndReplies', { userId: '200' }),
    graphql('UserTweets', {}),
    graphql('UserByScreenName', { screen_name: '../home' }),
    graphql('UserOriginalsTimeline', {}),
    graphql('UserOriginalsTimeline', { userId: 200 }),
    graphql('UserOriginalsTimelineExtra', { userId: '200' }),
    graphql('UserByScreenName', { screen_name: 200 }),
    { ...graphql('UserTweets', { userId: '200' }), method: 'POST' },
    { method: 'GET', url: 'https://x.com.evil.test/i/api/graphql/hash/UserTweets?variables={}' },
  ])
    assert.equal(profileRequest(request), null);
  assert.equal(validHandle('user_name'), true);
  assert.equal(validHandle('name/status/1'), false);
});

test('follow request capture is restricted to POST friendship operations', () => {
  const request = {
    method: 'POST',
    url: 'https://x.com/i/api/1.1/friendships/create.json',
    postData: 'user_id=200',
  };
  assert.deepEqual(profileRequest(request), {
    kind: 'relationship',
    following: true,
    userId: '200',
  });
  assert.equal(profileRequest({ ...request, method: 'GET' }), null);
  assert.equal(
    profileRequest({ ...request, url: request.url.replace('x.com', 'example.com') }),
    null,
  );
});

test('metadata preserves unknown follow state, private requests and own-account identity', () => {
  const profile = parseProfile(
    profilePayload(user({ protected: true, follow_request_sent: true })),
    'OUTSIDER',
    '200',
  );
  assert.equal(profile.isSelf, true);
  assert.equal(profile.protected, true);
  assert.equal(profile.followRequested, true);
  assert.equal(profile.following, false);
  const missing = user();
  delete missing.legacy.following;
  assert.equal(parseProfile(profilePayload(missing), 'outsider').following, null);
  const modern = {
    rest_id: '200',
    core: { name: 'Modern', screen_name: 'outsider' },
    relationship_perspectives: { following: true, blocking: false },
    privacy: { protected: true },
    profile_bio: { description: 'A biography' },
  };
  assert.equal(parseProfile(profilePayload(modern), 'outsider').following, true);
  assert.equal(parseProfile(profilePayload(modern), 'outsider').bio, 'A biography');
  modern.follow_request_sent = true;
  modern.relationship_perspectives.following = false;
  assert.equal(parseProfile(profilePayload(modern), 'outsider').followRequested, true);
});

test('missing, unavailable and mismatched profile identities fail closed', () => {
  assert.throws(() => parseProfile({}, 'outsider'), /unavailable/);
  assert.throws(
    () => parseProfile(profilePayload({ __typename: 'UserUnavailable' }), 'outsider'),
    /unavailable/,
  );
  assert.throws(() => parseProfile(profilePayload(user()), 'somebody_else'), /unexpected profile/);
});

test('profile timeline includes non-followed author and reposts, not unrelated context or ads', () => {
  const original = tweet(3, { userId: '200', handle: 'outsider', following: false });
  const shared = repost(4, tweet(-10, { userId: '999', following: false }), 'outsider');
  shared.core.user_results.result.rest_id = '200';
  const ad = entry(tweet(5, { userId: '200' }));
  ad.content.itemContent.promotedMetadata = {};
  const parsed = parseUserPosts(
    postPayload([
      {
        type: 'TimelineAddEntries',
        entries: [entry(original), entry(shared), entry(tweet(9, { userId: '999' })), ad],
      },
    ]),
    '200',
  );
  assert.deepEqual(
    parsed.posts.map(post => post.eventId),
    [idAt(4), idAt(3)],
  );
  assert.equal(parsed.posts[0].author.id, '999');
  assert.equal(parsed.posts[0].repostedBy.id, '200');
});

test('pinned posts retain chronological order and profile conversation parents stay scoped', () => {
  const own = minutes => tweet(minutes, { userId: '200', following: false });
  const payload = postPayload([
    { type: 'TimelinePinEntry', entry: entry(own(-20)) },
    {
      type: 'TimelineAddEntries',
      entries: [
        entry(own(2)),
        {
          entryId: 'profile-conversation-1',
          content: {
            items: [
              { item: { itemContent: entry(own(1)).content.itemContent } },
              { item: { itemContent: entry(tweet(3, { userId: '999' })).content.itemContent } },
            ],
          },
        },
      ],
    },
  ]);
  assert.deepEqual(
    parseUserPosts(payload, '200').posts.map(post => post.eventId),
    [idAt(2), idAt(1), idAt(-20)],
  );
  assert.throws(() => parseUserPosts(payload, '999'), /different profile/);
});

test('current Originals feed parses modern users and conversation modules, including later module items', () => {
  // Structure observed in a live UserOriginalsTimeline response; all content is synthetic.
  const own = minutes => {
    const post = tweet(minutes, { userId: '200', following: false });
    post.core.user_results.result = {
      __typename: 'User',
      rest_id: '200',
      core: { name: 'Outside Person', screen_name: 'outsider' },
      relationship_perspectives: { following: false },
    };
    return post;
  };
  const child = post => ({ item: { itemContent: entry(post).content.itemContent } });
  const payload = postPayload([
    { type: 'TimelineClearCache' },
    { type: 'TimelinePinEntry', entry: entry(own(-20)) },
    {
      type: 'TimelineAddEntries',
      entries: [
        entry(own(3)),
        {
          entryId: 'profile-originals-conversation-123',
          content: {
            entryType: 'TimelineTimelineModule',
            items: [child(tweet(9, { userId: '999' })), child(own(2))],
          },
        },
      ],
    },
    {
      type: 'TimelineAddToModule',
      moduleEntryId: 'profile-originals-conversation-123',
      moduleItems: [child(own(1))],
    },
  ]);
  assert.deepEqual(
    parseUserPosts(payload, '200').posts.map(post => post.eventId),
    [idAt(3), idAt(2), idAt(1), idAt(-20)],
  );
});

test('relationship success requires the requested account and server-confirmed state', () => {
  assert.deepEqual(confirmedRelationship({ id_str: '200', following: true }, '200', true), {
    following: true,
    followRequested: false,
  });
  assert.deepEqual(confirmedRelationship({ id_str: '200', following: false }, '200', false), {
    following: false,
    followRequested: false,
  });
  assert.deepEqual(
    confirmedRelationship(
      { id_str: '200', following: false, follow_request_sent: true },
      '200',
      true,
    ),
    { following: false, followRequested: true },
  );
  for (const payload of [
    { id_str: '999', following: true },
    { id_str: '200' },
    { id_str: '200', following: false },
    { id_str: '200', following: true, errors: [{ message: 'Failed' }] },
  ])
    assert.throws(() => confirmedRelationship(payload, '200', true), /did not confirm/);
  assert.throws(
    () => confirmedRelationship({ id_str: '200', following: true }, '200', false),
    /did not confirm/,
  );
});
