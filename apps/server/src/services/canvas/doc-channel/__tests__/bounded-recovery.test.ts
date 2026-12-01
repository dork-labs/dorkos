/** Real migrated file SQLite integrity pages: a page's run starts through the turn port, so nothing here wakes it. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  canvasDocChannels,
  canvasDocBatches,
  sessionMessageAcceptanceReceipts,
  eq,
  type Db,
} from '@dorkos/db';
import { batchFixture, NOW, FROM, type BatchFixture } from './batch-fixtures.js';
import { DocChannelIngest } from '../ingest.js';
import { inspectAcceptedDocIntegrity } from '../delivery/resume.js';
const dbs: Db[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of dbs.splice(0)) if (db.$client.open) db.$client.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'doc-recovery-page-'));
  dirs.push(dir);
  const file = join(dir, 'state.db');
  const f = batchFixture(file);
  dbs.push(f.db);
  return {
    f,
    options: { db: f.db, admission: f.admission, now: () => new Date(NOW) },
  };
}
function add(f: BatchFixture, index: number, acceptedAt = NOW) {
  const doc = f.canvas.open(FROM, 'agent-1', {
    type: 'markdown',
    title: `Tasks ${index}`,
    content: `Body ${index}`,
  });
  f.canvas.pin(FROM, doc.id, true);
  f.db
    .update(canvasDocChannels)
    .set({ openerAgentId: 'agent-1' })
    .where(eq(canvasDocChannels.documentId, doc.id))
    .run();
  f.grants.configure(
    doc.id,
    {
      routes: [
        {
          id: 'route',
          on: 'task.*',
          to: 'agent:owner',
          turn: { mode: 'immediate', maxBatch: 100 },
        },
      ],
    },
    f.actor
  );
  f.grants.grant(
    { documentId: doc.id, routeId: 'route', expiresAt: '2026-10-02T00:00:00.000Z' },
    f.actor
  );
  const input = new DocChannelIngest(f.store, () => new Date(NOW)).accept(
    { v: 1, id: randomUUID(), type: 'task.changed', payload: { index } },
    (tx) => ({
      documentId: doc.id,
      scope: FROM,
      documentLabel: doc.title,
      provenance: {},
      routes: f.grants.getCurrentRoutes(doc.id, 'task.changed', f.actor, tx),
    })
  );
  const batchId = input.deliveries[0]!.batchId!;
  const receipt = f.admission.admit(batchId).receipt;
  f.db
    .update(sessionMessageAcceptanceReceipts)
    .set({ acceptedAt })
    .where(eq(sessionMessageAcceptanceReceipts.id, receipt.id))
    .run();
  return { ...receipt, acceptedAt };
}
it('bounds integrity work separately and preserves damage when actual coordinator cancellation refuses', async () => {
  const { f, options } = fixture();
  const first = add(f, 1);
  const second = add(f, 2);
  f.db.update(canvasDocBatches).set({ admissionReceiptId: null }).run();
  const original = f.admission.acceptance.prepare.bind(f.admission.acceptance);
  vi.spyOn(f.admission.acceptance, 'prepare').mockImplementation(async (id) => {
    if (id === first.id) throw new Error('unavailable integrity recovery');
    return original(id);
  });
  const page = await inspectAcceptedDocIntegrity(options, undefined, 1);
  expect(page.hasIntegrityMore).toBe(true);
  const next = await inspectAcceptedDocIntegrity(options, page.integrityCursor, 1);
  expect(next.hasIntegrityMore).toBe(false);
  expect(
    f.db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, first.id))
      .get()!.state
  ).toBe('accepted');
  expect(
    f.db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, second.id))
      .get()!.state
  ).toBe('accepted');
  expect(next.retryableFailures).toBe(1);
  expect(next.nextEligibleAt).toBe(new Date(Date.parse(NOW) + 60000).toISOString());
});
it('rejects invalid bounds and cursors without preparing work', async () => {
  const { f, options } = fixture();
  const prepare = vi.spyOn(f.admission.acceptance, 'prepare');
  for (const limit of [0, 101, 1.5])
    await expect(inspectAcceptedDocIntegrity(options, undefined, limit)).rejects.toThrow(
      RangeError
    );
  await expect(
    inspectAcceptedDocIntegrity(options, { acceptedAt: 'bad', id: 'id' })
  ).rejects.toThrow(RangeError);
  expect(prepare).not.toHaveBeenCalled();
});
