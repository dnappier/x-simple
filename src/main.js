import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isFollowingURL, mergePosts, parseFollowing } from './timeline.js';
import { demoPosts, demoProfile } from './demo.js';
import { ProfileReader } from './profile-reader.js';
import { validHandle } from './profile.js';
import { retryTimelineScript } from './source-page.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
app.setName('X-simple');
app.setDesktopName('x-simple.desktop');
// Keep the established storage location so the rename preserves X sessions
// and renderer preferences, including the selected theme.
app.setPath(
  'userData',
  process.env.FOLLOWING_DATA_DIR ??
    path.join(app.getPath('appData'), demo ? 'following-demo' : 'following'),
);
app.commandLine.appendSwitch('lang', 'en-US');
let reader;
let source;
let xSession;
let profiles;
let homeDirty = false;
let profileNavigation = 0;
const demoRelationships = new Map();
let quitting = false;
let timeout;
let epoch = 0;
let viewerId;
let replaceNextPage = true;
let pending = new Map();
let state = {
  posts: [],
  phase: 'signed-out',
  message: 'Your people. In order.',
  hasMore: false,
  updatedAt: null,
  demo,
  profile: null,
};

function update(patch) {
  state = { ...state, ...patch };
  if (reader && !reader.isDestroyed()) reader.webContents.send('reader:update', state);
}

function finish(patch) {
  clearTimeout(timeout);
  update(patch);
}

function begin(message) {
  clearTimeout(timeout);
  update({ phase: 'loading', message });
  timeout = setTimeout(
    () =>
      finish({
        phase: 'error',
        message:
          'Following did not respond. Try Refresh, or open X sign-in to check your session. No other feed was loaded.',
      }),
    35000,
  );
}

