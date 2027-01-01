import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures';
import { runAxe } from '../../axe';

/**
 * The accessibility gate over every Dev Playground showcase the Claude account
 * UI added (spec `claude-account-ui` §12, Accessibility row): the account chip
 * and an open popover, the cached usage and context items, the continue
 * picker, the Settings account sections, the header badge, the sidebar's
 * account marks, the account palette, and every out-of-usage banner state
 * and transcript marker, in light and dark. Nothing is
 * skipped: a finding here is a defect to fix, never an entry in an allowlist.
 *
 * No server, no seeding: the playground renders every state from fixtures,
 * which is what lets this be a `@smoke` spec (the pattern of
 * `dashboard-sidebar/sidebar-model-showcase.spec.ts`).
 */

/** The first navigation to `/dev` compiles the playground; see the sidebar showcase spec. */
const PLAYGROUND_COLD_START_MS = 90_000;

/** Each playground page and the showcase sections on it, by section id. */
const PAGES: { path: string; sections: string[] }[] = [
  {
    path: '/dev/conversation',
    sections: [
      'accountitem',
      'accountpopover',
      'usagestatusitem',
      'contextitem',
      'continueonaccountdialog',
      'accountlimitbanner',
      'accountlimitmarker',
    ],
  },
  { path: '/dev/settings', sections: ['claude-code-accounts', 'runtime-usage'] },
  { path: '/dev/one-bar', sections: ['accountbadge'] },
  { path: '/dev/tokens', sections: ['account-palette'] },
];

/** Every out-of-usage banner state the showcase draws (spec §6.7), and its markers. */
const BANNER_COUNT = 13;
const MARKER_COUNT = 5;

/**
 * Switch the playground's theme and wait until the document wears it.
 *
 * @param page - The page under test.
 * @param theme - Which theme to put the document in.
 */
async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${theme} theme$`, 'i') }).click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(theme === 'dark');
}

/**
 * Bring a region into view and prove it fits the viewport, then run axe over
 * it. axe's contrast check silently skips text outside the viewport, so a
 * region taller than the viewport would pass without being looked at.
 *
 * @param page - The page under test.
 * @param selector - The region to scan.
 * @param what - What the region is, for the failure message.
 */
async function scan(page: Page, selector: string, what: string): Promise<string[]> {
  const region = page.locator(selector).first();
  await expect(region, `${what} is on the page`).toBeVisible();
  await region.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const fits = await region.evaluate(
    (el) => el.getBoundingClientRect().height <= window.innerHeight
  );
  expect(fits, `${what} must fit the viewport for axe to see all of it; raise the height`).toBe(
    true
  );
  const results = await runAxe(page, selector);
  const found: string[] = [];
  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      const target = node.target.join(' ');
      found.push(
        `${what}: ${violation.id} (${violation.impact}): ${target}: ${node.failureSummary?.replace(/\s+/g, ' ')}`
      );
    }
  }
  return found;
}

test.describe('Claude account UI showcases @smoke', () => {
  // Tall enough for the tallest section (Settings' accounts, ~7850px since each
  // row gained its "Only for" line and "Limit to projects…" and the section a
  // "Project limits" list, DOR-2526, then a DorkOS credits entry and its notes
  // in each Runs on showcase, DOR-2623, then each row's sign-in state and
  // button, DOR-3245, which took it past 9000px): axe does not look at text
  // outside the viewport, and `scan` fails rather than pass a region it could not see.
  test.use({ viewport: { width: 1440, height: 12000 } });
  test.describe.configure({ timeout: 240_000 });

  for (const theme of ['light', 'dark'] as const) {
    test(`every account showcase has no axe violations in the ${theme} theme`, async ({ page }) => {
      const violations: string[] = [];
      for (const { path, sections } of PAGES) {
        await page.goto(path);
        await expect(page.locator(`#${sections[0]}`)).toBeVisible({
          timeout: PLAYGROUND_COLD_START_MS,
        });
        await setTheme(page, theme);

        if (path === '/dev/conversation') {
          // Every banner state and marker drew, so none of them is skipped.
          await expect(
            page.locator('#accountlimitbanner [data-slot="account-limit-banner"]')
          ).toHaveCount(BANNER_COUNT);
          await expect(
            page.locator('#accountlimitmarker [data-slot="account-limit-marker"]')
          ).toHaveCount(MARKER_COUNT);
        }

        for (const section of sections) {
          violations.push(...(await scan(page, `#${section}`, `${path}#${section}`)));
        }

        if (path === '/dev/conversation') {
          // An open popover: the out chip with its continue action.
          await page
            .locator('#accountpopover')
            .getByRole('button', { name: /Acct 3/ })
            .last()
            .click();
          violations.push(...(await scan(page, '[role="dialog"]', 'the open AccountPopover')));
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);

          // Every kind of usage tooltip, whole: the inverted surface, so its
          // labels, notes and "as of" line all need 4.5:1 there (04 §13).
          const section = page.locator('#usagestatusitem');
          const tooltips: [string, ReturnType<typeof section.locator>][] = [
            ['near the limit', section.getByLabel('Subscription usage').nth(1)],
            ['out', section.getByLabel('Subscription usage').nth(2)],
            ['stale', section.locator('[data-stale="true"]').first()],
            ['pay-as-you-go', section.getByLabel('Chat cost').last()],
          ];
          for (const [what, trigger] of tooltips) {
            await trigger.hover();
            const tip = page.locator('[data-slot="tooltip-content"]');
            await expect(tip).toBeVisible();
            violations.push(
              ...(await scan(page, '[data-slot="tooltip-content"]', `the ${what} usage tooltip`))
            );
            await page.keyboard.press('Escape');
            await page.mouse.move(0, 0);
            await expect(tip).toHaveCount(0);
          }

          // The other status-bar tooltips on the same inverted surface: the
          // context item's (with its "as of" line) and the subagents item's.
          const others: [string, ReturnType<typeof page.locator>][] = [
            ['context', page.locator('#contextitem').getByLabel('Context window usage').first()],
            [
              'subagents',
              page.locator('[data-testid="status-item-subagents"] [aria-label]').first(),
            ],
          ];
          for (const [what, trigger] of others) {
            await trigger.scrollIntoViewIfNeeded();
            await trigger.hover();
            const tip = page.locator('[data-slot="tooltip-content"]');
            await expect(tip).toBeVisible();
            violations.push(
              ...(await scan(page, '[data-slot="tooltip-content"]', `the ${what} tooltip`))
            );
            await page.keyboard.press('Escape');
            await page.mouse.move(0, 0);
            await expect(tip).toHaveCount(0);
          }

          // The open usage reveal while out: its amber overage note and its red
          // "Rate limit reached" are text on the popover, so they need 4.5:1.
          await page
            .locator('#usagestatusitem')
            .getByRole('button', { name: 'Open the out-of-usage reveal' })
            .click();
          await expect(page.getByRole('dialog').getByText('Rate limit reached')).toBeVisible();
          violations.push(...(await scan(page, '[role="dialog"]', 'the open UsageRevealPopover')));
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);

          // The open picker.
          await page
            .locator('#continueonaccountdialog')
            .getByRole('button', { name: 'Open the picker' })
            .first()
            .click();
          await expect(
            page.getByRole('dialog', { name: 'Continue on another account' })
          ).toBeVisible();
          await expect(page.getByRole('radio').first()).toBeVisible();
          violations.push(
            ...(await scan(page, '[role="dialog"]', 'the open ContinueOnAccountDialog'))
          );
          await page.keyboard.press('Escape');
        }
      }

      expect(violations, `axe found a11y defects in the ${theme} theme`).toEqual([]);
    });
  }
});

