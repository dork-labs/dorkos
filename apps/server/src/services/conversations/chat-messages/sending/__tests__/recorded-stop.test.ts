/**
 * A chat stop is written on the run like the Stop button's (DOR-5015), and the
 * run record's "any stop" read counts it, and a pause, so the turn's usage
 * reads `stopped`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  installRunRecord,
  recordStopReceipt,
  recordStopRequest,
  uninstallRunRecord,
  type StopRequestRef,
} from '../../../../runs/index.js';
import type { RunStore } from '../../../../runs/run-store.js';
import { turnFacts } from '../../../../session/turn-port/facts.js';
import { setChatStopRecord, stopWithRecord } from '../recorded-stop.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const CHAT = 'chat-demo-stop';

let db: Db;
let runs: RunStore;

/** A running run of {@link CHAT}, owned by this boot. */
function runningRun(): string {
  const run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'running',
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
  // A plain record; `startup/steps/capability-wiring/__tests__/turn-usage-wiring.test.ts` drives start-up's own.
  setChatStopRecord({
    request: (sessionId) => recordStopRequest(sessionId, { via: 'stop' }),
    receipt: (request, receipt) =>
      recordStopReceipt(request as StopRequestRef | undefined, receipt),
  });
});

afterEach(() => {
  setChatStopRecord(undefined);
  uninstallRunRecord();
});

describe('a stop the run can see', () => {
  it('writes a chat stop and its receipt on the live run', async () => {
    const runId = runningRun();
    const receipt = await stopWithRecord(CHAT, async () => ({
      outcome: 'acked',
      runtime: 'codex',
    }));
    expect(receipt.outcome).toBe('acked');
    expect(runs.get(runId)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'stop', outcome: 'acked' }),
    ]);
    expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(true);
  });

  it('writes a failed receipt when the stop never reaches the runtime, and counts it as no stop', async () => {
    const runId = runningRun();
    const down = new Error('runtime gone');
    await expect(
      stopWithRecord(CHAT, async () => {
        throw down;
      })
    ).rejects.toBe(down);
    expect(runs.get(runId)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'stop', outcome: 'failed' }),
    ]);
    expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(false);
  });

  it('counts a pause as a stop, where the queue’s own read does not', () => {
    const runId = runningRun();
    recordStopRequest(CHAT, { via: 'pause' });
    expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(true);
    expect(turnFacts()?.dispatcher.stopAsked(runId)).toBe(false);
  });

  it('reads no stop on a run nobody stopped', () => {
    const runId = runningRun();
    expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(false);
  });
});
