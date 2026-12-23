import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { test } from '../../fixtures/base';
import { randomUUID } from 'node:crypto';
import { ChatPage } from '../../pages/ChatPage.js';

/**
 * What a chat waits on, as a person sees it (spec `one-wake-and-watchers` §8,
 * proofs P7 and P8), on a phone and on a desktop.
 *
 * - **P7.** A watcher fires while the chat's turn runs: its wake waits in the
 *   queue labelled "Wake from <App>, waiting for this turn to end", and the
 *   person can remove it there. Firing the same event again runs nothing.
 * - **P8.** A watch's line sits above the composer until the watch reaches its
 *   deadline; then the line goes and a quiet history line says why. The
 *   person's Stop waiting does the same with its own line.
 *
 * The watch itself is put on the chat through `/api/test/wakes` (a watch is
 * made only inside a mini app's live tool call, which a browser cannot make),
 * for a made-up app that is not installed, so the line says it is off;
 * the fire, its delivery, the queue and the stream are the production path.
 * The deadline is ended there too, since the shortest one is a minute.
 */

// eslint-disable-next-line no-restricted-syntax -- E2E test config; no env.ts available
const MOCK_PORT = process.env.DORKOS_MOCK_PORT || '4243';
const API_URL = `http://localhost:${MOCK_PORT}`;

/** The mock server is shared mutable state; the reset in `beforeEach` is global. */
test.describe.configure({ mode: 'default' });

const SIZES = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
] as const;

/** The chat's id as the server files it: the url's, once the first message re-keyed it. */
async function chatIdOf(chat: ChatPage): Promise<string> {
  const id = await chat.getSessionId();
  if (!id) throw new Error('The chat has no id yet.');
  return id;
}

async function watch(request: APIRequestContext, sessionId: string, label: string) {
  const res = await request.post(`${API_URL}/api/test/wakes/watch`, { data: { sessionId, label } });
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { registrationId: string }).registrationId;
}

async function fire(request: APIRequestContext, registrationId: string, eventId: string) {
  const res = await request.post(`${API_URL}/api/test/wakes/fire`, {
    data: { registrationId, eventId, text: 'PR #123 in acme/site was merged by demo-user.' },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { status: 'saved' | 'repeat'; fireId: string };
}

const wakesLine = (page: Page) => page.getByTestId('session-wakes-line');

for (const size of SIZES) {
  test.describe(`a chat's watches (${size.name})`, () => {
    test.setTimeout(90_000);
    let agentDir: string;

    test.beforeEach(async ({ page, request }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await request.post(`${API_URL}/api/test/reset`);
      await request.patch(`${API_URL}/api/config`, {
        data: {
          onboarding: { dismissedAt: new Date().toISOString() },
          telemetry: { userHasDecided: true },
        },
      });
      const seeded = await request.post(`${API_URL}/api/test/seed-agent`);
      expect(seeded.ok(), await seeded.text()).toBe(true);
      ({ agentDir } = (await seeded.json()) as { agentDir: string });
    });

    test.afterEach(async ({ request }) => {
      await request.post(`${API_URL}/api/test/reset`);
    });

    test('P8: the line shows until the deadline, then a history line says why', async ({
      page,
      request,
    }) => {
      const chat = new ChatPage(page);
      await chat.goto(randomUUID(), { dir: agentDir, draft: true });
      await chat.sendAndLand('Watch PR 123 for me');
      const sessionId = await chatIdOf(chat);

      const first = await watch(request, sessionId, 'PR #123 in acme/site');
      await expect(wakesLine(page)).toContainText(
        'Waiting on PR #123 in acme/site. demo-watcher is off, so nothing can arrive.',
        { timeout: 15_000 }
      );
      const second = await watch(request, sessionId, 'PR #9 in acme/docs');
      await expect(wakesLine(page)).toContainText('Waiting on 2 things · until', {
        timeout: 15_000,
      });

      // The person stops one from the list.
      await page.getByRole('button', { name: 'Show what this chat waits on' }).click();
      const rows = page.getByTestId('session-wakes-row');
      await expect(rows).toHaveCount(2);
      await rows
        .filter({ hasText: 'PR #9 in acme/docs' })
        .getByRole('button', {
          name: 'Stop waiting',
        })
        .click();
      await expect(page.getByTestId('wake-ended-line')).toContainText(
        'You stopped waiting on PR #9 in acme/docs.',
        { timeout: 15_000 }
      );
      // The chat is told once, by a wake headed with its app, matched by its fence's nonce.
      await expect(page.getByTestId('transcript-feed')).toContainText('Wake from demo-watcher', {
        timeout: 20_000,
      });

      // The other reaches its deadline: the line goes, and its history line shows.
      const expired = await request.post(`${API_URL}/api/test/wakes/expire`, {
        data: { registrationId: first },
      });
      expect(expired.ok(), await expired.text()).toBe(true);
      await expect(page.getByTestId('transcript-feed')).toContainText(
        'Stopped waiting on PR #123 in acme/site. It reached its time limit.',
        { timeout: 15_000 }
      );
      await expect(page.getByText(/^Waiting on /)).toHaveCount(0, { timeout: 15_000 });
      expect(second).not.toBe(first);
      await page.screenshot({ path: test.info().outputPath(`wakes-ended-${size.name}.png`) });
    });

    test('P7: a wake fired mid-turn waits in the queue, and removing it runs nothing', async ({
      page,
      request,
    }) => {
      // A turn that keeps working while the wake arrives.
      await request.post(`${API_URL}/api/test/scenario`, { data: { name: 'long-turn' } });
      const chat = new ChatPage(page);
      await chat.goto(randomUUID(), { dir: agentDir, draft: true });
      await chat.sendMessage('Migrate the auth tokens table');
      await expect(page.getByTestId('transcript-feed')).toContainText(/Working on it/, {
        timeout: 20_000,
      });
      const sessionId = await chatIdOf(chat);

      const registrationId = await watch(request, sessionId, 'PR #123 in acme/site');
      const saved = await fire(request, registrationId, 'merged');
      expect(saved.status).toBe('saved');

      const row = page.getByRole('button', {
        name: /Wake from demo-watcher, waiting for this turn to end/,
      });
      await expect(row).toBeVisible({ timeout: 20_000 });
      await expect(wakesLine(page)).toContainText('1 wake waiting to run · after this turn');
      await page.screenshot({ path: test.info().outputPath(`wakes-queued-${size.name}.png`) });

      // The person removes it; it runs nowhere.
      await page.getByRole('button', { name: 'Remove queued message 1' }).click();
      await expect(row).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByText(/wake waiting to run/)).toHaveCount(0, { timeout: 15_000 });

      // Removing a wake is final for that event: the same event again is a repeat.
      const again = await fire(request, registrationId, 'merged');
      expect(again).toEqual({ status: 'repeat', fireId: saved.fireId });
      await expect(row).toHaveCount(0);
    });
  });
}
