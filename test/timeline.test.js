import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFollowingURL, parseFollowing, mergePosts } from '../src/timeline.js';
import { BASE, idAt, tweet, item, entry, response, repost } from './fixtures.js';

test('only the exact Following operation on an X HTTPS host is accepted', () => {
  assert.equal(
    isFollowingURL('https://x.com/i/api/graphql/currentHash/HomeLatestTimeline?variables=%7B%7D'),
    true,
  );
  for (const url of [
    'https://x.com/i/api/graphql/hash/HomeTimeline',
    'https://x.com/i/api/graphql/hash/UserTweets',
    'https://x.com/i/api/graphql/hash/HomeLatestTimelineExtra',
    'https://x.com.evil.test/i/api/graphql/hash/HomeLatestTimeline',
    'http://x.com/i/api/graphql/hash/HomeLatestTimeline',
    'https://evil.test/?url=https://x.com/i/api/graphql/hash/HomeLatestTimeline',
    'not a URL',
  ])
    assert.equal(isFollowingURL(url), false, url);
});

test('old posts reposted by followed users sort at the time of the repost', () => {
  const original = tweet(-1440, {
    handle: 'stranger',
    following: false,
    text: 'An older discovery',
  });
  const shared = repost(3, original);
  // The event ID remains authoritative even if created_at contains original age.
  shared.legacy.created_at = original.legacy.created_at;
  const parsed = parseFollowing(response([entry(tweet(1)), entry(shared), entry(tweet(2))]));
  assert.deepEqual(
    parsed.posts.map(post => post.eventId),
    [idAt(3), idAt(2), idAt(1)],
  );
  assert.equal(parsed.posts[0].author.handle, 'stranger');
  assert.equal(parsed.posts[0].repostedBy.handle, 'friend');
  assert.equal(parsed.posts[0].createdAt, BASE - 1440 * 60000);
  assert.equal(parsed.posts[0].eventTime, BASE + 3 * 60000);
});

test('ads and explicit non-followed top-level authors are excluded', () => {
  const ad = entry(tweet(3));
  ad.content.itemContent.promotedMetadata = { advertiser: 'advertiser' };
  const unknown = tweet(4, { handle: 'endpoint-authoritative' });
  delete unknown.core.user_results.result.legacy.following;
  const parsed = parseFollowing(
    response([entry(tweet(1)), entry(tweet(2, { following: false })), ad, entry(unknown)]),
  );
  assert.deepEqual(
    parsed.posts.map(post => post.eventId),
    [idAt(4), idAt(1)],
  );
});

test('conversation context requires following evidence; own replies are allowed', () => {
  const unknown = tweet(3);
  delete unknown.core.user_results.result.legacy.following;
  const own = tweet(4, { following: false, userId: 'me' });
  const module = {
    entryId: 'home-conversation-1',
    content: {
      items: [tweet(1), tweet(2, { following: false }), unknown, own].map(result => ({
        item: { itemContent: item(result) },
      })),
    },
  };
  const parsed = parseFollowing(response([module]), { viewerId: 'me' });
  assert.deepEqual(
    parsed.posts.map(post => post.eventId),
    [idAt(4), idAt(1)],
  );
});

test('unrelated recommendation modules cannot introduce posts', () => {
  const module = {
    entryId: 'who-to-follow-1',
    content: {
      items: [{ item: { itemContent: item(tweet(9)) } }],
    },
  };
  assert.equal(parseFollowing(response([module])).posts.length, 0);
});

test('modern user fields, visibility wrappers, long posts, media and quotes', () => {
  const main = tweet(1);
  main.core.user_results.result = {
    rest_id: 'friend',
    core: { name: 'Modern User', screen_name: 'modern' },
    relationship_perspectives: { following: true },
    avatar: { image_url: 'https://pbs.twimg.com/profile.jpg' },
  };
  main.note_tweet = {
    note_tweet_results: {
      result: {
        text: 'Full long post https://t.co/a',
        entity_set: {
          urls: [
            {
              url: 'https://t.co/a',
              expanded_url: 'https://example.com',
              display_url: 'example.com',
            },
          ],
        },
      },
    },
  };
  main.quoted_status_result = { result: tweet(0, { following: false, text: 'Quoted outsider' }) };
  main.legacy.extended_entities = {
    media: [
      {
        type: 'video',
        media_url_https: 'https://pbs.twimg.com/media.jpg',
        video_info: {
          variants: [
            { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/list.m3u8' },
            { content_type: 'video/mp4', bitrate: 1, url: 'https://video.twimg.com/low.mp4' },
            { content_type: 'video/mp4', bitrate: 2, url: 'https://video.twimg.com/high.mp4' },
          ],
        },
      },
    ],
  };
  const wrapped = { __typename: 'TweetWithVisibilityResults', tweet: main };
  const [post] = parseFollowing(response([entry(wrapped)])).posts;
  assert.equal(post.author.name, 'Modern User');
  assert.equal(post.text, 'Full long post https://t.co/a');
  assert.equal(post.quote.text, 'Quoted outsider');
  assert.equal(post.media[0].video, 'https://video.twimg.com/high.mp4');
  assert.equal(post.links[0].url, 'https://example.com');
});

test('tombstones, missing authors, and unavailable repost originals are skipped', () => {
  const unavailable = { __typename: 'TweetTombstone', rest_id: 'gone' };
  const missingAuthor = tweet(3);
  delete missingAuthor.core;
  assert.equal(
    parseFollowing(
      response([entry(unavailable), entry(repost(2, unavailable)), entry(missingAuthor)]),
    ).posts.length,
    0,
  );
});

test('overlapping pages deduplicate events but retain distinct reposts', () => {
  const original = tweet(1, { following: false });
  const a = parseFollowing(
    response([entry(repost(2, original)), entry(repost(3, original, 'other-friend'))]),
  ).posts;
  const b = parseFollowing(
    response([entry(repost(3, original, 'other-friend')), entry(tweet(4))]),
  ).posts;
  assert.deepEqual(
    mergePosts(a, b).map(post => post.eventId),
    [idAt(4), idAt(3), idAt(2)],
  );
});

test('sorting does not lose precision for IDs within one millisecond', () => {
  const low = tweet(1, { id: idAt(1, 1) });
  const high = tweet(1, { id: idAt(1, 2) });
  const posts = parseFollowing(response([entry(low), entry(high)])).posts;
  assert.deepEqual(
    posts.map(post => post.eventId),
    [high.rest_id, low.rest_id],
  );
});

test('cursor replacement and end-of-feed are explicit', () => {
  const payload = response([entry(tweet(1))]);
  payload.data.home.home_timeline_urt.instructions.push({
    type: 'TimelineReplaceEntry',
    entry: { entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value: 'replacement' } },
  });
  assert.equal(parseFollowing(payload).bottomCursor, 'replacement');
  assert.equal(parseFollowing(response([], null)).bottomCursor, null);
  assert.deepEqual(parseFollowing(response([], null)).posts, []);
});

test('unknown payloads and API errors fail closed instead of returning another feed', () => {
  assert.throws(
    () => parseFollowing({ errors: [{ message: 'Expired' }] }),
    /Following response changed/,
  );
  assert.throws(
    () =>
      parseFollowing({
        data: {
          home: {
            home_timeline_urt: {
              instructions: [{ type: 'NewUnexpectedLayout' }],
            },
          },
        },
      }),
    /unfamiliar Following layout/,
  );
});
