/**
 * An agent computer's tool call is taken once (spec `space-computer-contract`
 * §5.3, D2 and N3; step W12), on the real store: a repeat after its answer gets
 * that answer, and one after a home restart mid-call runs nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createToolCallReceipts, type ToolCallReceipts } from '../tool-call-receipts.js';
import {
  WIRE_OUTCOME_MAX_BYTES,
  WIRE_RECEIPT_KEEP_MS,
  WIRE_REPORT_SKEW_MS,
} from '../wire-receiver.js';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const KEY = {
  hostId: 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH',
  bootId: '01HZY8X3K7Q4M2N6P9R5T1V0WK',
  callId: ulid(NOW),
};
const RUN = 'run-1';

let db: Db;
let receipts: ToolCallReceipts;

beforeEach(() => {
  db = createTestDb();
  receipts = createToolCallReceipts(db, () => NOW);
});

describe('tool call receipts', () => {
  it('runs a new call once, and answers a repeat with what the first got', () => {
    expect(receipts.begin(KEY, RUN)).toEqual({ kind: 'run' });
    const answer = { ok: true, output: { done: 1 } };
    receipts.finish(KEY, answer);
    expect(receipts.begin(KEY, RUN)).toEqual({ kind: 'answered', answer });
    expect(db.select().from(wireReceipts).all()).toEqual([
      expect.objectContaining({ op: 'tools.call', runId: RUN, state: 'done', outcome: 'answered' }),
    ]);
  });

  it('keeps no answer past the size limit, and a repeat hears it is not known', () => {
    receipts.begin(KEY, RUN);
    receipts.finish(KEY, { ok: true, output: 'x'.repeat(WIRE_OUTCOME_MAX_BYTES) });
    expect(db.select().from(wireReceipts).get()).toEqual(
      expect.objectContaining({ state: 'done', outcomeJson: null })
    );
    expect(receipts.begin(KEY, RUN)).toEqual({
      kind: 'answered',
      answer: expect.objectContaining({ code: 'call_answer_not_kept' }),
    });
  });

  it('runs nothing for a call the home was running when it restarted', () => {
    receipts.begin(KEY, RUN);
    // A new process: nothing in memory, the row still `running`.
    const after = createToolCallReceipts(db, () => NOW);
    const interrupted = {
      kind: 'answered',
      answer: expect.objectContaining({ code: 'call_interrupted' }),
    };
    expect(after.begin(KEY, RUN)).toEqual(interrupted);
    // Closed, so the sweep can take it once its run settles, and the next repeat hears the same.
    expect(db.select().from(wireReceipts).get()?.state).toBe('done');
    expect(after.begin(KEY, RUN)).toEqual(interrupted);
  });

  it('answers call_abandoned, and keeps the real answer, for a call still settling here', () => {
    receipts.begin(KEY, RUN);
    // Ended by an unlink while its tool still runs: a repeat after a redial runs nothing.
    expect(receipts.begin(KEY, RUN)).toEqual({
      kind: 'answered',
      answer: expect.objectContaining({ code: 'call_abandoned' }),
    });
    const answer = { ok: true, output: 'ran' };
    receipts.finish(KEY, answer);
    expect(receipts.begin(KEY, RUN)).toEqual({ kind: 'answered', answer });
  });

  it('takes a call only inside the window its receipt is kept, dated no earlier than its id', () => {
    const outside = {
      kind: 'answered',
      answer: expect.objectContaining({ code: 'call_out_of_window' }),
    };
    // Older than a receipt is kept, ahead of the home's clock, or not a ULID: nothing runs or is written.
    expect(receipts.begin({ ...KEY, callId: ulid(NOW - WIRE_RECEIPT_KEEP_MS - 1) }, RUN)).toEqual(
      outside
    );
    expect(receipts.begin({ ...KEY, callId: ulid(NOW + WIRE_REPORT_SKEW_MS + 1) }, RUN)).toEqual(
      outside
    );
    expect(receipts.begin({ ...KEY, callId: 'not-a-ulid' }, RUN)).toEqual(outside);
    expect(db.select().from(wireReceipts).all()).toEqual([]);
    // A little ahead is taken, and dated by its id so the sweep never takes it early.
    const ahead = NOW + WIRE_REPORT_SKEW_MS;
    expect(receipts.begin({ ...KEY, callId: ulid(ahead) }, RUN)).toEqual({ kind: 'run' });
    expect(db.select().from(wireReceipts).get()?.createdAt).toBe(ahead);
  });

  it('keeps another boot’s call with the same id apart', () => {
    receipts.begin(KEY, RUN);
    expect(receipts.begin({ ...KEY, bootId: '01HZY8X3K7Q4M2N6P9R5T1V0WM' }, RUN)).toEqual({
      kind: 'run',
    });
  });
});
