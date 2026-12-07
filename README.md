# X-simple

A small, focused X reader for Omarchy. Your Following feed, newest first.

[![CI](https://github.com/dnappier/x-simple/actions/workflows/ci.yml/badge.svg)](https://github.com/dnappier/x-simple/actions/workflows/ci.yml)

- Posts from accounts you follow, including their reposts of other accounts.
- Reposts sorted by **repost time**, not the original post's age.
- Photos, click-to-play videos, long posts, quotes, and followed-account replies.
- Manual refresh and load-older buttons; no algorithmic feed or infinite scroll.
- Five dark themes, with your choice saved locally.
- In-app user profiles with chronological posts and Follow/Unfollow controls.
- No messages, Grok, trends, composer, engagement counters, or notifications.

## Run

Designed for Omarchy/Linux with a graphical desktop. Requires Node.js 22.12+ and npm for setup;
Node.js 24 LTS is used in CI and selected by `.nvmrc`. Electron is installed locally.

```sh
git clone https://github.com/dnappier/x-simple.git
cd x-simple
npm ci
npm run install:desktop
~/.local/bin/x-simple
```

Or use **X-simple** in Omarchy's application launcher. Click **Sign in with X** and complete X's
normal login yourself. The sign-in window closes when the Following feed becomes available. Prefer
X's username/password login; some Google/Apple sign-in flows reject embedded browsers.

`npm run demo` opens a clearly labeled preview with sample posts, without connecting to X.
`npm start` opens the real app.

**Shortcuts:** `R` or `Ctrl+R` refresh; `J` / `K` move between posts.

## User profiles

Click an author's name, handle, or avatar to see their posts inside X-simple. Names in repost and
quote headers work too. Profiles show that person's **Posts** tab, newest first, including accounts
you don't follow. X's current Posts tab contains original posts; older layouts may also include
reposts. Reposts remain included in your home Following feed. Pinned posts stay in chronological
order. Use **Load older posts** or **Refresh** on the profile, and **Back to Following** to return
to your feed. If X fails to load a feed, **Refresh** uses its native Retry control when available,
then falls back to reopening the page.

**Follow** and **Unfollow** use your existing X session. They target the selected account's native X
button and update the reader only after X confirms the request. Protected accounts can show
**Requested** instead of **Unfollow**. Your own profile has no follow button. Failed or unconfirmed
changes require a profile refresh before another attempt. Returning to Following refreshes the feed
after an account change.

The demo supports sample profiles and simulated follow changes; it does not change any real X
account.

## Dark themes

Open **Themes** in the header and choose **Forest** (the original), **Midnight**, **Catppuccin
Mocha**, **Nord**, or **OLED** (true black). Changes apply immediately and are remembered after
restarting the app. Use the arrow keys to choose a palette, then **Done** or `Esc` to close the
picker. All themes stay dark, regardless of the system's light/dark preference.

## How it works

```text
X's website in an isolated Chromium session
  select Following
  observe HomeLatestTimeline responses only
    discard ads and unrelated conversation context
    normalize posts and repost events
    sort by event time, newest first
      render a local, read-only feed
```

X itself performs authentication, requests, cursor pagination, and transaction signing. The home
reader accepts only Following responses. A separate hidden profile window accepts
`UserByScreenName`, `UserOriginalsTimeline`, and legacy `UserTweets` responses for the selected
account, and observes the result of explicit Follow/Unfollow actions. Both use Electron's internal
debugger API. No debugger port is opened. The app does not use an X developer API key, replay
credentials, hard-code GraphQL hashes, or fetch a substitute feed. Algorithmic `HomeTimeline`
requests are blocked.

The reader and X run in separate sandboxed renderers. X has no Node.js access or access to the
reader's IPC bridge. Post text is rendered as text, not HTML. User links open in-app profiles; other
links open in your default browser. Media loads from X's media hosts. Remote website permissions,
including notifications, are denied.

## Scope and limits

- This is a website adapter, not an official X client. X can change the operation name, response
  shape, Following tab, or login requirements. Errors are shown; the app never falls back to For
  You.
- The Following tab currently needs to be named **Following** (English). X's native unfollow
  confirmation also currently needs English text.
- The app can only show posts X returns. Muted accounts, blocked accounts, disabled reposts, X
  filtering, retention limits, and rate limits still apply. It cannot guarantee a complete
  historical archive.
- Standalone entries come from the Following endpoint; explicit non-followed authors are excluded.
  Conversation modules require affirmative follow status (or your own account). Quote content and
  repost originals may be non-followed.
- A refresh starts again from the newest page. Older pages are loaded on demand. Posts are retained
  only in memory. Chromium may retain its normal web cache.
- Signing out via **Session → Sign out** clears this app's local cookies, site storage, cache, and
  current posts; it does not sign your browser out.
- X's sign-in/challenge pages appear only when requested. Follow/Unfollow are the only
  account-changing controls; the reader has no post, reply, or like actions.

App data: `$XDG_CONFIG_HOME/following` (normally `~/.config/following`). This original storage path
preserves your existing X session and saved theme. Desktop launcher:
`~/.local/share/applications/x-simple.desktop`. Existing `following` terminal shortcuts remain
compatible after installation. Source directory must stay in place; the launcher points at its local
Electron.

## Development

```sh
npm run format        # format source, tests, styles, and documentation
npm run format:check  # check formatting without changing files
npm test              # feed/profile parsers, sorting, and account-action validation
npm run check         # formatting and unit tests
npm run test:app      # real Electron smoke tests with synthetic data and local fixtures
```

Prettier and `.editorconfig` define the formatting conventions. Commit `package-lock.json` with
dependency changes; use `npm ci` for reproducible installs.

Tests and demo fixtures are synthetic, not captured personal posts. An authenticated live feed and
profile adapter must be checked separately after signing in. The smoke tests use only synthetic
follow actions.

Smoke tests create and remove an isolated temporary profile and save screenshots under ignored
`test-output/`. Set `TMPDIR` to choose a temporary directory. They do not use your installed app's
saved login.

GitHub Actions runs formatting, unit tests, and Electron smoke tests on Linux. For a headless Linux
development environment, install Electron's system dependencies and run under Xvfb:

```sh
npx playwright-core install-deps chromium
xvfb-run --auto-servernum npm run test:app
```

CI uses `npm run test:app -- --no-sandbox` because its runner may not support Chromium sandboxing.
That flag applies only to the synthetic test process. The normal app keeps its sandbox enabled.

### Project layout

```text
src/
├── main.js             # app, session, IPC, and home-feed lifecycle
├── timeline.js         # timeline parsing, filtering, and chronological ordering
├── profile.js          # profile identity and account-action validation
├── profile-reader.js   # hidden profile window and response capture
├── source-preload.cjs  # native Following-tab selection
├── source-page.js      # native Retry support
├── preload.cjs         # isolated reader IPC bridge
├── demo.js             # synthetic preview data
└── ui/                 # local reader, styles, and themes
scripts/                # desktop installation and Electron smoke tests
test/                   # unit tests and synthetic fixtures
assets/                 # application icons
```
