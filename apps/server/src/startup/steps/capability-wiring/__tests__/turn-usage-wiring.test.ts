/**
 * A chat stop (DOR-5015): `interruptChatTurn` stops the running turn through
 * the turn port (W9), the stop is written on its run, and the run reads as
 * stopped; a run still starting is left alone, as before (DOR-5566).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { installRunRecord, uninstallRunRecord } from '../../../../services/runs/index.js';
import type { RunStore } from '../../../../services/runs/run-store.js';
import { interruptChatTurn } from '../../../../services/conversations/chat-messages/chat-message-wiring.js';
import { setChatStopper } from '../../../../services/conversations/chat-messages/sending/recorded-stop.js';
import { turnFacts } from '../../../../services/session/turn-port/facts.js';
import {
  installReads,
  realComputerReads,
} from '../../../../services/runs/__tests__/computer-reads.fixture.js';
import { wireTurnUsage } from '../turn-usage-wiring.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../../services/rooms/reseat/required-launch-store.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const CHAT = 'chat-demo-wired-stop';

let db: Db;
let runs: RunStore;
let runtime: FakeAgentRuntime;

/** A run of {@link CHAT} in `status`, owned by this boot. */
function runOf(status: 'starting' | 'started' | 'running'): string {
  const run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status,
      ownerEpoch: EPOCH,
      leaseUntil: Date.now() + 60_000,
      startedAt: new Date().toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

beforeEach(() => {
  db = createTestDb();
  runs = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  runtime = new FakeAgentRuntime('opencode');
  runtime.interruptQuery.mockResolvedValue({ outcome: 'acked', runtime: 'opencode' });
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('opencode');
  db.insert(sessionMetadata)
    .values({ sessionId: CHAT, runtime: 'opencode', createdAt: new Date().toISOString() })
    .run();
  installReads({ ...realComputerReads(), chatBusy: async () => true });
  wireTurnUsage();
});

afterEach(() => {
  setChatStopper(undefined);
  installReads(undefined);
  uninstallRunRecord();
});

it('writes the stop on the running run, which then reads stopped', async () => {
  const runId = runOf('running');
  await expect(interruptChatTurn(CHAT)).resolves.toBe(true);
  expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
  expect(runs.get(runId)?.endingDetail.stopRequests).toEqual([
    expect.objectContaining({ via: 'stop', outcome: 'acked' }),
  ]);
  expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(true);
});

it('writes nothing on a run still starting, and still asks the runtime', async () => {
  const runId = runOf('starting');
  await interruptChatTurn(CHAT);
  expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
  expect(runs.get(runId)?.endingDetail.stopRequests).toBeUndefined();
});

it('asks no runtime around the port when start-up has not wired the stop', async () => {
  runOf('running');
  setChatStopper(undefined);
  await expect(interruptChatTurn(CHAT)).rejects.toThrow();
  expect(runtime.interruptQuery).not.toHaveBeenCalled();
});
