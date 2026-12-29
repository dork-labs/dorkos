import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures';

/**
 * On a phone, the answers of a card that waits for a yes stay where they are
 * while its time runs down and when its font lands late. A real browser is the
 * only place this can be read: it is about where words wrap.
 *
 * The cards are made up and served to the page, so one can be given the exact
 * minute and the words that used to wrap. Nothing here answers one.
 */

const PHONE = { width: 390, height: 844 };

const BASE = {
  tier: 'destructive',
  hasAgentPath: true,
  alwaysOffered: false,
  answerNeedsStepUp: false,
};

const CARDS = [
  {
    name: 'the ordinary card',
    approval: {
      ...BASE,
      approvalId: '01JZ0000000000000000000101',
      capabilityId: 'marketplace.uninstall',
      capabilityTitle: 'Uninstall a marketplace package',
      summary:
        'Scout wants to run "Uninstall a marketplace package" with name: sentry-monitor, purge: yes',
      area: null,
      requestedBy: 'Research Scout for the whole support and sales team',
    },
    // One part longer than a real code: beside it, "1 hr left" fit on a line and "59 min left"
    // did not. In a chat, "Waiting for your yes" takes that room.
    fullLine: { answerNeedsStepUp: true, requestCode: 'KZX5-EXK6-2HKR-7' },
  },
  {
    name: 'the hooks card',
    approval: {
      ...BASE,
      approvalId: '01JZ0000000000000000000102',
      capabilityId: 'harness.project_hooks',
      capabilityTitle: 'Run hooks',
      summary: 'Review these hooks.',
      area: 'packages',
      packageLabel: 'lunar-hooks',
      requestedBy: 'Research Scout',
      detail:
        'Package: "lunar-hooks"\nWorking directory: "/workspaces/acme-app"\n\nHook 1\nEvent: "PostToolUse"\nMatcher: "Bash|Write"\nCommand: "node ./hooks/check.mjs"',
    },
    // This name already leaves room for "1 hr left" and not for "59 min left".
    fullLine: {},
  },
];

/** Serve one card as everything that waits, with this long left to answer it. */
async function serveCard(page: Page, approval: (typeof CARDS)[number]['approval'], leftMs: number) {
  const now = Date.now();
  const card = {
    ...approval,
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + leftMs).toISOString(),
  };
  await page.route('**/api/approvals/pending*', (route) =>
    route.fulfill({ json: { approvals: [card], nextCursor: null } })
  );
}

/** Open the Inbox on a phone and return the card once it can be answered. */
async function openCard(
  basePage: { page: Page; waitForAppReady(): Promise<void> },
  approvalId: string
) {
  const { page } = basePage;
  await page.setViewportSize(PHONE);
  await page.goto('/activity');
  await basePage.waitForAppReady();
  await page.getByTestId('inbox-bell').click();
  const card = page.locator(`[data-approval-id="${approvalId}"]`).last();
  await expect(card.locator('[data-slot="approval-deny"]')).toBeVisible();
  return card;
}

/** How far each answer sits below the top of its card. The card itself may still be sliding in. */
function answerPlaces(card: Locator): Promise<number[]> {
  return card.evaluate((node) => {
    const { top } = node.getBoundingClientRect();
    return ['allow', 'deny'].map((answer) =>
      Math.round(
        node.querySelector(`[data-slot="approval-${answer}"]`)!.getBoundingClientRect().top - top
      )
    );
  });
}

test.describe('Card answers hold still on a phone @permissions', () => {
  for (const { name, approval, fullLine } of CARDS) {
    test(`${name}: "1 hr left" becoming "59 min left"`, async ({ basePage }) => {
      const { page } = basePage;
      await page.clock.install();
      // Half a minute over the hour, less than the page takes to open.
      await serveCard(page, { ...approval, ...fullLine }, 60 * 60_000 + 30_000);
      const card = await openCard(basePage, approval.approvalId);
      await expect(card.getByText('1 hr left')).toBeVisible();
      const before = await answerPlaces(card);

      await page.clock.fastForward(61_000);
      await expect(card.getByText('59 min left')).toBeVisible();
      expect(await answerPlaces(card)).toEqual(before);
    });

    test(`${name}: a font that lands after the answers show`, async ({ basePage }) => {
      const { page } = basePage;
      let land!: () => void;
      const landed = new Promise<void>((resolve) => {
        land = resolve;
      });
      await page.route(/\.woff2(\?|$)/, async (route) => {
        await landed;
        await route.continue();
      });
      await serveCard(page, approval, 90 * 60_000);
      const card = await openCard(basePage, approval.approvalId);
      const before = await answerPlaces(card);

      land();
      await expect
        .poll(() =>
          page.evaluate(() =>
            [...document.fonts].some(
              ({ family, status }) => family.includes('Inter') && status === 'loaded'
            )
          )
        )
        .toBe(true);
      expect(await answerPlaces(card)).toEqual(before);
    });
  }
});
