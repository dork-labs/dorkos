import type { Page, Request } from '@playwright/test';
import { test, expect } from '../../fixtures';

/**
 * A tab left open across an update sends no change until it reloads (DOR-5515).
 *
 * The server names its version on every `/api` answer. Here the browser is told
 * the server moved on under an open tab, two ways: a read answers with another
 * version, or the very first change is refused as coming from an older page.
 * Either way the switch's write never reaches the server, the page asks to
 * reload, and no button says anything about an outcome that did not happen.
 *
 * Nothing here changes the server: the only write it tries is held in the
 * browser or answered by a route mock.
 */
const NEWER = '999.0.0';
const SWITCH = 'Welcome-back notes';

/** Every config write the page sends from now on. */
function configWrites(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname === '/api/config') {
      seen.push(request);
    }
  });
  return seen;
}

test.describe('An old tab after an update', () => {
  test.beforeEach(async ({ basePage, settingsPage }) => {
    await basePage.goto();
    await basePage.waitForAppReady();
    await settingsPage.open();
    await settingsPage.switchTab('Preferences');
  });

  test('a read that names a newer server holds the write and asks to reload', async ({
    page,
    basePage,
    settingsPage,
  }) => {
    const writes = configWrites(page);
    await page.route(/\/api\/health(\?|$)/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'x-dorkos-version': NEWER },
      });
    });
    // A quiet tab's next read: the app's own window fetch hears the new version.
    await page.evaluate(() => fetch('/api/health').then(() => undefined));

    const bar = page.getByTestId('app-outdated-bar');
    await expect(bar).toContainText(
      'DorkOS was updated. Reload this tab before you save anything.'
    );

    await settingsPage.activePanel.getByRole('switch', { name: SWITCH }).click();
    await page.waitForTimeout(500);
    expect(writes).toHaveLength(0);
    await expect(page.getByText(/too late|couldn.t|not found|timed out/i)).toHaveCount(0);

    // With Settings open the message sits inside it, and the keyboard reaches Reload.
    const reloadButton = settingsPage.dialog.getByRole('button', { name: 'Reload' });
    await expect(reloadButton).toBeVisible();
    for (let i = 0; i < 60; i += 1) {
      if (await reloadButton.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(reloadButton).toBeFocused();

    // Reload starts the page over on the server as it answers now, so it no longer asks.
    await page.unroute(/\/api\/health(\?|$)/);
    await page.keyboard.press('Enter');
    await basePage.waitForAppReady();
    await expect(page.getByTestId('app-outdated-bar')).toHaveCount(0);
  });

  test('a first write the server refuses as from an older page asks to reload', async ({
    page,
    settingsPage,
  }) => {
    await page.route(/\/api\/config(\?|$)/, (route) =>
      route.request().method() === 'GET'
        ? route.fallback()
        : route.fulfill({
            status: 409,
            contentType: 'application/problem+json',
            json: { status: 409, code: 'app_version_changed', title: 'DorkOS was updated.' },
          })
    );

    await settingsPage.activePanel.getByRole('switch', { name: SWITCH }).click();

    await expect(page.getByTestId('app-outdated-bar')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByText(/too late|couldn.t|not found|timed out/i)).toHaveCount(0);
  });
});
