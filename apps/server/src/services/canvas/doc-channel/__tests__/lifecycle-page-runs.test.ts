/**
 * A page closed while its run waits, launches or runs (spec `turns-survive-restarts`
 * §4.7, T11b step 2, DOR-5500): the receipt's run ends with its receipt short of the
 * line, and a turn past it is left to the page's own rule.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { canvasDocBatches, eq, sessionMessageAcceptanceReceipts, type Db } from '@dorkos/db';
import { FROM, accept, harness, pending } from './lifecycle-fixtures.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { wireProtectedStarts } from '../../../../startup/protected-starts.js';
import { turnFacts } from '../../../session/turn-port/facts.js';
import { forgetLine, protectedLine } from '../../../session/turn-port/protected-line.js';

const connections: Db[] = [];
/** A lifecycle harness whose protected receipts start through the turn port, as startup wires them. */
function setup() {
  const h = harness();
  connections.push(h.db);
  installRunRecord(h.db, { epoch: '01DOCBOOT00000000000000000', ownerHolds: () => true });
  wireProtectedStarts({
    db: h.db,
    acceptance: h.receipts,
    port: getRunRecord()!.port,
    queue: h.queue,
  });
  return h;
}
afterEach(() => {
  uninstallRunRecord();
  for (const db of connections.splice(0)) db.$client.close();
});
const file = { type: 'file', sourcePath: '/src/tasks.md' } as const;

describe('a page closed with its run (F73)', () => {
  it('a protected message gets its run at acceptance, and removal cancels it document_closed (F73)', () => {
    // Purpose: fails if a page closed with its run waiting leaves the run to start, or its
    // receipt outlives it.
    const h = setup();
    const doc = h.canvas.open(FROM, 'agent', file);
    const accepted = accept(h);
    pending(h, doc.id, accepted.receipt.id);
    // Saved with its receipt, which names it, with no queue row.
    const runs = getRunRecord()!.store;
    const run = runs.get(accepted.receipt.queueMessageId)!;
    expect(run).toMatchObject({ status: 'queued', origin: { kind: 'resume' } });
    expect(h.queue.get(accepted.receipt.queueMessageId)).toBeUndefined();

    h.canvas.close(FROM, doc.id);

    expect(runs.get(run.id)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'document_closed' },
    });
    expect(
      h.db
        .select()
        .from(sessionMessageAcceptanceReceipts)
        .where(eq(sessionMessageAcceptanceReceipts.id, accepted.receipt.id))
        .get()
    ).toMatchObject({ state: 'cancelled', cancellationCode: 'document_closed' });
    expect(h.store.getBatch(`batch-${doc.id}`)?.status).toBe('cancelled');
  });
  it.each(['short of the line', 'past the line'] as const)(
    'a claimed run whose launch began, %s: taken back with its receipt, or left to its own rule (F73)',
    async (where) => {
      // Purpose: fails if a page closed mid-launch still gives the runtime its words, or a
      // turn that already has them is cancelled under it.
      const h = setup();
      const doc = h.canvas.open(FROM, 'agent', file);
      const accepted = accept(h);
      pending(h, doc.id, accepted.receipt.id);
      const runId = accepted.receipt.queueMessageId;
      h.receipts.claim(accepted.receipt.id, await h.receipts.prepare(accepted.receipt.id));
      h.db
        .update(canvasDocBatches)
        .set({ status: 'dispatching' })
        .where(eq(canvasDocBatches.batchId, `batch-${doc.id}`))
        .run();
      expect(turnFacts()!.dispatcher.launchBegins(runId)).toEqual({ kind: 'starting' });
      const line = protectedLine(runId);
      if (where === 'past the line') line.crossed();
      h.canvas.close(FROM, doc.id);
      const receipt = h.db
        .select()
        .from(sessionMessageAcceptanceReceipts)
        .where(eq(sessionMessageAcceptanceReceipts.id, accepted.receipt.id))
        .get();
      if (where === 'short of the line') {
        expect(getRunRecord()!.store.get(runId)).toMatchObject({
          status: 'cancelled',
          endingDetail: { cancelledBecause: 'document_closed' },
        });
        expect(receipt).toMatchObject({ state: 'cancelled', cancellationCode: 'document_closed' });
        // The launch is dropped at the line: the runtime is given nothing.
        expect(line.lineHolds()).toBe(false);
      } else {
        expect(getRunRecord()!.store.get(runId)?.status).toBe('starting');
        expect(receipt?.state).toBe('dispatching');
        expect(h.store.getBatch(`batch-${doc.id}`)?.status).toBe('dispatching');
      }
      forgetLine(runId);
    }
  );
});
