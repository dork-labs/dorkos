/**
 * Clearing the usage history names who cleared it (DOR-5017, DOR-5696): the
 * audit row a clear writes carries the caller its request scope names: a
 * person, or a program (one of a person's API keys), never the key's owner in
 * its place. The scope is built the way the API chain builds it. Real SQLite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apikey, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { auditActorForRequest } from '../../../middleware/audit-actor.js';
import { runWithAuditActor } from '../../record/audit/audit-context.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../index.js';
import { clearTurnUsage } from '../run-capabilities.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const OWNER = { id: 'user-demo-owner', name: 'Demo Owner' };

let db: Db;
let recorded: AuditEvent[];

beforeEach(() => {
  db = createTestDb();
  const now = new Date('2026-12-01T00:00:00.000Z');
  db.insert(apikey)
    .values({
      id: 'key-demo-nightly',
      referenceId: OWNER.id,
      name: 'Nightly report',
      key: 'h1',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const log = new AuditLog(db);
  recorded = [];
  log.observe((event) => void recorded.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-demo', readOwnerAccount: () => OWNER }),
  });
  const runs = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  const run = runs.create({
    chatKey: 'chat-demo',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status: 'ended', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  getRunRecord()!.usage.record(
    {
      kind: 'usage',
      runId: run.id,
      runtime: 'codex',
      durationMs: 10,
      toolCalls: 0,
      toolCallsByKind: {},
    },
    EPOCH
  );
});

afterEach(() => {
  uninstallRunRecord();
  resetAuditTrail();
});

/** Clear the ledger inside the audit scope a request with `user` gets. */
function clearAs(user: { userId: string; credential: string; credentialId?: string }): number {
  const scope = auditActorForRequest({ path: '/api/runs/turn-usage', headers: {}, user } as never);
  return runWithAuditActor(scope!, () => clearTurnUsage()).removed;
}

const cleared = () => recorded.filter((event) => event.action === 'turn_usage.cleared');

describe('the audit row of a clear', () => {
  it('names the program when one of a person’s API keys cleared it, never its owner', () => {
    expect(
      clearAs({ userId: OWNER.id, credential: 'api-key', credentialId: 'key-demo-nightly' })
    ).toBe(1);
    expect(cleared()).toEqual([
      expect.objectContaining({
        actor: expect.objectContaining({
          kind: 'program',
          programId: 'key-demo-nightly',
          name: 'Nightly report',
        }),
        change: [{ field: 'rows', before: 1, after: 0 }],
        outcome: 'ok',
      }),
    ]);
    expect(cleared()[0]!.actor.kind).not.toBe('person');
  });

  it('names the person when they cleared it signed in', () => {
    clearAs({ userId: OWNER.id, credential: 'cookie' });
    expect(cleared()).toEqual([
      expect.objectContaining({ actor: expect.objectContaining({ accountId: OWNER.id }) }),
    ]);
    expect(cleared()[0]!.actor.kind).not.toBe('program');
  });
});
