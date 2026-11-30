/** Readable durable-write failures prevent cutover admission, not merely failed queries. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retirementFixture, type RetirementFixture } from './fixture.js';
import { retireRenamedApprovalsBeforeAdmission } from '../../retirement/upgrade.js';
import { retireRenamedActionApprovals } from '../../retirement/renamed-actions.js';
let f: RetirementFixture;
beforeEach(async () => {
  f = await retirementFixture();
});
afterEach(async () => {
  await f.close();
});

describe('obsolete approval boot admission ordering', () => {
  it('refuses admission after a real SQLite retirement-write failure while the old grant remains readable', () => {
    const ticket = f.ask('fixture.old.delete', 'owned');
    f.service.grant(ticket.approvalId, 'owned-person');
    const before = f.row(ticket.approvalId);
    f.db.$client
      .exec(`CREATE TRIGGER owned_retirement_refusal BEFORE UPDATE OF consumed_at ON approvals
      WHEN OLD.capability_id = 'fixture.old.delete' BEGIN SELECT RAISE(ABORT, 'owned retirement write refused'); END;`);
    let admissions = 0;
    expect(() =>
      retireRenamedApprovalsBeforeAdmission(f.service, ['fixture.old.delete'], () => {
        admissions += 1;
      })
    ).toThrow('owned retirement write refused');
    expect(admissions).toBe(0);
    expect(f.row(ticket.approvalId)).toEqual(before);
    expect(f.expired).toHaveLength(0);
    expect(f.db.$client.prepare('SELECT 1 AS readable').get()).toEqual({ readable: 1 });
    f.db.$client.exec('DROP TRIGGER owned_retirement_refusal');
    expect(
      retireRenamedApprovalsBeforeAdmission(f.service, ['fixture.old.delete'], () => {
        admissions += 1;
        return 'admitted';
      })
    ).toBe('admitted');
    expect(admissions).toBe(1);
    expect(f.row(ticket.approvalId).consumedAt).not.toBeNull();
    expect(f.expired).toEqual([ticket.approvalId]);
  });

  it('keeps the empty configuration inert and admits only after a completed idempotent retirement', () => {
    const ticket = f.ask('fixture.old.delete', 'owned');
    const before = f.row(ticket.approvalId);
    expect(
      retireRenamedApprovalsBeforeAdmission(f.service, [], () => f.row(ticket.approvalId))
    ).toEqual(before);
    expect(
      retireRenamedApprovalsBeforeAdmission(
        f.service,
        ['fixture.old.delete'],
        () => f.row(ticket.approvalId).consumedAt
      )
    ).not.toBeNull();
    expect(
      retireRenamedApprovalsBeforeAdmission(
        f.service,
        ['fixture.old.delete'],
        () => f.row(ticket.approvalId).consumedAt
      )
    ).toBe(f.row(ticket.approvalId).consumedAt);
    expect(f.expired).toEqual([ticket.approvalId]);
  });

  it('uses the owned retirement clock to close the strict expiry boundary in the same millisecond', async () => {
    const ticket = f.ask('fixture.old.delete', 'owned');
    const now = Date.now();
    const settled: string[] = [];
    // Direct SQL-helper clock test; real service/card/record settlement is covered separately.
    expect(
      retireRenamedActionApprovals(
        f.db,
        ['fixture.old.delete'],
        (id) => settled.push(id),
        () => now
      )
    ).toBe(1);
    expect(settled).toEqual([ticket.approvalId]);
    expect(f.row(ticket.approvalId)).toMatchObject({
      consumedAt: new Date(now).toISOString(),
      expiresAt: new Date(now - 1).toISOString(),
    });
    expect(new Date(f.row(ticket.approvalId).expiresAt).getTime()).toBeLessThan(now);
    expect(await f.service.awaitDecision(ticket.approvalId, { timeoutMs: 1000 })).toBe('expired');
  });

  it('does not publish an ending from a caller-owned transaction that could still roll back', () => {
    const ticket = f.ask('fixture.old.delete', 'owned'),
      before = f.row(ticket.approvalId);
    expect(() =>
      f.db.transaction(() => f.service.retireRenamedActions(['fixture.old.delete']))
    ).toThrow('committed SQLite connection');
    expect(f.row(ticket.approvalId)).toEqual(before);
    expect(f.expired).toHaveLength(0);
  });
});
