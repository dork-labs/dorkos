/** Obsolete approvals end without rewriting the person's decision or rebinding a token. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retirementFixture, type RetirementFixture } from './fixture.js';
let f: RetirementFixture;
beforeEach(async () => {
  f = await retirementFixture();
});
afterEach(async () => {
  await f.close();
});
const row = (id: string) => f.row(id);
const ask = (id: string, hash: string) => f.ask(id, hash);
const retire = (ids: readonly string[]) => f.service.retireRenamedActions(ids);

describe('exact obsolete-action approval retirement', () => {
  it('retires pending and unspent granted rows once while preserving decisions and reopened history', () => {
    const pending = ask('fixture.old.delete', 'pending');
    const granted = ask('fixture.old.move', 'granted');
    expect(f.service.grant(granted.approvalId, 'owned-person')).toBeUndefined();
    const denied = ask('fixture.old.delete', 'denied');
    expect(f.service.deny(denied.approvalId, 'Keep this history')).toBeUndefined();
    const consumed = ask('fixture.old.move', 'consumed');
    expect(f.service.grant(consumed.approvalId)).toBeUndefined();
    expect(
      f.service.consume(consumed.token, { capabilityId: 'fixture.old.move', inputHash: 'consumed' })
        .outcome
    ).toBe('granted');
    const current = ask('fixture.current.delete', 'current');
    const unrelated = ask('fixture.old.delete-extra', 'unrelated');
    const ids = [pending, granted, denied, consumed, current, unrelated].map(
      (ticket) => ticket.approvalId
    );
    const before = new Map(ids.map((id) => [id, row(id)]));
    const retired = retire(['fixture.old.delete', 'fixture.old.move']);
    // The retirement ends each row no later than the moment the call returned.
    const returnedAt = Date.now();
    for (const id of [pending.approvalId, granted.approvalId]) {
      const after = row(id),
        previous = before.get(id)!;
      expect(after.consumedAt).not.toBeNull();
      expect(new Date(after.expiresAt).getTime()).toBeLessThanOrEqual(returnedAt);
      expect({ ...after, consumedAt: previous.consumedAt, expiresAt: previous.expiresAt }).toEqual(
        previous
      );
    }
    expect(retired).toBe(2);
    for (const id of [denied, consumed, current, unrelated].map((ticket) => ticket.approvalId))
      expect(row(id)).toEqual(before.get(id));
    expect(f.expired.sort()).toEqual([pending.approvalId, granted.approvalId].sort());
    expect(retire(['fixture.old.delete', 'fixture.old.move'])).toBe(0);
    expect(f.expired).toHaveLength(2);
    const durable = ids.map(row);
    f.reopen();
    expect(ids.map(row)).toEqual(durable);
  });

  it('keeps ordinary exact-input approvals single-use and leaves mismatched tokens unspent', () => {
    const binding = {
      capabilityId: 'fixture.current.delete',
      inputHash: 'exact-current',
    };
    const ticket = f.service.request({
      wholeRequest: { arguments: {} },
      ...binding,
      summary: 'Owned current action',
    });
    expect(f.service.grant(ticket.approvalId, 'owned-person')).toBeUndefined();
    expect(f.service.consume(ticket.token, { ...binding, inputHash: 'other' })).toEqual({
      outcome: 'mismatched',
      approvalId: ticket.approvalId,
      differs: 'arguments',
    });
    expect(row(ticket.approvalId).consumedAt).toBeNull();
    expect(f.service.consume(ticket.token, binding)).toMatchObject({
      outcome: 'granted',
      approvalId: ticket.approvalId,
      decidedByUserId: 'owned-person',
    });
    expect(f.service.consume(ticket.token, binding)).toEqual({
      outcome: 'consumed',
      approvalId: ticket.approvalId,
    });
  });
});
