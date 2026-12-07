import { BrowserWindow } from 'electron';
import { mergePosts, parseUserPosts } from './timeline.js';
import {
  confirmedRelationship,
  parseProfile,
  profileRequest,
  relationshipScript,
  validHandle,
} from './profile.js';
import { retryTimelineScript } from './source-page.js';

// A separate source window preserves the home feed's pagination and position.
export class ProfileReader {
  constructor({ session, protect, onUpdate, onRelationship }) {
    Object.assign(this, { session, protect, onUpdate, onRelationship });
    this.current = null;
    this.window = null;
    this.revision = 0;
    this.relationshipVersion = 0;
    this.pending = new Map();
    this.bufferedPosts = [];
  }

  publish(patch) {
    if (!this.current) return;
    this.current = { ...this.current, ...patch };
    this.onUpdate(this.current);
  }

  finish(patch) {
    clearTimeout(this.timer);
    this.publish(patch);
  }

  begin(message) {
    clearTimeout(this.timer);
    this.publish({ phase: 'loading', message });
    this.timer = setTimeout(
      () =>
        this.finish({
          phase: 'error',
          message:
            this.current?.protected && !this.current?.following
              ? 'These posts are protected. Follow to request access.'
              : 'The profile did not respond. Refresh to try again, or check your X sign-in.',
        }),
      35000,
    );
  }

  close() {
    this.revision++;
    clearTimeout(this.timer);
    clearTimeout(this.actionTimer);
    this.pending.clear();
    this.bufferedPosts = [];
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
    this.current = null;
  }

