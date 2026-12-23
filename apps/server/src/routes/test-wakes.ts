/**
 * `POST /api/test/wakes/{watch,fire,expire}`: put a watcher's watch on a chat,
 * fire it, or end it at its deadline, for the browser specs of spec
 * `one-wake-and-watchers` §8 (P7, P8).
 *
 * **Why this seam exists.** A watch is made only inside a live tool call of a
 * mini app that runs in its own process (§7.1), and its shortest deadline is a
 * minute. A browser spec can do neither, so this makes the registration
 * straight in the wake store, for a made-up app id, and ends one at its
 * deadline now. Everything after is the production path: `fire` saves the fire
 * and its `wake_chat` effect, the worker delivers it through the turn port, and
 * the chat's stream carries `wakes_update`.
 *
 * Hung under `/api/test` only in test mode (`startup/runtimes.ts`), through
 * `addTestControlGroup`, so the path does not exist in production.
 *
 * @module routes/test-wakes
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { getRunRecord } from '../services/runs/index.js';
import { chatKeyOf } from '../services/session/turn-port/index.js';

/** The made-up mini app every test watch belongs to. */
const TEST_WATCHER = 'demo-watcher';

const WatchSchema = z.object({ sessionId: z.string().min(1), label: z.string().min(1) });
const FireSchema = z.object({
  registrationId: z.string().min(1),
  eventId: z.string().min(1),
  text: z.string().min(1),
});
const ExpireSchema = z.object({ registrationId: z.string().min(1) });

/**
 * Build the routes, mounted at `/api/test/wakes`.
 *
 * @returns The routes.
 */
export function createTestWakeRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const store = () => getRunRecord()?.wakes;
  const notReady = (c: Parameters<typeof problem>[0]) =>
    problem(c, 'temporarily_unavailable', { detail: 'The run record isn’t ready yet.' });

  router.post('/watch', (c) => {
    const parsed = WatchSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const wakes = store();
    if (!wakes) return notReady(c);
    const saved = wakes.create({
      sessionId: chatKeyOf(parsed.data.sessionId),
      extensionId: TEST_WATCHER,
      label: parsed.data.label,
    });
    return c.json({ registrationId: saved.id });
  });

  router.post('/fire', async (c) => {
    const parsed = FireSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const wakes = store();
    if (!wakes) return notReady(c);
    const answer = await wakes.fire({
      ...parsed.data,
      extensionId: TEST_WATCHER,
      appName: TEST_WATCHER,
    });
    return c.json(answer);
  });

  router.post('/expire', (c) => {
    const parsed = ExpireSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const wakes = store();
    if (!wakes) return notReady(c);
    const ended = wakes.end(parsed.data.registrationId, 'expired', 'deadline');
    return c.json({ state: ended.state });
  });

  return router;
}
