/**
 * @vitest-environment node
 *
 * A Stop from the web is written on the run, the same one call as the Stop
 * button's, so the turn's ending and usage read `stopped` (DOR-5015).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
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
import { CHAT, facts, harness } from './relay-request-server.fixtures.js';
import type { RelaySessionFacts } from '../../relay-serves.js';

const EPOCH = '01BOOTEPOCH000000000000000';

let db: Db;
let runs: RunStore;

beforeEach(() => {
  db = createTestDb();
  runs = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
});

afterEach(() => uninstallRunRecord());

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

/** The relay over `chats`, its Stop written on the run as start-up wires it (`startup/space-views.ts`). */
function wiredHarness(chats?: RelaySessionFacts[]) {
  return harness({
    ...(chats ? { chats } : {}),
    deps: {
      recordStop: {
        request: (sessionId) => recordStopRequest(sessionId, { via: 'stop' }),
        receipt: (request, receipt) =>
          recordStopReceipt(request as StopRequestRef | undefined, receipt),
      },
    },
  });
}

it('writes nothing on the run of a chat the relay does not serve', async () => {
  const runId = runningRun();
  const h = wiredHarness([facts(CHAT, { launchOrigin: 'schedule' })]);

  h.send('i', { op: 'session.interrupt', sessionId: CHAT });
  await h.settle();

  expect(h.answerTo('i')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  expect(runs.get(runId)?.endingDetail.stopRequests ?? []).toEqual([]);
  expect(turnFacts()?.dispatcher.anyStopAsked(runId)).toBe(false);
});

it('writes a web Stop and its receipt on the running run, which then reads stopped', async () => {
  const run = { id: runningRun() };
  const h = wiredHarness();
  h.runtime.interruptQuery.mockResolvedValue({ outcome: 'acked', runtime: 'claude-code' });

  h.send('i', { op: 'session.interrupt', sessionId: CHAT });
  await h.settle();

  expect(h.answerTo('i')).toMatchObject({ ok: true });
  expect(runs.get(run.id)?.endingDetail.stopRequests).toEqual([
    expect.objectContaining({ via: 'stop', outcome: 'acked' }),
  ]);
  expect(turnFacts()?.dispatcher.anyStopAsked(run.id)).toBe(true);
});