  async open(handle, viewerId) {
    if (!validHandle(handle) || this.current?.relationshipBusy) return;
    this.close();
    const revision = this.revision;
    this.viewerId = viewerId;
    this.replaceNextPage = true;
    this.current = {
      handle,
      name: `@${handle}`,
      avatar: '',
      bio: '',
      id: null,
      following: null,
      followRequested: false,
      protected: false,
      isSelf: false,
      relationshipBusy: false,
      relationshipMessage: '',
      relationshipError: false,
      posts: [],
      hasMore: false,
      updatedAt: null,
    };
    this.begin(`Loading @${handle}…`);
    const window = new BrowserWindow({
      show: false,
      width: 1100,
      height: 820,
      backgroundColor: '#000000',
      webPreferences: {
        session: this.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    this.window = window;
    this.protect(window.webContents, true);
    window.webContents.on('render-process-gone', () => {
      if (revision === this.revision)
        this.finish({
          phase: 'error',
          message: 'The profile connection stopped. Refresh to reconnect.',
        });
    });
    try {
      await window.loadURL('about:blank');
      if (revision !== this.revision) return;
      window.webContents.debugger.attach('1.3');
      await window.webContents.debugger.sendCommand('Network.enable', {
        maxTotalBufferSize: 24000000,
        maxResourceBufferSize: 12000000,
      });
      if (revision !== this.revision) return;
      window.webContents.debugger.on('message', (_event, method, params) => {
        void this.receive(window, revision, method, params);
      });
      await window.loadURL(`https://x.com/${encodeURIComponent(handle)}`);
    } catch {
      if (revision === this.revision)
        this.finish({
          phase: 'error',
          message: 'Could not open this X profile. Check your connection and refresh.',
        });
    }
  }

  async receive(window, revision, method, params) {
    if (revision !== this.revision || !this.current) return;
    if (method === 'Network.requestWillBeSent') {
      const request = profileRequest(params.request);
      if (!request) return;
      if (
        request.kind === 'user' &&
        request.variables.screen_name?.toLowerCase() !== this.current.handle.toLowerCase()
      )
        return;
      if (
        request.kind === 'posts' &&
        (!request.variables.userId ||
          (this.current.id && request.variables.userId !== this.current.id))
      )
        return;
      if (
        request.kind === 'relationship' &&
        (!this.current.relationshipBusy ||
          request.userId !== this.current.id ||
          request.following !== this.wantedFollowing)
      )
        return;
      this.pending.set(params.requestId, {
        ...request,
        relationshipVersion: this.relationshipVersion,
      });
    }
    const request = this.pending.get(params.requestId);
    if (!request) return;
    if (method === 'Network.responseReceived') request.status = params.response.status;
    if (!['Network.loadingFinished', 'Network.loadingFailed'].includes(method)) return;
    this.pending.delete(params.requestId);
    if (
      method === 'Network.loadingFailed' &&
      request.kind !== 'relationship' &&
      (params.canceled || params.errorText === 'net::ERR_ABORTED')
    )
      return;
    try {
      if (method === 'Network.loadingFailed')
        throw new Error('X could not complete this request. Check your connection and refresh.');
      if (request.status === 429)
        throw new Error('X has rate-limited this session. Wait before trying again.');
      if ([401, 403].includes(request.status)) {
        throw new Error(
          'X denied access. This profile may be protected, or your session needs verification.',
        );
      }
      if (request.status !== 200)
        throw new Error(`X returned HTTP ${request.status}. Try again later.`);
      const response = await window.webContents.debugger.sendCommand('Network.getResponseBody', {
        requestId: params.requestId,
      });
      if (revision !== this.revision) return;
      const payload = JSON.parse(
        response.base64Encoded
          ? Buffer.from(response.body, 'base64').toString('utf8')
          : response.body,
      );
      if (request.kind === 'user') {
        const profile = parseProfile(payload, this.current.handle, this.viewerId);
        if (request.relationshipVersion !== this.relationshipVersion) {
          profile.following = this.current.following;
          profile.followRequested = this.current.followRequested;
        }
        this.publish(profile);
        for (const buffered of this.bufferedPosts.splice(0)) {
          if (buffered.userId === profile.id) this.acceptPosts(buffered.payload);
        }
      } else if (request.kind === 'posts') {
        if (!this.current.id) {
          if (this.bufferedPosts.length < 4)
            this.bufferedPosts.push({ userId: request.variables.userId, payload });
        } else if (request.variables.userId === this.current.id) this.acceptPosts(payload);
      } else if (
        this.current.relationshipBusy &&
        request.relationshipVersion === this.relationshipVersion
      ) {
        const relationship = confirmedRelationship(payload, this.current.id, this.wantedFollowing);
        clearTimeout(this.actionTimer);
        this.publish({
          ...relationship,
          relationshipBusy: false,
          relationshipError: false,
          relationshipMessage: relationship.followRequested
            ? 'Follow request sent.'
            : relationship.following
              ? `Following @${this.current.handle}.`
              : `Unfollowed @${this.current.handle}.`,
          ...(!relationship.following && this.current.protected
            ? { posts: [], hasMore: false }
            : {}),
        });
        this.onRelationship(this.current);
      }
    } catch (error) {
      if (revision !== this.revision) return;
      const message =
        error instanceof SyntaxError
          ? 'X returned an unreadable profile response. Refresh to try again.'
          : error.message;
      if (request.kind === 'relationship') this.actionFailed(message);
      else this.finish({ phase: 'error', message });
    }
  }

  acceptPosts(payload) {
    const parsed = parseUserPosts(payload, this.current.id);
    const posts = mergePosts(this.replaceNextPage ? [] : this.current.posts, parsed.posts);
    this.replaceNextPage = false;
    this.finish({
      posts,
      hasMore: Boolean(parsed.bottomCursor),
      phase: 'ready',
      updatedAt: Date.now(),
      message: posts.length
        ? `Posts by @${this.current.handle} · newest first`
        : this.current.protected && !this.current.following
          ? 'These posts are protected. Follow to request access.'
          : 'This profile has no posts to show.',
    });
  }

  async refresh() {
    if (!this.current || this.current.relationshipBusy) return;
    const revision = this.revision;
    if (
      this.current.phase === 'error' &&
      !this.current.relationshipError &&
      this.window &&
      !this.window.isDestroyed()
    ) {
      this.begin('Retrying profile posts…');
      try {
        if (
          await this.window.webContents.executeJavaScript(
            retryTimelineScript(`/${this.current.handle}`),
            true,
          )
        )
          return;
      } catch {
        // Reopen below if X no longer has a usable retry control.
      }
      if (revision !== this.revision) return;
    }
    await this.open(this.current.handle, this.viewerId);
  }

  async older() {
    if (
      !this.current ||
      this.current.phase !== 'ready' ||
      !this.current.hasMore ||
      this.current.relationshipBusy
    )
      return;
    const revision = this.revision;
    this.begin('Loading older profile posts…');
    try {
      await this.window.webContents.executeJavaScript(
        'window.scrollTo(0, document.documentElement.scrollHeight)',
      );
    } catch {
      if (revision === this.revision)
        this.finish({
          phase: 'error',
          message: 'Could not load older posts. Refresh the profile.',
        });
    }
  }

  actionFailed(message) {
    clearTimeout(this.actionTimer);
    // After an ambiguous failure, require a fresh read before offering another action.
    this.publish({
      relationshipBusy: false,
      relationshipError: true,
      relationshipMessage: message,
    });
  }

  async setFollowing(wanted) {
    const profile = this.current;
    if (
      !profile ||
      typeof wanted !== 'boolean' ||
      typeof profile.following !== 'boolean' ||
      profile.following === wanted ||
      profile.isSelf ||
      profile.followRequested ||
      profile.blocked ||
      profile.relationshipBusy ||
      profile.relationshipError ||
      !profile.id ||
      profile.phase === 'loading'
    )
      return;
    const revision = this.revision;
    this.relationshipVersion++;
    this.wantedFollowing = wanted;
    this.publish({
      relationshipBusy: true,
      relationshipMessage: wanted ? 'Following…' : 'Unfollowing…',
      relationshipError: false,
    });
    this.actionTimer = setTimeout(
      () =>
        this.actionFailed(
          'X did not confirm the change. Refresh the profile to check before trying again.',
        ),
      15000,
    );
    try {
      await this.window.webContents.executeJavaScript(relationshipScript(profile, wanted), true);
    } catch (error) {
      if (revision === this.revision) this.actionFailed(error.message);
    }
  }
}
