/** Restart and scheduling through the actual document source and coordinator. */
import { sql, eq, canvasDocChannels, sessionMessageAcceptanceReceipts, type Db } from '@dorkos/db';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { CanvasChannelDeclaration } from '@dorkos/shared/canvas-channel-schemas';
import { batchFixture, NOW, FROM, type BatchFixture } from './batch-fixtures.js';
import { DocBatchDeliveryPump, type DocBatchPumpOptions } from '../delivery/pump.js';
import { DocChannelIngest } from '../ingest.js';
const databases: Db[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.$client.close();
});
function options(f: BatchFixture, now: () => Date): DocBatchPumpOptions {
  f.db.$client.exec(
    'CREATE TABLE IF NOT EXISTS fixture_doc_warning (batch_id TEXT, generation TEXT, warned_at TEXT, PRIMARY KEY(batch_id,generation))'
  );
  return {
    db: f.db,
    store: f.store,
    grants: f.grants,
    admission: f.admission,
    now,
    capacity: () => ({ available: true }),
    budget: () => ({ available: true }),
    markWaitingWarning: (id, generation, at, tx) =>
      tx.run(sql`INSERT OR IGNORE INTO fixture_doc_warning VALUES (${id},${generation},${at})`)
        .changes === 1,
  };
}
describe('document pump restart and scheduling', () => {
  it.each(['claimed', 'started'] as const)(
    'quarantines a previous-boot %s receipt instead of resuming uncertain effects',
    async (state) => {
      const f = batchFixture();
      databases.push(f.db);
      f.input();
      const accepted = f.admission.admit(f.batchId());
      const prepared = await f.admission.acceptance.prepare(accepted.receipt.id);
      f.admission.acceptance.claim(accepted.receipt.id, prepared);
      if (state === 'started') f.admission.acceptance.markTurnStarted(accepted.receipt.id, 5);
      const reboot = batchFixture(
        ':memory:',
        null,
        { db: f.db, documentId: f.documentId, grantId: f.grantId },
        'boot-2'
      );
      const pump = new DocBatchDeliveryPump(options(reboot, () => new Date(NOW)));
      await pump.inspectAcceptedPage();
      expect(pump.run().admitted).toBe(0);
      expect(reboot.store.getBatch(accepted.receipt.sourceId)?.status).toBe('in_doubt');
      expect(f.db.select().from(sessionMessageAcceptanceReceipts).all()[0]).toMatchObject({
        id: accepted.receipt.id,
        state: 'outcome_unknown',
      });
    }
  );
  it('continues oldest-due scheduling across documents when one target budget waits', () => {
    let time = Date.parse(NOW);
    const now = () => new Date(time);
    const f = batchFixture(':memory:', null, undefined, 'boot-1', 'claude-code', now);
    databases.push(f.db);
    f.input();
    time += 1001;
    const second = f.canvas.open(FROM, 'agent-1', {
      type: 'markdown',
      title: 'Second',
      content: 'Other private body',
    }).id;
    f.db
      .update(canvasDocChannels)
      .set({ openerAgentId: 'agent-1' })
      .where(eq(canvasDocChannels.documentId, second))
      .run();
    f.grants.configure(
      second,
      f.store.getChannel(f.documentId)!.declaration as CanvasChannelDeclaration,
      f.actor
    );
    const granted = f.grants.grant(
      { documentId: second, routeId: 'route', expiresAt: '2026-10-02T00:00:00.000Z' },
      f.actor
    );
    expect(granted.kind).toBe('granted');
    const ingest = new DocChannelIngest(f.store, now);
    ingest.accept(
      { v: 1, id: randomUUID(), type: 'task.toggle', payload: { checked: true } },
      (tx) => ({
        documentId: second,
        scope: FROM,
        documentLabel: 'Second',
        provenance: { trust: 'app_untrusted' },
        routes: f.grants.getCurrentRoutes(second, 'task.toggle', f.actor, tx),
      })
    );
    time += 1001;
    const order: string[] = [];
    const configuration = options(f, now);
    configuration.budget = (batch) => {
      order.push(batch.documentId);
      return batch.documentId === f.documentId
        ? {
            available: false,
            reason: 'platform_budget',
            nextEligibleAt: new Date(time + 60000).toISOString(),
          }
        : { available: true };
    };
    expect(new DocBatchDeliveryPump(configuration).run()).toMatchObject({
      waiting: 1,
      admitted: 1,
    });
    expect(order).toEqual([f.documentId, second]);
  });
});
