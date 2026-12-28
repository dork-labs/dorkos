/**
 * @vitest-environment node
 *
 * The wait of a chat that stays on a computer its agent has left (spec
 * `space-computer-contract` §9, W18): when its reset is confirmed the wait
 * ends with no turn, and a restart after the agent moved back starts none.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { SessionLimitStore, setSessionLimitStore } from '../session-limit-store.js';
import { installResumeService, resumeConfirmedWait } from '../resume-service.js';

const CHAT = 'stays-behind';
const RESETS = '2026-12-01T09:00:00.000Z';

let db: Db;
let staysOn: { computerName?: string } | undefined;
let stop: () => void;
const start = vi.fn(() => ({ runId: 'run-1' }));

/** Start the service, as a boot does. */
function boot(): void {
  stop = installResumeService({
    launchDeps: () => ({
      meshCore: undefined,
      roomSessionPlace: undefined,
      turns: { handOver: () => undefined, port: () => undefined, staysOn: () => staysOn },
    }),
    port: () => ({ start, withdraw: () => true, registerSource: () => () => {} }),
  });
}

beforeEach(async () => {
  start.mockClear();
  db = createTestDb();
  runtimeRegistry.setDb(db);
  setContinuationHoldDb(db);
  runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
  await runtimeRegistry.persistSessionRuntime(CHAT, 'claude-code', {
    kind: 'interactive',
  } as never);
  const store = new SessionLimitStore(db, () => new Date());
  setSessionLimitStore(store);
  boot();
  // A wait whose reset is confirmed, set to go on by itself.
  store.upsert({
    sessionId: CHAT,
    limit: {
      accountId: 'main',
      window: 'seven_day',
      resetsAt: RESETS,
      since: '2026-12-01T08:00:00.000Z',
      plan: { mode: 'waiting', resumeAt: RESETS, autoResume: true, resetConfirmedAt: RESETS },
      scope: 'account',
      state: 'reset-ready',
    },
    scope: 'account',
    accountPath: '/accounts/main',
    cwd: '/work/project',
  });
});
afterEach(() => {
  stop();
  setSessionLimitStore(undefined);
  db.$client.close();
});

it('ends with no turn, and starts none after a restart when the agent is back', async () => {
  staysOn = { computerName: 'Garage box' };
  await resumeConfirmedWait(CHAT);
  expect(start).not.toHaveBeenCalled();

  staysOn = undefined;
  stop();
  boot();
  await resumeConfirmedWait(CHAT);
  expect(start).not.toHaveBeenCalled();
});

it('goes on by itself in a chat whose agent never moved', async () => {
  staysOn = undefined;
  await resumeConfirmedWait(CHAT);
  expect(start).toHaveBeenCalledTimes(1);
});