/** The "Agents may pick this account" switch, which the showcase draws both open and locked. */
const PICK_SWITCH = 'claude-account-agents-may-pick';

/**
 * The whole rule row flips its switch on a phone. The tap area is pure CSS, so
 * only a browser can tell whether a tap on the words reaches the switch.
 */
test.describe('Claude account rules on a phone @smoke', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test.describe.configure({ timeout: 240_000 });

  test('a tap on the words reaches the switch, and a locked row ignores it', async ({ page }) => {
    await page.goto('/dev/settings');
    const section = page.locator('#claude-code-accounts');
    await expect(section).toBeVisible({ timeout: PLAYGROUND_COLD_START_MS });
    // The page opens a demo dialog over itself.
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Watch from the document: the playground redraws the section while it loads.
    await page.evaluate((testId) => {
      const { dataset } = document.documentElement;
      const isToggle = (el: Element | null) => el?.getAttribute('data-testid') === testId;
      document.addEventListener(
        'pointerdown',
        ({ target }) => {
          const row = (target as Element).closest(`:has(> [data-testid="${testId}"])`);
          const toggle = row?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
          dataset.tapped = toggle ? (toggle.disabled ? 'disabled' : 'enabled') : 'nothing';
          dataset.reached = 'no';
        },
        true
      );
      document.addEventListener(
        'click',
        ({ target }) => {
          if (isToggle(target as Element)) dataset.reached = 'yes';
        },
        true
      );
    }, PICK_SWITCH);

    for (const [state, reached] of [
      ['enabled', 'yes'],
      ['disabled', 'no'],
    ] as const) {
      const row = section.locator(`:has(> [data-testid="${PICK_SWITCH}"]:${state})`).first();
      // Aim again until the page has settled and the tap lands on this row.
      await expect(async () => {
        const words = row.locator('p');
        await words.evaluate((el) => el.scrollIntoView({ block: 'center' }), undefined, {
          timeout: 1000,
        });
        const box = (await words.boundingBox({ timeout: 1000 }))!;
        await page.touchscreen.tap(box.x + 20, box.y + box.height / 2);
        const html = page.locator('html');
        await expect(html).toHaveAttribute('data-tapped', state, { timeout: 500 });
        await expect(html).toHaveAttribute('data-reached', reached, { timeout: 500 });
      }).toPass({ timeout: 30_000 });
    }
  });
});
