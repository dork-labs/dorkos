/**
 * The audit row's approver (DOR-5626): who said yes to a card, in a field of its own rather than
 * words inside the summary.
 *
 * 1. It is inside the hashed bytes: changing it behind the log's back breaks the chain.
 * 2. Absent is byte-identical to before: no key, never null, so every older row verifies.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, eq, type Db } from '@dorkos/db';
import { hashInput } from '../audit-append.js';
import { AuditLog, computeAuditHash, type AuditInput } from '../audit-log.js';

/** A signed-in person: only a signed-in approver names an account of their own. */
const PERSON = { accountId: 'user-7', name: 'Person' } as const;
const line = (over: Partial<AuditInput> = {}): AuditInput => ({
  actor: { accountId: '01AGENT', kind: 'agent', name: 'Atlas' },
  source: { surface: 'mcp' },
  action: 'agent.account_changed',
  operation: 'modify',
  outcome: 'ok',
  summary: 'Scribe now runs on Spare. Approved by Person, signed in.',
  ...over,
});

describe('the approver in the chain', () => {
  let db: Db;
  let log: AuditLog;
  beforeEach(() => {
    db = createTestDb();
    log = new AuditLog(db);
  });

  it('1: is carried to readers and is inside the hashed bytes', () => {
    // Purpose: fails if the approver is dropped on read, or an edit to it could go unseen.
    const approver = { ...PERSON, signedIn: true };
    const written = log.record(line({ approver }))!;
    expect(written.approver).toEqual(approver);
    expect(log.query({ limit: 1 }, { kind: 'owner' }).events[0]!.approver).toEqual(approver);
    expect(log.verify().ok).toBe(true);

    db.$client.exec(`
      DROP TRIGGER audit_events_append_only_update;
      DROP TRIGGER audit_events_append_only_delete;
      DROP TRIGGER audit_events_chain_link;
    `);
    db.$client.exec(
      `UPDATE audit_events SET approver = '{"accountId":"someone-else","name":"X","signedIn":true}' WHERE seq = ${written.seq}`
    );
    expect(log.verify()).toMatchObject({
      ok: false,
      firstBreak: { seq: written.seq, reason: 'its contents do not match its hash' },
    });
  });

  it('2: absent emits no key, so a row without it hashes as rows did before', () => {
    // Purpose: fails if a row with no approver (every older row) gained a key, even a null one.
    const plain = log.record(line())!;
    expect('approver' in plain).toBe(false);
    const row = db.select().from(auditEvents).where(eq(auditEvents.seq, plain.seq)).get()!;
    expect(row.approver).toBeNull();
    const { hash, ...unhashed } = row;
    expect(Object.keys(hashInput(unhashed))).not.toContain('approver');
    expect(computeAuditHash(unhashed)).toBe(hash);
  });
});