function safeExternal(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function allowedSource(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      ['x.com', 'twitter.com', 'accounts.google.com', 'appleid.apple.com'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

function protect(contents, remote = false) {
  contents.setWindowOpenHandler(({ url }) => {
    if (remote && allowedSource(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 650,
          height: 800,
          autoHideMenuBar: true,
          webPreferences: {
            session: xSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }
    if (safeExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (remote && allowedSource(url)) return;
    event.preventDefault();
    if (safeExternal(url)) void shell.openExternal(url);
  });
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('did-create-window', window => protect(window.webContents, true));
}

async function identifyViewer() {
  // Only the account identifier is used. Auth tokens stay in Chromium's cookie store.
  const cookies = await xSession.cookies.get({ url: 'https://x.com', name: 'twid' });
  try {
    viewerId = decodeURIComponent(cookies[0]?.value ?? '').replace(/^u=/, '') || undefined;
  } catch {
    viewerId = undefined;
  }
}

async function attachSource() {
  if (source && !source.isDestroyed()) return source;
  source = new BrowserWindow({
    title: 'X-simple — X sign-in',
    width: 1100,
    height: 820,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    webPreferences: {
      session: xSession,
      preload: path.join(root, 'source-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  source.on('close', event => {
    if (!quitting) {
      event.preventDefault();
      source.hide();
    }
  });
  protect(source.webContents, true);
  source.webContents.on('did-start-navigation', (_event, url, _inPlace, mainFrame) => {
    if (mainFrame && /^https:\/\/(?:x|twitter)\.com\/home(?:[?#]|$)/.test(url)) source.hide();
  });
  source.webContents.on('render-process-gone', () => {
    finish({ phase: 'error', message: 'The X connection stopped. Refresh to reconnect.' });
    source.destroy();
    source = null;
  });
  // Initialize the renderer before attaching CDP; an uninitialized hidden
  // target can leave Network.enable waiting indefinitely.
  await source.loadURL('about:blank');
  source.webContents.debugger.attach('1.3');
  await source.webContents.debugger.sendCommand('Network.enable', {
    maxTotalBufferSize: 24000000,
    maxResourceBufferSize: 12000000,
  });
  source.webContents.debugger.on('message', async (_event, method, params) => {
    if (method === 'Network.requestWillBeSent' && isFollowingURL(params.request.url)) {
      pending.set(params.requestId, { status: 0, epoch });
    }
    if (method === 'Network.responseReceived' && pending.has(params.requestId)) {
      pending.get(params.requestId).status = params.response.status;
    }
    if (method === 'Network.loadingFailed' && pending.has(params.requestId)) {
      const request = pending.get(params.requestId);
      pending.delete(params.requestId);
      // X cancels superseded requests while restoring/selecting Following.
      // Keep waiting for the replacement rather than exposing a transient failure.
      if (request.epoch === epoch && !params.canceled && params.errorText !== 'net::ERR_ABORTED') {
        finish({
          phase: 'error',
          message: 'X could not load Following. Check your connection and refresh.',
        });
      }
    }
    if (method !== 'Network.loadingFinished' || !pending.has(params.requestId)) return;
    const request = pending.get(params.requestId);
    pending.delete(params.requestId);
    if (request.epoch !== epoch) return;
    try {
      if (request.status === 429) {
        finish({
          phase: 'error',
          message: 'X has rate-limited this session. Wait a while before refreshing.',
        });
        return;
      }
      if (request.status === 401 || request.status === 403) {
        finish({
          phase: 'signed-out',
          posts: [],
          hasMore: false,
          updatedAt: null,
          message: 'X needs you to sign in or verify your session.',
        });
        return;
      }
      if (request.status !== 200)
        throw new Error(`X returned HTTP ${request.status}. Try refreshing later.`);
      const response = await source.webContents.debugger.sendCommand('Network.getResponseBody', {
        requestId: params.requestId,
      });
      if (request.epoch !== epoch) return;
      const payload = JSON.parse(
        response.base64Encoded
          ? Buffer.from(response.body, 'base64').toString('utf8')
          : response.body,
      );
      await identifyViewer();
      if (request.epoch !== epoch) return;
      const parsed = parseFollowing(payload, { viewerId });
      const posts = mergePosts(replaceNextPage ? [] : state.posts, parsed.posts);
      replaceNextPage = false;
      finish({
        phase: 'ready',
        posts,
        hasMore: Boolean(parsed.bottomCursor),
        updatedAt: Date.now(),
        message: posts.length
          ? 'You choose the people. Time sets the order.'
          : 'No posts in this part of your Following feed.',
      });
      source.hide();
    } catch (error) {
      if (request.epoch !== epoch) return;
      finish({
        phase: 'error',
        message:
          error instanceof SyntaxError
            ? 'X returned an unreadable response. Try refreshing.'
            : error.message,
      });
    }
  });
  return source;
}

async function loadHome() {
  epoch++;
  replaceNextPage = true;
  pending.clear();
  await attachSource();
  await source.loadURL('https://x.com/home').catch(() => {
    finish({ phase: 'error', message: 'Could not reach X. Check your connection and refresh.' });
  });
}

async function refresh() {
  if (state.profile) {
    if (demo) return openProfile(state.profile.handle);
    return profiles.refresh();
  }
  if (state.phase === 'loading') return;
  if (demo) {
    update({ posts: demoPosts(), phase: 'ready', updatedAt: Date.now() });
    return;
  }
  if (state.phase === 'error' && source && !source.isDestroyed()) {
    begin('Retrying your Following feed…');
    try {
      if (await source.webContents.executeJavaScript(retryTimelineScript('/home'), true)) return;
    } catch {
      // Recreate/reload the source below when the native page is unavailable.
    }
  }
  begin('Checking your Following feed…');
  await loadHome();
}

async function signIn() {
  if (demo) return;
  await attachSource();
  source.show();
  source.focus();
  // A stalled home page needs a visible sign-in route; challenge/login pages stay intact.
  const current = source.webContents.getURL();
  if (!current || current === 'about:blank' || new URL(current).pathname === '/home') {
    await source.loadURL('https://x.com/i/flow/login').catch(() => {
      finish({ phase: 'error', message: 'Could not open X sign-in. Check your connection.' });
    });
  }
}

async function older() {
  if (state.profile) return demo ? undefined : profiles.older();
  if (state.phase !== 'ready' || !state.hasMore || demo) return;
  begin('Loading older posts…');
  try {
    // Let X generate its own cursor request and transaction headers.
    // No private endpoints, request hashes, or auth tokens are replayed.
    await source.webContents.executeJavaScript(`(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return true;
    })()`);
  } catch {
    finish({ phase: 'error', message: 'Could not load older posts. Refresh to reconnect.' });
  }
}

async function signOut() {
  if (demo || state.profile?.relationshipBusy) return;
  profileNavigation++;
  profiles.close();
  homeDirty = false;
  epoch++;
  replaceNextPage = true;
  clearTimeout(timeout);
  pending.clear();
  if (source && !source.isDestroyed()) source.destroy();
  source = null;
  viewerId = undefined;
  await xSession.clearStorageData();
  await xSession.clearCache();
  update({
    posts: [],
    phase: 'signed-out',
    hasMore: false,
    updatedAt: null,
    profile: null,
    message: 'Signed out. Your local X session has been cleared.',
  });
}

async function openProfile(handle) {
  if (!validHandle(handle) || state.profile?.relationshipBusy || state.phase === 'signed-out')
    return;
  const navigation = ++profileNavigation;
  if (demo) {
    const profile = demoProfile(handle);
    profile.following = demoRelationships.get(handle.toLowerCase()) ?? profile.following;
    update({ profile });
    return;
  }
  await identifyViewer();
  if (
    navigation !== profileNavigation ||
    state.phase === 'signed-out' ||
    state.profile?.relationshipBusy
  )
    return;
  await profiles.open(handle, viewerId);
}

async function showHome() {
  if (state.profile?.relationshipBusy) return;
  profileNavigation++;
  profiles.close();
  update({ profile: null });
  if (homeDirty) {
    homeDirty = false;
    await refresh();
  }
}

async function setFollowing(id, wanted) {
  // Bind the click to the account the renderer actually displayed.
  if (!state.profile || state.profile.id !== id || typeof wanted !== 'boolean') return;
  if (demo) {
    demoRelationships.set(state.profile.handle.toLowerCase(), wanted);
    update({
      profile: {
        ...state.profile,
        following: wanted,
        relationshipMessage: `Demo only · ${wanted ? 'followed' : 'unfollowed'} @${state.profile.handle}.`,
      },
    });
    return;
  }
  homeDirty = true;
  await profiles.setFollowing(wanted);
}

function registerIPC() {
  const handlers = {
    state: () => state,
    refresh,
    older,
    'sign-in': signIn,
    'sign-out': signOut,
    profile: openProfile,
    home: showHome,
    'set-following': setFollowing,
    open: url => {
      if (typeof url === 'string' && safeExternal(url)) return shell.openExternal(url);
    },
  };
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(`reader:${name}`, async (event, ...args) => {
      if (
        event.sender !== reader.webContents ||
        event.senderFrame !== reader.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(path.join(root, 'ui/index.html')).href
      ) {
        throw new Error('Untrusted caller');
      }
      try {
        return await handler(...args);
      } catch {
        finish({
          phase: 'error',
          message: 'The X connection could not complete this action. Try refreshing.',
        });
      }
    });
  }
  ipcMain.on('source:state', (event, status) => {
    if (
      !source ||
      event.sender !== source.webContents ||
      event.senderFrame !== source.webContents.mainFrame
    )
      return;
    if (status === 'following') {
      source.hide();
    } else if (status === 'login' || status === 'verification') {
      profileNavigation++;
      profiles.close();
      finish({
        phase: 'signed-out',
        posts: [],
        hasMore: false,
        updatedAt: null,
        profile: null,
        message:
          status === 'verification'
            ? 'Complete X’s verification in the sign-in window.'
            : 'Sign in to read your Following feed.',
      });
    }
  });
}

async function start() {
  Menu.setApplicationMenu(null);
  xSession = session.fromPartition(demo ? 'following-demo' : 'persist:following-x');
  xSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  xSession.setPermissionCheckHandler(() => false);
  const userAgent = xSession
    .getUserAgent()
    .replace(/\sElectron\/\S+/, '')
    .replace(/\s(?:following|x-simple)\/\S+/gi, '');
  xSession.setUserAgent(userAgent, 'en-US,en;q=0.9');
  profiles = new ProfileReader({
    session: xSession,
    protect,
    onUpdate: profile => update({ profile }),
    onRelationship: profile => {
      homeDirty = true;
      if (!profile.following) {
        // Remove posts by the unfollowed actor; preserve others' reposts of them.
        update({
          posts: state.posts.filter(post => {
            const actor = post.repostedBy ?? post.author;
            return (
              actor.id !== profile.id && actor.handle.toLowerCase() !== profile.handle.toLowerCase()
            );
          }),
        });
      }
    },
  });
  // Do not even fetch the algorithmic home feed in the source window.
  xSession.webRequest.onBeforeRequest(
    {
      urls: [
        '*://x.com/i/api/graphql/*/HomeTimeline*',
        '*://twitter.com/i/api/graphql/*/HomeTimeline*',
      ],
    },
    (_details, callback) => callback({ cancel: true }),
  );
  reader = new BrowserWindow({
    title: 'X-simple',
    width: 1060,
    height: 940,
    minWidth: 420,
    minHeight: 580,
    backgroundColor: '#101513',
    autoHideMenuBar: true,
    icon: path.join(root, '../assets/following.png'),
    webPreferences: {
      preload: path.join(root, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  protect(reader.webContents);
  reader.on('closed', () => app.quit());
  reader.webContents.on('before-input-event', (event, input) => {
    if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      void refresh();
    }
  });
  registerIPC();
  if (demo)
    update({
      phase: 'ready',
      posts: demoPosts(),
      updatedAt: Date.now(),
      message: 'Demo preview · sample posts, not your X feed.',
    });
  await reader.loadFile(path.join(root, 'ui/index.html'));
  if (!demo) {
    const cookies = await xSession.cookies.get({ url: 'https://x.com', name: 'auth_token' });
    if (cookies.length) await refresh();
  }
}

app.on('before-quit', () => {
  quitting = true;
  clearTimeout(timeout);
  profiles?.close();
});
app.on('window-all-closed', () => app.quit());
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    reader?.show();
    reader?.focus();
  });
  app
    .whenReady()
    .then(start)
    .catch(error => {
      console.error('X-simple could not start:', error.message);
      app.quit();
    });
}
