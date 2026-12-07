import { normalizeUser } from './timeline.js';

export function validHandle(handle) {
  return typeof handle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(handle);
}

export function profileRequest(request) {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || !['x.com', 'api.x.com', 'twitter.com'].includes(url.hostname))
      return null;
    const operation = url.pathname.match(
      /^\/i\/api\/graphql\/[^/]+\/(UserByScreenName|UserTweets|UserOriginalsTimeline)$/,
    )?.[1];
    if (operation && request.method === 'GET') {
      const variables = JSON.parse(url.searchParams.get('variables') ?? '{}');
      if (
        operation === 'UserByScreenName'
          ? !validHandle(variables.screen_name)
          : typeof variables.userId !== 'string' || !/^\d+$/.test(variables.userId)
      )
        return null;
      return { kind: operation === 'UserByScreenName' ? 'user' : 'posts', variables };
    }
    const friendship = url.pathname.match(
      /^\/i\/api\/1\.1\/friendships\/(create|destroy)\.json$/,
    )?.[1];
    if (friendship && request.method === 'POST') {
      const body = new URLSearchParams(request.postData);
      return {
        kind: 'relationship',
        following: friendship === 'create',
        userId: body.get('user_id'),
      };
    }
  } catch {
    // Unrecognized requests never enter the profile adapter.
  }
  return null;
}

export function parseProfile(payload, handle, viewerId) {
  const raw = payload?.data?.user?.result;
  if (raw?.__typename === 'UserUnavailable' || !raw) {
    throw new Error('This X profile is unavailable, suspended, or does not exist.');
  }
  const user = normalizeUser(raw);
  if (!user || !/^\d+$/.test(user.id ?? '') || user.handle.toLowerCase() !== handle.toLowerCase()) {
    throw new Error('X returned an unexpected profile. Refresh to try again.');
  }
  const relationship = raw.relationship_perspectives ?? raw.legacy ?? {};
  return {
    ...user,
    bio: raw.profile_bio?.description ?? raw.legacy?.description ?? '',
    following: typeof user.following === 'boolean' ? user.following : null,
    followRequested: Boolean(raw.follow_request_sent ?? relationship.follow_request_sent),
    protected: Boolean(raw.privacy?.protected ?? raw.legacy?.protected),
    blocked: Boolean(relationship.blocking),
    isSelf: user.id === viewerId,
  };
}

export function confirmedRelationship(payload, userId, wantedFollowing) {
  if (payload?.errors?.length || String(payload?.id_str ?? '') !== userId) {
    throw new Error(
      'X did not confirm the requested account change. Refresh the profile to check.',
    );
  }
  const requested = payload.follow_request_sent === true;
  if (
    typeof payload.following !== 'boolean' ||
    (wantedFollowing ? !payload.following && !requested : payload.following || requested)
  ) {
    throw new Error('X did not confirm the requested follow state. Refresh the profile to check.');
  }
  return { following: payload.following, followRequested: requested };
}

// Executed only after a user presses the reader's Follow/Unfollow button.
// Target the exact profile's control; never a recommendation's follow button.
export function relationshipScript(profile, wantedFollowing) {
  return `(${clickRelationship.toString()})(${JSON.stringify({
    id: profile.id,
    handle: profile.handle,
    following: wantedFollowing,
  })})`;
}

function clickRelationship({ id, handle, following }) {
  if (
    !['x.com', 'twitter.com'].includes(location.hostname) ||
    location.pathname.toLowerCase().replace(/\/$/, '') !== `/${handle.toLowerCase()}`
  ) {
    throw new Error('The profile page changed. Refresh before trying again.');
  }
  const main =
    document.querySelector('[data-testid="primaryColumn"]') ?? document.querySelector('main');
  const control = main?.querySelector(`[data-testid="${id}-${following ? 'follow' : 'unfollow'}"]`);
  if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true') {
    throw new Error(
      'X’s follow control is unavailable. Refresh the profile to check its current state.',
    );
  }
  if (!following) {
    // X may display its own unfollow confirmation. Confirm only the same account.
    const observer = new MutationObserver(confirm);
    let timer;
    function confirm() {
      const button = document.querySelector('[data-testid="confirmationSheetConfirm"]');
      const dialog = button?.closest('[role="dialog"], [role="alertdialog"]');
      if (
        dialog &&
        (dialog.textContent.toLowerCase().match(/@[a-z0-9_]+/g) ?? []).includes(
          `@${handle.toLowerCase()}`,
        ) &&
        button.textContent.trim().toLowerCase() === 'unfollow'
      ) {
        observer.disconnect();
        clearTimeout(timer);
        button.click();
      }
    }
    observer.observe(document.documentElement, { childList: true, subtree: true });
    timer = setTimeout(() => observer.disconnect(), 5000);
    control.click();
    confirm();
  } else control.click();
  return true;
}
