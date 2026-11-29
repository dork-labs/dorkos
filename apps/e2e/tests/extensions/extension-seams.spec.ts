import { expect, type APIRequestContext } from '@playwright/test';
import { test } from '../../fixtures/base';
import { BasePage } from '../../pages/BasePage.js';
import { ChatPage } from '../../pages/ChatPage.js';
import { RightPanelPage } from '../../pages/RightPanelPage.js';
import { openFromCommandPalette } from '../../pages/command-palette.js';
import { appFrame, appPage } from '../../pages/app-frame.js';
import { PHONE } from '../rooms/room-sheet-helpers.js';

/**
 * The extension seams, seen in a real browser (spec `flow-multiproject` §12,
 * phase 2): an extension's page, its status-bar item and its tab dot, and the
 * sidebar's Apps door and the Apps page that list it (DOR-3970).
 *
 * **Two halves, one file.** The first half drives the `hello-world` core
 * extension, which is the worked example of the client seams (DOR-2525). The
 * second half — a raised decision under its project heading, answered with 👍
 * — belongs to the inbox fixture extension and lands with DOR-2523 as a second
 * `describe` below; nothing in the first half assumes it is alone.
 *
 * Runs in the `chromium-extension-seams` project against the test-mode leg, so
 * the chat it opens can never start a billable turn. `hello-world` ships turned
 * off; the suite turns it on for its own tests and back off afterwards, because
 * the server is shared with every other test-mode project and a page, a status
 * item and a right-panel tab nobody asked for must not outlive this file.
 */

// eslint-disable-next-line no-restricted-syntax -- E2E test config; no env.ts available
const MOCK_PORT = process.env.DORKOS_MOCK_PORT || '4243';
const API_URL = `http://localhost:${MOCK_PORT}`;

/** The id the core extension ships under. */
const HELLO = 'hello-world';
/** Its name, which titles the sandboxed frame each of its views runs in. */
const HELLO_NAME = 'Hello World';
/** Its ⌘K command's label, which is also what is typed to find it. */
const TOGGLE_DOT = 'Hello World: Toggle Tab Dot';
/** That command's option: an app's command is named "<label>, <app>" (DOR-4282). */
const TOGGLE_DOT_OPTION = `${TOGGLE_DOT}, ${HELLO_NAME}`;

/** Turn a core extension on or off through the same route Settings uses (`PUT`/`DELETE …/enabled`). */
async function setEnabled(request: APIRequestContext, id: string, enabled: boolean) {
  const url = `${API_URL}/api/extensions/${id}/enabled`;
  const response = await (enabled ? request.put(url) : request.delete(url));
  expect(response.ok(), `${enabled ? 'enable' : 'disable'} ${id}: ${await response.text()}`).toBe(
    true
  );
}

