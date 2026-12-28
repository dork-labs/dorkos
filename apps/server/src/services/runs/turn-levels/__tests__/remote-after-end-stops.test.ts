/**
 * A stop asked of a chat whose turn on another computer has ended (spec
 * `space-computer-contract` §5.6 item 5; step W17), through the run record's
 * own stop door: it lands on every such run whose background work may still
 * go on, and what ends that work's rules is told.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  getRunRecord,
  installRunRecord,
  recordStopRequest,
  uninstallRunRecord,
} from '../../index.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { installAfterEndStop } from '../after-end-stops.js';

const OWNER = remoteRunOwner('dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH', '01HZY8X3K7Q4M2N6P9R5T1V0WK');
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a01';
const HOUR = 60 * 60_000;

let db: Db;
let told: ReturnType<typeof vi.fn<(runId: string, why: 'stopped' | 'paused') => void>>;

beforeEach(() => {
  db = createTestDb();
  installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  told = vi.fn<(runId: string, why: 'stopped' | 'paused') => void>();
  installAfterEndStop(told);
});

afterEach(() => {
  installAfterEndStop(null);
  uninstallRunRecord();
});

/** A run of the chat that registered an item (unless `work` is false), ended `ago` ms ago or live. */
function runOf(ago: number | null, { owner = OWNER, work = true } = {}): string {
  const { store } = getRunRecord()!;
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  const set = (values: Partial<typeof turnRuns.$inferInsert>) =>
    db.update(turnRuns).set(values).where(eq(turnRuns.id, run.id)).run();
  set({ status: 'running', agentId: AGENT, ownerEpoch: owner });
  if (work) {
    createRunBackgroundWork(db, store).register({
      kind: 'background_work_registered',
      actor: { kind: 'agent', agentId: AGENT },
      at: Date.now(),
      runId: run.id,
      backgroundWorkId: 'bash-1',
      workKind: 'bash',
      label: 'Build',
      startedAt: Date.now(),
    });
  }
  if (ago !== null) {
    set({ status: 'settled', endedAt: new Date(Date.now() - ago).toISOString() });
  }
  return run.id;
}

const stopsOn = (runId: string) =>
  getRunRecord()!
    .store.get(runId)!
    .endingDetail.afterEndStops?.map((stop) => stop.via);

const flushed = () => new Promise((resolve) => setImmediate(resolve));

describe('a stop after a turn on another computer ended', () => {
  it('lands on each ended run whose background work may still go on, and is told', async () => {
    const runs = [runOf(2_000), runOf(1_000)];
    recordStopRequest(CHAT, { via: 'stop' });
    await flushed();
    expect(runs.map(stopsOn)).toEqual([['stop'], ['stop']]);
    expect(told.mock.calls).toEqual(runs.map((id) => [id, 'stopped']));
  });

  it('says it was a pause when it was one', async () => {
    const run = runOf(1_000);
    recordStopRequest(CHAT, { via: 'pause' });
    await flushed();
    expect(told.mock.calls).toEqual([[run, 'paused']]);
  });

  it('leaves alone a run with no background work, one past its deadline, and one that ran here', async () => {
    const runs = [
      runOf(1_000, { work: false }),
      runOf(5 * HOUR),
      runOf(1_000, { owner: 'home-boot' }),
    ];
    recordStopRequest(CHAT, { via: 'stop' });
    await flushed();
    expect(runs.map(stopsOn)).toEqual([undefined, undefined, undefined]);
    expect(told).not.toHaveBeenCalled();
  });

  it('goes to the turn running now when there is one', async () => {
    const ended = runOf(1_000);
    const live = runOf(null);
    expect(recordStopRequest(CHAT, { via: 'stop' })?.runId).toBe(live);
    await flushed();
    expect(stopsOn(ended)).toBeUndefined();
    expect(told).not.toHaveBeenCalled();
  });
});
