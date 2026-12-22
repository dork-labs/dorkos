/**
 * How a run's stops are counted for its turn (DOR-5696): a stop left on the
 * run from an earlier try, which a pause cut and put back in line, never counts
 * for the turn that runs it again; a stop asked during that turn does. Real
 * SQLite.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunFactsSink } from '../run-facts-sink.js';
import { RunStore, type TurnRun } from '../run-store.js';

const CHAT = 'chat-demo-stop-mark';
const BOOT = '01BOOTAAAAAAAAAAAAAAAAAAAA';

let db: Db;

beforeEach(() => {
  db = createTestDb();
});

/** A run of the chat, `running`, by legal moves only. */
function runningRun(store: RunStore, from?: TurnRun): TurnRun {
  let run =
    from ?? store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = store.move(run, 'starting', store.lease());
  run = store.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  return store.move(run, 'running');
}

/** Add one stop request to the run, as the Stop door writes it. */
function askStop(store: RunStore, runId: string, outcome?: 'unconfirmed' | 'failed'): void {
  const run = store.get(runId)!;
  store.annotate(runId, {
    endingDetail: {
      ...run.endingDetail,
      stopRequests: [
        ...(run.endingDetail.stopRequests ?? []),
        { at: store.stamp(), via: 'stop', ...(outcome ? { outcome } : {}) },
      ],
    },
  });
}

describe('a run’s stops, counted for one turn', () => {
  it('a stop the pause cut kept does not count for the rerun; a new one does', () => {
    const store = new RunStore(db, { epoch: BOOT });
    const sink = createRunFactsSink(store);
    const run = runningRun(store);
    askStop(store, run.id, 'unconfirmed');
    sink.dispatcher.pauseCut(run.id);
    // The cut keeps the person's Stop on the run.
    expect(store.get(run.id)?.endingDetail.stopRequests).toHaveLength(1);

    runningRun(store, store.get(run.id)!);
    const mark = sink.dispatcher.stopMark(run.id);
    expect(mark).toBe(1);
    expect(sink.dispatcher.anyStopAsked(run.id)).toBe(true);
    expect(sink.dispatcher.anyStopAsked(run.id, mark)).toBe(false);

    askStop(store, run.id);
    expect(sink.dispatcher.anyStopAsked(run.id, mark)).toBe(true);
  });

  it('a stop the runtime answered failed counts for nothing, after the mark or before it', () => {
    const store = new RunStore(db, { epoch: BOOT });
    const sink = createRunFactsSink(store);
    const run = runningRun(store);
    expect(sink.dispatcher.stopMark(run.id)).toBe(0);
    askStop(store, run.id, 'failed');
    expect(sink.dispatcher.anyStopAsked(run.id, 0)).toBe(false);
    expect(sink.dispatcher.stopMark('no-such-run')).toBe(0);
  });
});
