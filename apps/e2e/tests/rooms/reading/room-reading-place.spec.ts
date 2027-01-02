import { test, expect } from '../../../fixtures';
import { SERVER_ROUND_TRIP_MS } from '../../../fixtures/rooms-api';
import { pressAnswer } from '../../../fixtures/press-answer';

/**
 * Where a reader is in a channel, while a request appears, is answered and goes away, and while a
 * tall draft takes room from the list. A chat's half is in `chat/interactive-prompts-one-card.ts`.
 *
 * Runs on the test-mode leg only, like its neighbours in `chromium-rooms-agents`: it lets an agent
 * answer, which anywhere else would be a real, billable turn.
 */

/** The scenario store is server-global, so these take turns. */
test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.describe('Reading a channel while an agent asks for something', () => {
  test.beforeEach(async ({ request }) => {
    const reset = await request.post('/api/test/reset');
    expect(reset.ok(), 'run this in the chromium-rooms-agents project').toBe(true);
    const bound = await request.post('/api/test/scenario', { data: { name: 'approval-gated' } });
    expect(bound.ok(), 'could not set scenario approval-gated').toBe(true);
  });

  test.afterEach(async ({ request }) => {
    await request.post('/api/test/scenario', { data: { name: 'simple-text' } });
  });

  for (const reader of ['further up', 'at the newest message'] as const) {
    test(`someone reading ${reader} stays there`, async ({
      page,
      basePage,
      roomsApi,
      roomsPage,
    }) => {
      const tag = roomsApi.runId;
      const name = `Asker${tag}`;
      const agent = await roomsApi.registerAgent(name, '🙋', '#7c3aed');
      const room = await roomsApi.createChannel(`reading-${tag}`, `Reading ${tag}`, [agent]);
      const notes = Array.from({ length: 30 }, (_, i) => `Note ${i + 1} about the garden`);
      await roomsApi.postEntries(room.id, notes);
      const seat = room.members.find((member) => member.author.displayName === name);
      await roomsApi.setResponseMode(room.id, seat!.author.id, 'always');

      await page.goto(`/channels?id=${room.id}`);
      await basePage.waitForAppReady();
      const { scroller } = roomsPage;
      await expect(roomsPage.entries.last()).toBeInViewport({ timeout: SERVER_ROUND_TRIP_MS });
      if (reader === 'further up') await scroller.evaluate((el) => (el.scrollTop -= 400));
      const place = () =>
        scroller.evaluate((el) => ({
          top: Math.round(el.scrollTop),
          toEnd: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
          height: el.clientHeight,
        }));
      const before = await place();
      const stays = async (when: string) => {
        if (reader === 'further up')
          await expect.poll(async () => (await place()).top, when).toBe(before.top);
        else await expect.poll(async () => (await place()).toEnd, when).toBeLessThanOrEqual(1);
      };

      await roomsApi.postEntries(room.id, ['please add the checklist']);
      const answer = page.getByText('Answer', { exact: true });
      await expect(answer).toBeVisible({ timeout: SERVER_ROUND_TRIP_MS });
      await stays('when the request appeared');

      await answer.click();
      const allow = page.getByRole('button', { name: 'Allow', exact: true });
      await expect(allow).toBeVisible();
      await stays('when the request opened');

      await pressAnswer(allow);
      await expect(answer).toHaveCount(0, { timeout: SERVER_ROUND_TRIP_MS });
      await stays('when the request went away');

      const composer = roomsPage.composer(`#reading-${tag}`);
      await composer.fill('one\ntwo\nthree\nfour\nfive\nsix');
      await expect.poll(async () => (await place()).height).toBeLessThan(before.height);
      await stays('when a tall draft took room from the list');
      await composer.fill('');
      await expect.poll(async () => (await place()).height).toBe(before.height);
      await stays('when the draft was cleared');
    });
  }
});
