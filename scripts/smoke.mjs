import { _electron as electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { entry, response, tweet, repost, idAt } from '../test/fixtures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'test-output');
await mkdir(output, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), 'x-simple-test-'));
// CI containers may not support Chromium's sandbox. This opt-in affects only
// the synthetic test process, never the installed application.
const electronArgs = process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : [];
const errors = [];
const launch = args =>
  electron.launch({
    args: [...electronArgs, root, ...args],
    env: { ...process.env, FOLLOWING_DATA_DIR: temp },
  });
async function screenshot(page, name) {
  // A visible DOM does not guarantee Electron has submitted a compositor frame.
  // Xvfb can otherwise reject the first capture even though the app loaded.
  await page.waitForFunction(() =>
    performance.getEntriesByType('paint').some(entry => entry.name === 'first-contentful-paint'),
  );
  await page.evaluate(
    () =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await page.screenshot({ path: path.join(output, name), fullPage: true });
}
let application;
try {
  application = await launch(['--demo']);
  const page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('article.post');
  assert.equal(await page.locator('article.post').count(), 3);
  assert.match(await page.locator('#status').innerText(), /Demo preview/);
  assert.equal(await page.locator('.repost').count(), 1);
  assert.equal(await page.locator('.quote').count(), 1);
  assert.equal(await page.locator('#older').isVisible(), false);
  await screenshot(page, 'desktop.png');
  await page.keyboard.press('j');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.eventId), '103');
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(460, 850),
  );
  await screenshot(page, 'narrow.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('.author-name').first().click();
  await page.waitForSelector('#profile-header:not([hidden])');
  assert.match(await page.locator('#profile-name').innerText(), /Field Notes/);
  await page.locator('#follow-user').click();
  assert.match(await page.locator('#relationship-status').innerText(), /Demo only/);
  await screenshot(page, 'profile-narrow.png');
  await page.locator('#back-following').click();
  await page.waitForSelector('#home-header:not([hidden])');
  await application.close();
  application = null;

  // A controlled X fixture exercises actual preload tab selection, CDP capture,
  // IPC, pagination, refresh replacement, errors, and local sign-out.
  application = await launch([]);
  const context = application.context();
  let feedVersion = 0;
  let requestCount = 0;
  let homeNavigations = 0;
  let abortHomeOnce = true;
  let forYouDelivered = false;
  let profileFollowing = false;
  let profileRequested = false;
  let profileProtected = false;
  let failRelationship = false;
  const relationships = [];
  const profileUser = () => ({
    __typename: 'User',
    rest_id: '200',
    core: { name: 'Outside Person', screen_name: 'outsider' },
    profile_bio: { description: 'Synthetic profile biography.' },
    relationship_perspectives: { following: profileFollowing },
    follow_request_sent: profileRequested,
    privacy: { protected: profileProtected },
  });
  await context.route('https://x.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/UserByScreenName')) {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ data: { user: { result: profileUser() } } }),
      });
    } else if (url.pathname.endsWith('/UserOriginalsTimeline')) {
      const variables = JSON.parse(url.searchParams.get('variables'));
      const own = (minutes, text) =>
        entry(
          tweet(minutes, {
            handle: 'outsider',
            userId: variables.userId,
            following: profileFollowing,
            text,
          }),
        );
      const entries =
        profileProtected && !profileFollowing
          ? []
          : variables.cursor
            ? [own(-30, 'Older profile post')]
            : [
                own(11, 'Newest profile post'),
                own(10, 'Earlier profile post'),
                {
                  entryId: 'profile-originals-conversation-123',
                  content: {
                    entryType: 'TimelineTimelineModule',
                    items: [
                      {
                        item: {
                          itemContent: own(9, 'Profile conversation post').content.itemContent,
                        },
                      },
                      {
                        item: {
                          itemContent: entry(
                            tweet(98, { userId: '999', text: 'UNWANTED CONVERSATION CONTEXT' }),
                          ).content.itemContent,
                        },
                      },
                    ],
                  },
                },
                entry(tweet(99, { userId: '999', text: 'UNWANTED PROFILE CONTEXT' })),
                {
                  entryId: 'cursor-bottom',
                  content: { cursorType: 'Bottom', value: 'older-profile' },
                },
              ];
      const body = {
        data: {
          user: {
            result: {
              rest_id: variables.userId,
              timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] } },
            },
          },
        },
      };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    } else if (/\/friendships\/(create|destroy)\.json$/.test(url.pathname)) {
      const userId = new URLSearchParams(route.request().postData()).get('user_id');
      relationships.push({ userId, operation: url.pathname.split('/').at(-1) });
      if (failRelationship) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
        return;
      }
      const wanted = url.pathname.endsWith('/create.json');
      profileFollowing = wanted && !profileProtected;
      profileRequested = wanted && profileProtected;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          id_str: userId,
          following: profileFollowing,
          follow_request_sent: profileRequested,
        }),
      });
    } else if (url.pathname === '/outsider') {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body>
        <main data-testid="primaryColumn">
          <button data-testid="999-follow">Decoy follow control</button>
          <button id="relationship">Loading</button>
          <div style="height:6000px">Synthetic profile page</div>
        </main>
        <script>
          let following = false;
          const button = document.querySelector('#relationship');
          const gql = (operation, variables) => fetch('/i/api/graphql/fixture/' + operation + '?variables=' + encodeURIComponent(JSON.stringify(variables)));
          const update = () => {
            button.dataset.testid = '200-' + (following ? 'unfollow' : 'follow');
            button.textContent = following ? 'Following' : 'Follow';
          };
          gql('UserByScreenName', { screen_name: 'outsider' }).then(r => r.json()).then(data => {
            following = data.data.user.result.relationship_perspectives.following;
            update();
          });
          gql('UserOriginalsTimeline', { userId: '200' });
          gql('UserOriginalsTimeline', { userId: '999' });
          const change = async () => {
            const response = await fetch('/i/api/1.1/friendships/' + (following ? 'destroy' : 'create') + '.json', {
              method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'user_id=200'
            });
            if (response.ok) { following = (await response.json()).following; update(); }
          };
          button.onclick = () => {
            if (!following) { change(); return; }
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.textContent = 'Unfollow @outsider?';
            const confirm = document.createElement('button');
            confirm.dataset.testid = 'confirmationSheetConfirm';
            confirm.textContent = 'Unfollow';
            confirm.onclick = () => { dialog.remove(); change(); };
            dialog.append(confirm);
            document.body.append(dialog);
          };
          let loadedOlder = false;
          addEventListener('scroll', () => {
            if (!loadedOlder && scrollY > 1000) { loadedOlder = true; gql('UserOriginalsTimeline', { userId: '200', cursor: 'older-profile' }); }
          });
        </script></body></html>`,
      });
    } else if (url.pathname.endsWith('/HomeLatestTimeline')) {
      requestCount++;
      if (abortHomeOnce) {
        abortHomeOnce = false;
        await route.abort('failed');
        return;
      }
      if (feedVersion === 2) {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: '{"errors":[]}',
        });
        return;
      }
      let payload;
      if (url.searchParams.has('older'))
        payload = response([entry(tweet(-10, { text: 'Older page' }))], null);
      else if (feedVersion === 1)
        payload = response([entry(tweet(9, { text: 'Fresh replacement' }))], null);
      else
        payload = response([
          entry(tweet(1, { text: 'Followed original' })),
          entry(
            repost(
              3,
              tweet(-1440, { handle: 'outsider', following: false, text: 'Reposted outsider' }),
            ),
          ),
          entry(tweet(2, { text: '<img src=x onerror=alert(1)> &amp; safe text' })),
          entry(tweet(4, { following: false, text: 'UNWANTED UNFOLLOWED' })),
        ]);
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
    } else if (url.pathname.endsWith('/HomeTimeline')) {
      forYouDelivered = true;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(response([entry(tweet(99, { text: 'UNWANTED FOR YOU' }))])),
      });
    } else if (url.pathname === '/home') {
      homeNavigations++;
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body><main data-testid="primaryColumn">
        <button role="tab" aria-selected="true">For you</button>
        <button role="tab" aria-selected="false" id="following">Following</button>
        <div style="height:6000px">Synthetic source page</div>
        </main>
        <script>
          const endpoint = '/i/api/graphql/fixture/HomeLatestTimeline';
          const load = async () => {
            try {
              await fetch(endpoint);
              document.querySelector('#retry')?.remove();
            } catch {
              if (document.querySelector('#retry')) return;
              const button = document.createElement('button');
              button.id = 'retry';
              button.textContent = 'Retry';
              button.onclick = load;
              document.querySelector('main').append(button);
            }
          };
          fetch('/i/api/graphql/fixture/HomeTimeline').catch(() => {});
          document.querySelector('#following').onclick = async function() {
            document.querySelector('[role=tab]').setAttribute('aria-selected', 'false');
            this.setAttribute('aria-selected', 'true');
            await load();
          };
          let olderRequested = false;
          addEventListener('scroll', () => {
            if (!olderRequested && scrollY > 1000) {
              olderRequested = true;
              fetch(endpoint + '?older=1');
            }
          });
        </script></body></html>`,
      });
    } else {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body>
        <input autocomplete="username" aria-label="Synthetic username">
        <a href="/home">Complete synthetic sign-in</a>
      </body></html>`,
      });
    }
  });
  const reader = await application.firstWindow();
  reader.on('pageerror', error => errors.push(error.message));
  await reader.waitForSelector('#connect');
  const sourcePromise = context.waitForEvent('page');
  await reader.click('#connect');
  const source = await sourcePromise;
  await source.waitForSelector('a');
  await source.click('a');
  await reader.waitForSelector('#status.error');
  await source.getByRole('button', { name: 'Retry', exact: true }).waitFor();
  await reader.click('#refresh');
  await reader.waitForFunction(() => document.querySelectorAll('article.post').length === 3);
  assert.equal(
    homeNavigations,
    1,
    'Refresh must recover a failed native feed request without restarting X',
  );
  assert.deepEqual(
    await reader
      .locator('article.post')
      .evaluateAll(nodes => nodes.map(node => node.dataset.eventId)),
    [idAt(3), idAt(2), idAt(1)],
  );
  assert.match(await reader.locator('#feed').innerText(), /Reposted outsider/);
  assert.doesNotMatch(await reader.locator('#feed').innerText(), /UNWANTED/);
  assert.equal(
    await reader.locator('#feed img').count(),
    0,
    'HTML in posts must be rendered as text',
  );
  assert.equal(forYouDelivered, false, 'For You request must be blocked');
  await reader.click('#older');
  await reader.waitForFunction(() => document.querySelectorAll('article.post').length === 4);
  assert.equal(await reader.locator('#older').isVisible(), false);
  await reader.locator('.author-name').filter({ hasText: 'outsider' }).click();
  await reader.waitForFunction(
    () =>
      document.querySelector('#profile-name').textContent === 'Outside Person' &&
      document.querySelectorAll('article.post').length === 3,
  );
  assert.deepEqual(
    await reader
      .locator('article.post')
      .evaluateAll(nodes => nodes.map(node => node.dataset.eventId)),
    [idAt(11), idAt(10), idAt(9)],
  );
  assert.doesNotMatch(await reader.locator('#feed').innerText(), /UNWANTED/);
  assert.equal(relationships.length, 0, 'Viewing a profile must not follow it');
  await reader.evaluate(() => window.following.setFollowing('999', true));
  assert.equal(
    relationships.length,
    0,
    'A stale or mismatched profile action must not change another account',
  );
  await screenshot(reader, 'profile.png');
  await reader.locator('#older').click();
  await reader.waitForFunction(() => document.querySelectorAll('article.post').length === 4);
  await reader.locator('#follow-user').click();
  await reader.waitForFunction(
    () => document.querySelector('#follow-user').textContent === 'Unfollow',
  );
  assert.equal(profileFollowing, true);
  await reader.locator('#follow-user').click();
  await reader.waitForFunction(
    () => document.querySelector('#follow-user').textContent === 'Follow',
  );
  assert.equal(profileFollowing, false);
  assert.deepEqual(
    relationships,
    [
      { userId: '200', operation: 'create.json' },
      { userId: '200', operation: 'destroy.json' },
    ],
    'Only the selected account may be changed, including X’s native unfollow confirmation',
  );
  failRelationship = true;
  await reader.locator('#follow-user').click();
  await reader.waitForFunction(() =>
    document.querySelector('#relationship-status').textContent.includes('HTTP 500'),
  );
  assert.equal(await reader.locator('#follow-user').isDisabled(), true);
  assert.equal(profileFollowing, false, 'Failed changes must not be reported as successful');
  failRelationship = false;
  profileProtected = true;
  await reader.locator('#refresh').click();
  await reader.waitForFunction(
    () =>
      document.querySelector('#status').textContent.includes('protected') &&
      !document.querySelector('#follow-user').disabled,
  );
  await reader.locator('#follow-user').click();
  await reader.waitForFunction(
    () => document.querySelector('#follow-user').textContent === 'Requested',
  );
  assert.equal(profileRequested, true);
  assert.equal(profileFollowing, false);
  await reader.locator('#back-following').click();
  await reader.waitForFunction(
    () =>
      !document.querySelector('#home-header').hidden &&
      document.querySelectorAll('article.post').length === 3 &&
      !document.querySelector('#refresh').disabled,
  );
  assert.match(
    await reader.locator('#feed').innerText(),
    /Reposted outsider/,
    'Unfollowing an original author must preserve someone else’s repost',
  );
  feedVersion = 1;
  await reader.click('#refresh');
  await reader.waitForFunction(() => document.querySelectorAll('article.post').length === 1);
  assert.match(await reader.locator('#feed').innerText(), /Fresh replacement/);
  feedVersion = 2;
  await reader.click('#refresh');
  await reader.waitForFunction(() =>
    document.querySelector('#status').textContent.includes('rate-limited'),
  );
  assert.equal(
    await reader.locator('article.post').count(),
    1,
    'Errors retain the last readable feed',
  );
  await reader.click('#account');
  await reader.click('#sign-out');
  await reader.waitForSelector('#connect');
  assert.equal(await reader.locator('article.post').count(), 0);
  assert.ok(requestCount >= 4);
  assert.deepEqual(errors, []);
  console.log(
    'Electron smoke passed: responsive UI, keyboard navigation, Following-only capture, profiles, scoped Follow/Unfollow, native confirmation, failed actions, protected requests, safe text, pagination, refresh, rate limits, and sign-out.',
  );
  console.log(`Screenshots: ${output}`);
} catch (error) {
  if (application) {
    const page = await application.firstWindow();
    console.error('Fixture reader state:', await page.evaluate(() => window.following.state()));
    console.error('Page errors:', errors);
    console.error(
      'Fixture windows:',
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(window => ({
          title: window.getTitle(),
          url: window.webContents.getURL(),
          destroyed: window.webContents.isDestroyed(),
        })),
      ),
    );
    await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
  }
  throw error;
} finally {
  if (application) await application.close();
  await rm(temp, { recursive: true, force: true });
}
