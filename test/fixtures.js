// Synthetic web response fixtures. No real accounts, cookies, or captured posts.
export const BASE = Date.parse('2026-01-01T12:00:00Z');
export function idAt(minutes, sequence = 0) {
  return (((BigInt(BASE + minutes * 60000) - 1288834974657n) << 22n) + BigInt(sequence)).toString();
}
export function tweet(
  minutes,
  {
    id = idAt(minutes),
    handle = 'followed',
    following = true,
    text = `Post at ${minutes}`,
    userId = handle,
  } = {},
) {
  return {
    __typename: 'Tweet',
    rest_id: id,
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: userId,
          legacy: { name: handle, screen_name: handle, following },
        },
      },
    },
    legacy: {
      created_at: new Date(BASE + minutes * 60000).toUTCString(),
      full_text: text,
      entities: {},
    },
  };
}
export function item(result, extra = {}) {
  return { itemType: 'TimelineTweet', tweet_results: { result }, ...extra };
}
export function entry(result, extra = {}) {
  return { entryId: `tweet-${result.rest_id}`, content: { itemContent: item(result) }, ...extra };
}
export function response(entries, cursor = 'next-page') {
  return {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                ...entries,
                ...(cursor
                  ? [{ entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value: cursor } }]
                  : []),
              ],
            },
          ],
        },
      },
    },
  };
}
export function repost(minutes, original, handle = 'friend') {
  const result = tweet(minutes, { handle });
  result.legacy.retweeted_status_result = { result: original };
  return result;
}