test.describe('Extension seams — hello-world’s page, status item and tab dot', () => {
  // One enable/disable around the whole half: the tests share the extension.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ request }) => {
    await setEnabled(request, HELLO, true);
  });

  test.afterAll(async ({ request }) => {
    await setEnabled(request, HELLO, false);
  });

  test('opens its page from the command palette, and a reload lands back on it', async ({
    page,
  }) => {
    await page.goto('/');
    await new BasePage(page).waitForAppReady();

    // ⌘K lists the app by its name (DOR-3970), not its page's title.
    await openFromCommandPalette(page, 'Hello World');
    await expect(page).toHaveURL(/\/x\/hello-world$/);
    // The app draws its page inside its own sandboxed frame (DOR-3293).
    const app = appFrame(appPage(page), HELLO_NAME);
    await expect(app.getByRole('heading', { name: 'Hello, there' })).toBeVisible();

    // Something bookmarkable in the page's own query survives the reload too.
    await app.getByLabel('Your name').fill('Kai');
    await expect(page).toHaveURL(/\/x\/hello-world\?name=Kai$/);

    // Reload: the address arrives before the extension has loaded, so the
    // route must say "Starting…" — never "not available" — and then the page.
    // Both are transient, so a recorder installed before the app boots watches
    // every frame of the load instead of hoping a locator looks at the right
    // moment.
    await page.addInitScript(() => {
      const seen = { waited: false, unavailable: false, said: '' };
      (window as Window & { __pageLoadSeen?: typeof seen }).__pageLoadSeen = seen;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="extension-page-loading"]')) seen.waited = true;
        if (document.body?.textContent?.includes('This page isn’t available')) {
          seen.unavailable = true;
          // What it said, so a failure names which empty state flashed.
          seen.said ||= document.querySelector('[data-slot="empty-state"]')?.textContent ?? '';
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    // The extension may otherwise activate before its lazy route mounts. Hold
    // its actual bundle so the loading state is exercised deterministically.
    let releaseBundle!: () => void;
    const bundleGate = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });
    const bundle = (url: URL) => url.pathname === '/api/extensions/hello-world/bundle';
    let completed = Promise.resolve();
    const handler = (route: import('@playwright/test').Route) => {
      completed = bundleGate.then(() => route.continue());
      return completed;
    };
    await page.route(bundle, handler);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('extension-page-loading').getByText('Starting…')).toBeVisible();
    } finally {
      releaseBundle();
      await completed;
      await page.unroute(bundle, handler);
    }
    await expect(app.getByRole('heading', { name: 'Hello, Kai' })).toBeVisible();
    const seen = (await page.evaluate(
      () =>
        (
          window as Window & {
            __pageLoadSeen?: { waited: boolean; unavailable: boolean; said: string };
          }
        ).__pageLoadSeen
    ))!;
    expect(seen.waited, 'the reload waited on the app first').toBe(true);
    expect(seen.said, 'the reload never said the page was unavailable').toBe('');
    expect(seen.unavailable).toBe(false);
    await expect(page.getByTestId('extension-page-loading')).toHaveCount(0);
  });

  test('gives its page a full-height frame, so an app root at height:100% is not blank', async ({
    page,
  }) => {
    await page.goto(`/x/${HELLO}`);
    const app = appFrame(appPage(page), HELLO_NAME);
    await expect(app.getByRole('heading', { name: 'Hello, there' })).toBeVisible();

    // An app whose root is `height:100%` (Media Library's shape) inside the
    // real frame document: it must be as tall as the frame, never 0 px.
    const root = app.locator('#root');
    const measured = await root.evaluate((element) => {
      const probe = document.createElement('div');
      probe.style.height = '100%';
      element.append(probe);
      const filled = probe.getBoundingClientRect().height;
      probe.remove();
      return { filled, frameHeight: document.documentElement.clientHeight };
    });
    expect(measured.frameHeight).toBeGreaterThan(0);
    expect(measured.filled).toBeGreaterThan(0);
    expect(Math.abs(measured.filled - measured.frameHeight)).toBeLessThanOrEqual(1);

    // A page taller than its slot (mkt-ads, mkt-core) must be reachable: a
    // wheel over it really scrolls, not merely "the content is taller".
    await root.evaluate((element) => {
      const tall = document.createElement('div');
      tall.dataset.testid = 'tall-probe';
      tall.style.height = '4000px';
      element.append(tall);
      element.scrollTop = 0;
    });
    try {
      await root.hover();
      await page.mouse.wheel(0, 600);
      await expect
        .poll(() => root.evaluate((element) => element.scrollTop), {
          message: 'a wheel over a tall page scrolls it inside the frame',
        })
        .toBeGreaterThan(0);
    } finally {
      await root.evaluate((element) =>
        element.querySelector('[data-testid="tall-probe"]')?.remove()
      );
    }
  });

  test('shows its item in a chat’s status bar', async ({ page }) => {
    const chat = new ChatPage(page);
    await chat.goto();
    // The item shows only for a chat with a folder, and a chat has one once it
    // has started. On this leg the reply is scripted, so nothing is billed.
    // Unique per run: a retry reopens the same chat, and the send is matched by text.
    await chat.sendAndLand(`Say hello to the status bar (${Date.now()})`);

    const statusLine = page.getByTestId('status-line');
    const item = statusLine.getByRole('group', { name: 'Hello World' });
    await expect(item).toBeVisible();
    // What it says is drawn inside the app's own frame (DOR-3293).
    await expect(appFrame(item, HELLO_NAME).getByText(/^Hello/)).toBeVisible();
  });

  test('marks its right-panel tab with a dot, and clears it', async ({ page }) => {
    const chat = new ChatPage(page);
    await chat.goto();
    const panel = new RightPanelPage(page);
    await panel.ensureTabStripOpen();
    await expect(panel.header.getByRole('tab', { name: 'Hello', exact: true })).toBeVisible();

    await openFromCommandPalette(page, TOGGLE_DOT, TOGGLE_DOT_OPTION);
    const marked = panel.header.getByRole('tab', { name: 'Hello, something needs you' });
    await expect(marked).toBeVisible();
    await expect(marked.locator('[data-slot="right-panel-tab-marker"]')).toBeVisible();

    await openFromCommandPalette(page, TOGGLE_DOT, TOGGLE_DOT_OPTION);
    await expect(panel.header.getByRole('tab', { name: 'Hello', exact: true })).toBeVisible();
    await expect(panel.header.locator('[data-slot="right-panel-tab-marker"]')).toHaveCount(0);
  });

  test('lists it on the Apps page, pins it under the Apps door, and opens it from there', async ({
    page,
  }) => {
    await page.goto('/');
    const base = new BasePage(page);
    await base.ensureSidebarOpen();

    // The door replaced the bottom Add-ons section (DOR-3970).
    await expect(page.locator('[data-sidebar-section="addons"]')).toHaveCount(0);
    await page.getByTestId('apps-door').click();
    await expect(page).toHaveURL(/\/apps$/);

    const tile = page.getByTestId(`apps-tile-${HELLO}`);
    await expect(tile).toBeVisible();

    // Pin it, unless the one-time seed already did.
    const pinned = page.getByTestId(`apps-pinned-${HELLO}`);
    if ((await pinned.count()) === 0) {
      await tile.hover();
      await page
        .getByRole('button', { name: /actions$/ })
        .filter({ visible: true })
        .first()
        .click();
      await page.getByRole('menuitem', { name: 'Pin' }).click();
    }
    await expect(pinned).toBeVisible();

    await pinned.click();
    await expect(page).toHaveURL(/\/x\/hello-world/);
    await expect(
      appFrame(appPage(page), HELLO_NAME).getByRole('heading', { name: 'Hello, there' })
    ).toBeVisible();
    await expect(pinned).toHaveAttribute('aria-current', 'page');
  });

  test.describe('on a phone', () => {
    test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

    test('reaches it from the Home tab’s Apps door, as a row', async ({ page }) => {
      await page.goto('/');
      await new BasePage(page).waitForAppReady();

      await page.getByTestId('mobile-tab-home').click();
      await page.getByTestId('mobile-tab-panel-home').getByTestId('apps-door').click();
      await expect(page).toHaveURL(/\/apps$/);

      await page.getByTestId(`apps-tile-${HELLO}`).click();
      await expect(page).toHaveURL(/\/x\/hello-world/);
      await expect(
        appFrame(appPage(page), HELLO_NAME).getByRole('heading', { name: 'Hello, there' })
      ).toBeVisible();
    });
  });
});
