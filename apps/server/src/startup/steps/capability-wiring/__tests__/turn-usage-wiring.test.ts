/**
 * A chat stop through start-up's own wiring (DOR-5015): `interruptChatTurn`
 * stops the running turn, the stop is written on its run, and the run reads
 * as stopped.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { installRunRecord, uninstallRunRecord } from '../../../../services/runs/index.js';
import type { RunStore } from '../../../../services/runs/run-store.js';
import { setChatStopRecord } from '../../../../services/conversations/chat-messages/sending/recorded-stop.js';
import { interruptChatTurn } from '../../../../services/conversations/chat-messages/chat-message-wiring.js';
import { turnFacts } from '../../../../services/session/turn-port/facts.js';
import {
  installReads,
  realComputerReads,
} from '../../../../services/runs/__tests__/computer-reads.fixture.js';
import { wireTurnUsage } from '../turn-usage-wiring.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const CHAT = 'chat-demo-wired-stop';

let db: Db;
let runs: RunStore;
let runtime: FakeAgentRuntime;

/** A run of {@link CHAT} in `status`, owned by this boot. */
function runOf(status: 'started' | 'running'): string {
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
  setChatStopRecord(undefined);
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
