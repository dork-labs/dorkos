/**
 * Background work another computer registers for a run it holds (spec
 * `space-computer-contract` §5.2 and §5.6; step W17, G13), through the real
 * receiver and run record: kept only for a live run of that very computer and
 * boot, from the run's own actor, once per item, and at most as many items as
 * a background copy can name.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { RULES_COPY_MAX_BACKGROUND_WORK } from '@dorkos/shared/wire/rules';
import { createTestDb } from '@dorkos/test-utils/db';
import { remoteFactsOver } from '../../remote-runs/__tests__/remote-fact-fakes.js';
import { createRunBackgroundWork, type RunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { createWireReceiver } from '../../wire-receipts/wire-receiver.js';
import { createRecordWriters } from '../index.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EARLIER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

let db: Db;
let store: RunStore;
let work: RunBackgroundWork;

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
  work = createRunBackgroundWork(db, store);
});

/** A run of HOST's in `status`, held by `bootId`. */
function runOf(status: RunStatus = 'running', bootId = BOOT): string {
  const run = store.create({
    chatKey: 'chat-1',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime: 'codex', ownerEpoch: remoteRunOwner(HOST, bootId) })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** HOST's boot reports one item of a run's; the outcome its receipt kept. */
function register(
  runId: string,
  over: Record<string, unknown> = {},
  hostId = HOST
): string | null | undefined {
  const id = ulid(NOW);
  createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work, store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
    now: () => NOW,
  }).receive(
    {
      op: 'records.put',
      id,
      bootId: BOOT,
      record: {
        kind: 'background_work_registered',
        actor: { kind: 'agent', agentId: AGENT },
        at: NOW,
        runId,
        backgroundWorkId: 'bash-1',
        workKind: 'bash',
        label: 'Build',
        startedAt: NOW,
        ...over,
      },
    } as never,
    { hostId }
  );
  return db.select().from(wireReceipts).where(eq(wireReceipts.callId, id)).get()?.outcome;
}

describe('background work another computer registers', () => {
  it('is kept for a live run it holds', () => {
    const runId = runOf();
    expect(register(runId)).toBe('applied');
    expect(work.itemsOf(runId)).toEqual(['bash-1']);
  });

  it.each<[string, () => string, Record<string, unknown>, string]>([
    ['from another computer', () => runOf(), {}, OTHER_HOST],
    ['for an earlier boot’s run', () => runOf('running', EARLIER_BOOT), {}, HOST],
    ['for a run that ended', () => runOf('ended'), {}, HOST],
    ['for a run still starting', () => runOf('starting'), {}, HOST],
    ['from another agent', () => runOf(), { actor: { kind: 'agent', agentId: OTHER_AGENT } }, HOST],
    [
      'from the runtime of a run that names its agent',
      () => runOf(),
      { actor: { kind: 'runtime', runtime: 'codex' } },
      HOST,
    ],
  ])('is refused %s', (_case, make, over, hostId) => {
    const runId = make();
    expect(register(runId, over, hostId)).toBe('dropped');
    expect(work.itemsOf(runId)).toEqual([]);
  });

  it('is kept once, as it first came', () => {
    const runId = runOf();
    register(runId);
    expect(register(runId, { label: 'Something else' })).toBe('dropped');
    expect(work.itemsOf(runId)).toEqual(['bash-1']);
    expect(work.registered(runId, 'bash-1')?.label).toBe('Build');
  });

  it('is left out of what the turn’s end names once stopped, for a home that restarted too', () => {
    const other = runOf();
    register(other);
    db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, other)).run();
    const runId = runOf();
    register(runId);
    register(runId, { backgroundWorkId: 'bash-2' });
    work.stopped(runId, 'bash-1');
    work.stopped(runId, 'never-registered');
    const restarted = createRunBackgroundWork(
      db,
      new RunStore(db, { epoch: '01BOOTEPOCH000000000000001', now: () => NOW })
    );
    expect(restarted.unstoppedOf(runId)).toEqual(['bash-2']);
    expect(restarted.unstoppedOf(other)).toEqual(['bash-1']);
    // Still counted for the cap and for what the chat's past work read.
    expect(restarted.itemsOf(runId)).toEqual(['bash-1', 'bash-2']);
  });

  it('is kept up to as many items as a background copy names, and no further', () => {
    const runId = runOf();
    for (let n = 1; n <= RULES_COPY_MAX_BACKGROUND_WORK; n += 1) {
      expect(register(runId, { backgroundWorkId: `bash-${n}` })).toBe('applied');
    }
    expect(register(runId, { backgroundWorkId: 'bash-one-more' })).toBe('dropped');
    expect(work.itemsOf(runId)).toHaveLength(RULES_COPY_MAX_BACKGROUND_WORK);
    expect(work.registered(runId, 'bash-one-more')).toBeUndefined();
  });
});
