/**
 * The turn usage ledger's retention (DOR-5017): rows older than the setting
 * go, newer ones stay, and no setting can ever reach under a month.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { auditEvents, eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnUsageStore } from '@dorkos/shared/turn-port';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import { AccountIds } from '../../record/audit/account-ids.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../index.js';
import { clearTurnUsage } from '../run-capabilities.js';
import { pruneTurnUsage, turnUsageCutoff } from '../turn-usage/turn-usage-retention.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');

describe('the cutoff', () => {
  it('is 13 months back by default', () => {
    const months = UserConfigSchema.parse({ version: 1 }).turnUsage.retentionMonths;
    expect(months).toBe(13);
    expect(turnUsageCutoff(NOW, months)).toBe('2025-11-10T12:00:00.000Z');
  });

  it('never reaches under a month, whatever is stored', () => {
    expect(turnUsageCutoff(NOW, 0)).toBe('2026-11-10T12:00:00.000Z');
    expect(turnUsageCutoff(NOW, -5)).toBe('2026-11-10T12:00:00.000Z');
  });

  it('is refused under a month by the setting itself', () => {
    expect(() =>
      UserConfigSchema.parse({ version: 1, turnUsage: { retentionMonths: 0 } })
    ).toThrow();
  });
});

describe('clearing the usage history', () => {
  afterEach(() => {
    uninstallRunRecord();
    resetAuditTrail();
  });

  it('deletes every row and writes who cleared it and how many went to the audit log', () => {
    const db = createTestDb();
    const EPOCH = '01BOOTEPOCH000000000000000';
    const runs = installRunRecord(db, { epoch: EPOCH });
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    for (const chat of ['chat-demo-1', 'chat-demo-2']) {
      const run = runs.create({
        chatKey: chat,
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
          runtime: 'doe',
          durationMs: 5,
          toolCalls: 0,
          toolCallsByKind: {},
        },
        EPOCH
      );
    }

    expect(clearTurnUsage()).toEqual({ removed: 2 });
    const audit = db.select().from(auditEvents).all();
    expect(audit.map((row) => row.action)).toEqual(['turn_usage.cleared']);
    expect(audit[0]?.summary).toContain('2 turns');
    expect(clearTurnUsage()).toEqual({ removed: 0 });
  });
});

describe('a prune', () => {
  it('asks the ledger for rows before the cutoff, and never throws', () => {
    const asked: string[] = [];
    const ledger = { prune: (before: string) => (asked.push(before), 4) } as TurnUsageStore;
    expect(pruneTurnUsage({ ledger: () => ledger, retentionMonths: () => 2, now: () => NOW })).toBe(
      4
    );
    expect(asked).toEqual(['2026-10-10T12:00:00.000Z']);

    const broken = {
      prune: () => {
        throw new Error('disk full');
      },
    } as unknown as TurnUsageStore;
    expect(pruneTurnUsage({ ledger: () => broken, retentionMonths: () => 13 })).toBe(0);
    expect(pruneTurnUsage({ ledger: () => undefined, retentionMonths: () => 13 })).toBe(0);
  });
});
