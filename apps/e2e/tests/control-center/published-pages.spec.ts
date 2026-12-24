import { test, expect } from '../../fixtures';
import type { Page, Route } from '@playwright/test';

/**
 * The Published pages list, level with the account site (Publish MVP step 5,
 * DOR-4843 and DOR-5415), walked in a real browser. DorkOS Publish is not
 * reachable from the test server, so the browser's own calls to `/api/pages`
 * are answered here in the 0.153.3 shapes: what is proven is the screen, its
 * dialogs and the calls it makes. The server side is proven against DorkOS
 * Publish's own test service (`page-share-link.test.ts`).
 *
 * Made-up data: one page, "Q3 deck", shared by password, opened by a list
 * address, someone with the password and someone with the link.
 */

const PAGE_ID = 'pg_e2e_q3';
const ROW = {
  pageId: PAGE_ID,
  ref: `dork:page:${PAGE_ID}`,
  title: 'Q3 deck',
  link: 'https://pages.example.test/p/q3',
  waysIn: { list: false, password: true, link: false },
  newestVersion: 2,
  pinnedVersion: null,
  shownVersion: 2,
  shownDigest: 'b'.repeat(64),
  passwordGeneration: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastChangedAt: '2026-12-15T10:00:00.000Z',
  publisher: { agentId: 'agent_e2e_atlas', name: 'Atlas' },
  room: { roomId: 'room_e2e_launch', name: '#launch' },
  kind: 'doc',
};
const VERSION = { files: 1, bytes: 10, publishedBy: 'laptop', savedBy: null, chat: null };

/**
 * Answer the app's page calls; `linkCalls` counts the share-by-link attempts,
 * and `listAdds` the bodies of each list add (DOR-5714).
 */
async function servePages(
  page: Page
): Promise<{ linkCalls: () => number; listAdds: () => unknown[] }> {
  let linkCalls = 0;
  const listAdds: unknown[] = [];
  const list: { kind: string; value: string }[] = [{ kind: 'domain', value: 'example.org' }];
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pages**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/pages') return json(route, 200, { items: [ROW], nextCursor: null });
    if (path === `/api/pages/${PAGE_ID}/opens`) {
      return json(route, 200, {
        items: [
          { at: '2026-12-16T12:10:00Z', way: 'link' },
          { at: '2026-12-16T12:05:00Z', way: 'password' },
          { at: '2026-12-16T12:00:00Z', way: 'list', email: 'sam@example.org' },
        ],
        nextCursor: null,
      });
    }
    if (path === `/api/pages/${PAGE_ID}/shared-link`) {
      linkCalls += 1;
      return json(route, 501, {
        type: 'about:blank',
        status: 501,
        code: 'link_not_available',
        title: 'Sharing by link isn’t available yet.',
        detail: 'Sharing by link isn’t available yet. A password still works.',
      });
    }
    if (path === `/api/pages/${PAGE_ID}/list-entries`) {
      const body = route.request().postDataJSON() as { add: { kind: string; value: string } };
      listAdds.push(body);
      list.push(body.add);
      return json(route, 200, {
        page: { ...ROW, waysIn: { ...ROW.waysIn, list: true } },
        added: body.add,
        ...(body.add.kind === 'domain' ? { notice: 'anyone_at_domain' } : {}),
      });
    }
    if (path === `/api/pages/${PAGE_ID}`) {
      return json(route, 200, {
        page: ROW,
        versions: [
          { ...VERSION, version: 2, digest: 'b'.repeat(64), publishedAt: '2026-12-15T10:00:00Z' },
          { ...VERSION, version: 1, digest: 'a'.repeat(64), publishedAt: '2026-12-01T10:00:00Z' },
        ].map((v) => ({ ...v, readOutsideWords: false })),
        shownFiles: [],
        source: null,
        list: [...list],
      });
    }
    return route.continue();
  });
  return { linkCalls: () => linkCalls, listAdds: () => listAdds };
}

test('the Published pages list shows a page in full and says plainly that link sharing is off', async ({
  basePage,
  page,
}, testInfo) => {
  const served = await servePages(page);
  await page.goto('/published-pages');
  await basePage.waitForAppReady();
  // The row (DOR-5778): the page, who published it and from which room, and who can open it.
  const row = page.locator(`[data-page-row="${PAGE_ID}"]`);
  await expect(row.getByRole('link', { name: 'Q3 deck', exact: true })).toBeVisible();
  await expect(row.getByText('Atlas', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: '#launch' })).toBeVisible();
  await expect(row.getByText('Password', { exact: true }).filter({ visible: true })).toBeVisible();
  // A shared page can take a new version from its menu.
  await row.getByRole('button', { name: 'More for Q3 deck' }).click();
  await expect(page.getByRole('menuitem', { name: 'Update from source' })).toBeEnabled();

  // Details: the list, the versions, and who opened it, with no link or password opener named.
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const details = page.getByRole('dialog');
  await expect(details.getByText('Someone with the link')).toBeVisible();
  await expect(details.getByText('Someone with the password')).toBeVisible();
  await expect(details.getByText('sam@example.org')).toBeVisible();
  await expect(details.getByText('Anyone at example.org')).toBeVisible();
  await expect(details.getByText('Version 2')).toBeVisible();
  await expect(details.getByText('Version 1')).toBeVisible();
  await details.screenshot({ path: testInfo.outputPath('page-details.png') });

  // Add a whole domain to its list: the app sends a domain, says who that lets in, and lists it.
  await details.getByLabel('Add someone').fill('acme.example');
  await details.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    details.getByText('Added. Anyone with email at acme.example can open it.')
  ).toBeVisible();
  await expect(details.getByText('Anyone at acme.example')).toBeVisible();
  expect(served.listAdds()).toEqual([{ add: { kind: 'domain', value: 'acme.example' } }]);
  await details.screenshot({ path: testInfo.outputPath('page-list-added.png') });
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();

  // Share by link: DorkOS Publish answers link_not_available, so the option turns off and says why.
  await page.getByRole('button', { name: 'Share Q3 deck' }).click();
  const share = page.getByRole('dialog');
  await share.getByRole('button', { name: 'Share by link' }).click();
  await expect(share.getByText('Sharing by link isn’t available yet.')).toBeVisible();
  await expect(share.getByRole('button', { name: 'Share by link' })).toBeDisabled();
  expect(served.linkCalls()).toBe(1);
  await share.screenshot({ path: testInfo.outputPath('share-link-unavailable.png') });
  await page.keyboard.press('Escape');
  await expect(share).toBeHidden();

  // Take down says the open history goes too.
  await page.getByRole('button', { name: 'More for Q3 deck' }).click();
  await page.getByRole('menuitem', { name: 'Take down' }).click();
  await expect(
    page.getByText('Its link stops working and its files are deleted. Its open history is cleared.')
  ).toBeVisible();
});
