/**
 * The Stop button (W9, O18): it stops its chat's turn through the turn port,
 * writes the stop and its receipt on the run as before, and answers a stop
 * that never reached the runtime with the same `failed` receipt.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import type { RunStore } from '../../services/runs/run-store.js';
import { interruptSessionChat } from '../session-interrupt.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const CHAT = 'chat-demo-stop-button';

let db: Db;
let runs: RunStore;
let runtime: FakeAgentRuntime;

/** A `running` run of {@link CHAT}, owned by this boot. */
function runningRun(): string {
  const run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', ownerEpoch: EPOCH, leaseUntil: Date.now() + 60_000 })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

beforeEach(() => {
  db = createTestDb();
  runs = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  runtime = new FakeAgentRuntime('opencode');
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('opencode');
  db.insert(sessionMetadata)
    .values({ sessionId: CHAT, runtime: 'opencode', createdAt: new Date().toISOString() })
    .run();
});

afterEach(() => uninstallRunRecord());

it('stops the turn and writes the stop and its receipt on the run', async () => {
  const runId = runningRun();
  runtime.interruptQuery.mockResolvedValue({ outcome: 'acked', runtime: 'opencode' });

  const answer = await interruptSessionChat(CHAT);

  expect(answer.receipt).toEqual({ outcome: 'acked', runtime: 'opencode' });
  expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
  expect(runs.get(runId)?.endingDetail.stopRequests).toEqual([
    expect.objectContaining({ via: 'stop', outcome: 'acked' }),
  ]);
});

it('answers a stop that never reached the runtime as failed, on the run too', async () => {
  const runId = runningRun();
  runtime.interruptQuery.mockRejectedValue(new Error('the runtime went away'));

  const answer = await interruptSessionChat(CHAT);

  expect(answer.receipt).toEqual({
    outcome: 'failed',
    reason: 'delivery-failed',
    runtime: 'opencode',
  });
  expect(runs.get(runId)?.endingDetail.stopRequests).toEqual([
    expect.objectContaining({ via: 'stop', outcome: 'failed' }),
  ]);
});
