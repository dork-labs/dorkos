/**
 * Several tools waiting at once are one card, and the conversation stays in view.
 *
 * Registered by `chat-mock-prompts.spec.ts` and named to match the cockpit leg's ignore list, for the
 * two reasons `interactive-prompts.ts` gives.
 *
 * @module tests/chat/interactive-prompts-one-card
 */
import { expect, type Page } from '@playwright/test';
import { test } from '../../fixtures/base';
import { pressAnswer } from '../../fixtures/press-answer';
import { ChatPage } from '../../pages/ChatPage.js';
import type { InteractivePromptsDeps } from './interactive-prompts.js';

/** See the note in `interactive-prompts.ts`: a ceiling, not a delay. */
const SERVER_ROUND_TRIP_MS = 30_000;

/** A laptop window, and a phone. */
const WINDOWS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];

/** The card that takes answers. One that was just answered is `inert` while it leaves. */
const answeringCard = (page: Page) =>
  page.locator('[data-prompt-keys-for]:not([inert])').getByTestId('tool-approval');

/**
 * Register the one-card suite onto the calling spec file's worker.
 *
 * @param deps - The test-mode API base URL and the seeded agent directory.
 */
export function registerOneApprovalCardTests({ apiUrl, agentDir }: InteractivePromptsDeps): void {
  test.describe('several tools waiting — one card at a time', () => {
    for (const size of WINDOWS) {
      test(`the last message, the answers and Stop stay in view at ${size.width}×${size.height}`, async ({
        page,
        request,
      }) => {
        await page.setViewportSize(size);
        const chatPage = new ChatPage(page);
        await chatPage.goto(undefined, { dir: agentDir() });
        const session = () => new URL(page.url()).searchParams.get('session');
        await expect.poll(session, { timeout: SERVER_ROUND_TRIP_MS }).not.toBeNull();
        const bound = await request.post(`${apiUrl}/api/test/scenario`, {
          data: { name: 'approval-batch', sessionId: session() },
        });
        expect(bound.ok(), 'could not bind scenario approval-batch').toBe(true);
        const group = page.getByText('3 tools are waiting on you');
        await chatPage.sendUntil('do the three things', group, SERVER_ROUND_TRIP_MS);

        const card = page.getByTestId('tool-approval');
        const lastMessage = page
          .getByTestId('transcript-feed')
          .getByText('Three changes are ready. They all need your go-ahead.');
        const inView = async (...answers: RegExp[]) => {
          await expect(lastMessage).toBeInViewport({ ratio: 1 });
          for (const name of [...answers, /^Stop$/]) {
            await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
          }
        };

        await expect(card).toHaveCount(0);
        await inView(/^Allow all 3$/, /^Don’t allow any$/, /^One by one$/);

        await page.getByRole('button', { name: 'One by one' }).click();
        await expect(group).toHaveCount(0);
        await expect(card).toHaveCount(1);
        await expect(page.getByText('1 of 3')).toBeVisible();
        await inView(/^Allow(?!\s+all)/, /^Don’t allow(?!\s+any)/, /^See all$/);

        const allow = answeringCard(page).getByRole('button', { name: /^Allow(?!\s+all)/ });
        await pressAnswer(allow);
        await expect(page.getByText('1 of 2')).toBeVisible({ timeout: SERVER_ROUND_TRIP_MS });
        await inView(/^Allow(?!\s+all)/, /^Don’t allow(?!\s+any)/, /^See all$/);

        // The last one is a plain card. Answering it also leaves the chat free for the next test.
        await pressAnswer(allow);
        await expect(page.getByText(/^1 of \d$/)).toHaveCount(0, { timeout: SERVER_ROUND_TRIP_MS });
        await expect(page.getByRole('button', { name: 'See all' })).toHaveCount(0);
        await pressAnswer(allow);
        const settled = page.getByTestId('transcript-feed').getByText('BATCH-SETTLED: 3 of 3');
        await expect(settled).toBeVisible({ timeout: SERVER_ROUND_TRIP_MS });
      });
    }

    test('someone reading further up is not moved when a card appears, changes or goes away', async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      const chatPage = new ChatPage(page);
      await chatPage.goto(undefined, { dir: agentDir() });
      const session = () => new URL(page.url()).searchParams.get('session');
      await expect.poll(session, { timeout: SERVER_ROUND_TRIP_MS }).not.toBeNull();
      const lines = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n');
      const feed = page.getByTestId('transcript-feed');
      await chatPage.sendUntil(lines, feed.getByText(/^Echo:/), SERVER_ROUND_TRIP_MS);
      await chatPage.waitForTurnToEnd();

      const line = feed.getByText('Line 20').first();
      const top = async () => Math.round((await line.boundingBox())?.y ?? NaN);
      // The list still moves for a moment as a reply lands. Scroll up until the line holds still.
      let before: number | null = null;
      let since = 0;
      await expect
        .poll(
          async () => {
            if ((await top()) !== before) {
              await line.evaluate((el) => el.scrollIntoView({ block: 'center' }));
              before = await top();
              since = Date.now();
            }
            return Date.now() - since;
          },
          { intervals: [100], timeout: SERVER_ROUND_TRIP_MS }
        )
        .toBeGreaterThan(1_000);

      const bound = await request.post(`${apiUrl}/api/test/scenario`, {
        data: { name: 'approval-batch', sessionId: session() },
      });
      expect(bound.ok(), 'could not bind scenario approval-batch').toBe(true);
      // Sent from elsewhere: sending from this window would take the reader to the end.
      const sent = await request.post(`${apiUrl}/api/sessions/${session()}/messages`, {
        data: { content: 'do the three things', cwd: agentDir(), agentPath: agentDir() },
      });
      expect(sent.status(), await sent.text()).toBe(202);

      const all = page.getByRole('button', { name: 'Allow all 3' });
      const allow = answeringCard(page).getByRole('button', { name: /^Allow/ });
      await expect(all).toBeEnabled({ timeout: SERVER_ROUND_TRIP_MS });
      expect(await top(), 'moved when the card appeared').toBe(before);

      await page.getByRole('button', { name: 'One by one' }).click();
      await expect(allow).toBeEnabled();
      expect(await top(), 'moved when one card replaced the group').toBe(before);

      await page.getByRole('button', { name: 'See all' }).click();
      await expect(all).toBeEnabled();
      expect(await top(), 'moved when the group came back').toBe(before);

      // Answered, so the chat is also free for the next test.
      await pressAnswer(all);
      await expect(all).toHaveCount(0, { timeout: SERVER_ROUND_TRIP_MS });
      await chatPage.waitForTurnToEnd();
      // Same after the last reply lands: held there, not only passing through.
      const leftAt = Date.now();
      await expect
        .poll(async () => ((await top()) === before ? Date.now() - leftAt : -1), {
          message: 'moved when the card went away',
          intervals: [100],
        })
        .toBeGreaterThan(1_000);
    });
  });
}
