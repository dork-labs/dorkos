/**
 * Tier A, a direct send (spec `send-to-an-agent` §4.6, P8 and P9; DOR-5319):
 * the two kill points a real `SIGKILL` cannot be aimed at. The others (its
 * caller not answered yet, waiting as a queue row, its turn started) are in
 * `apps/e2e/tests/restart/send-survives-restart.spec.ts`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentSends, turnRuns } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
import { directSendDepsFor } from '../../../startup/steps/agent-persona-deps.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { sendToAgent } from '../sends/send-capability.js';
import type { DirectSendDeps } from '../sends/send-deps.js';
import { AGENT, boot, h, kill, pass, setUpHarness, tearDownHarness } from './restart-harness.js';

// What startup registers (DOR-4928): unregistered, the place rule refuses every folder.
registerClaudeCodeFacts();

/** Words with what a careless copy loses: two spaces, a line break, letters beyond ASCII. */
const WORDS = 'Count  the boats\n– and the ferries, señor ⛴';

let deps: DirectSendDeps;

/** The next process, with the send's deps built over it as startup builds them. */
function bootWithSends(): void {
  boot();
  deps = directSendDepsFor(
    h.db,
    () =>
      ({ get: (id: string) => (id === AGENT.id ? { id, name: 'porter' } : undefined) }) as never,
    {
      agentIdForPath: () => undefined,
      resolveChat: (id) => id,
      liveRun: () => undefined,
      projectorBusy: () => false,
      chatAgentPath: async () => undefined,
    }
  ).directSendDeps;
}

/** The same send, with the same idempotency key, every time. */
const send = () =>
  sendToAgent(
    { logger: noopLogger, directSendDeps: deps },
    { to: AGENT.id, words: WORDS, idempotencyKey: 'nightly-1' },
    { caller: { kind: 'person', accountId: 'owner-1' } } as CapabilityHandlerContext
  );

beforeEach(async () => {
  await setUpHarness();
  bootWithSends();
});

afterEach(async () => {
  await tearDownHarness();
});

it('killed before the commit: nothing was saved, and the same key starts it afresh (P8, P9)', async () => {
  // The last write of the transaction never happens, as when the process dies there.
  vi.spyOn(deps.store, 'record').mockImplementation(() => {
    throw new Error('the process died here');
  });
  await expect(send()).rejects.toThrow('the process died here');

  kill();
  bootWithSends();
  await pass();
  expect(h.db.select().from(turnRuns).all()).toEqual([]);
  expect(h.db.select().from(agentSends).all()).toEqual([]);
  expect(h.answered).toEqual([]);

  expect(await send()).toMatchObject({ repeat: false });
  await pass();
  expect(h.answered).toEqual([WORDS]);
});

it('killed after the answer, before the hand-over: runs once, word for word, and the key answers that run (P8, P9)', async () => {
  const first = await send();
  expect(h.answered).toEqual([]);

  kill();
  bootWithSends();
  expect(await send()).toMatchObject({ repeat: true, runId: first.runId, chat: first.chat });
  await pass();
  await pass();
  expect(h.answered).toEqual([WORDS]);
  expect(h.record!.store.get(first.runId)).toMatchObject({ ending: 'completed' });
  expect(await send()).toMatchObject({ repeat: true, runId: first.runId });
  expect(h.db.select().from(turnRuns).all()).toHaveLength(1);
});
