/** Retired tokens are classified against their original binding, never rebound to a new action. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retirementFixture, type RetirementFixture } from './fixture.js';
import { hashApprovalInput } from '../../approval-input-hash.js';
let f: RetirementFixture;
beforeEach(async () => {
  f = await retirementFixture();
});
afterEach(async () => {
  await f.close();
});
const old = 'fixture.old.delete';
const binding = {
  capabilityId: old,
  inputHash: hashApprovalInput({ target: 'owned' }),
  authorityBindingDigest: 'owned-digest',
};
function ask() {
  return f.service.request({
    wholeRequest: { arguments: {} },
    capabilityId: binding.capabilityId,
    inputHash: binding.inputHash,
    summary: 'Owned retired action',
    connectorAuthority: {
      digest: binding.authorityBindingDigest,
      ownerKind: 'local_install',
      ownerId: 'owned-install',
      connectionId: 'owned-account',
      operationRevisionId: 'owned-revision',
    },
  });
}

describe('exact original-action obsolete token retry', () => {
  it('retires one pending token and returns the same tokenless refusal on repeat without another ask', () => {
    const ticket = ask();
    const rows = f.db.$client.prepare('SELECT COUNT(*) AS n FROM approvals').get();
    const expected = { code: 'APPROVAL_ACTION_RENAMED', approvalId: ticket.approvalId };
    expect(f.service.retireRenamedRetry(ticket.token, binding, [old])).toEqual(expected);
    const ended = f.row(ticket.approvalId);
    expect(ended.state).toBe('pending');
    expect(ended.consumedAt).not.toBeNull();
    expect(f.expired).toEqual([ticket.approvalId]);
    expect(f.service.retireRenamedRetry(ticket.token, binding, [old])).toEqual(expected);
    expect(f.row(ticket.approvalId)).toEqual(ended);
    expect(f.expired).toEqual([ticket.approvalId]);
    expect(f.db.$client.prepare('SELECT COUNT(*) AS n FROM approvals').get()).toEqual(rows);
    expect(expected).not.toHaveProperty('approvalToken');
    f.reopen();
    expect(f.service.retireRenamedRetry(ticket.token, binding, [old])).toEqual(expected);
    expect(f.row(ticket.approvalId)).toEqual(ended);
    expect(f.expired).toEqual([ticket.approvalId]);
  });

  it('writes off a genuine unspent grant without losing the person decision or authorizing a new ID', () => {
    const ticket = ask();
    expect(f.service.grant(ticket.approvalId, 'owned-person')).toBeUndefined();
    const before = f.row(ticket.approvalId);
    expect(
      f.service.retireRenamedRetry(
        ticket.token,
        { ...binding, capabilityId: 'fixture.current.delete' },
        [old]
      )
    ).toBeUndefined();
    expect(f.row(ticket.approvalId)).toEqual(before);
    expect(f.service.retireRenamedRetry(ticket.token, binding, [old])).toEqual({
      code: 'APPROVAL_ACTION_RENAMED',
      approvalId: ticket.approvalId,
    });
    const ended = f.row(ticket.approvalId);
    expect(ended.consumedAt).not.toBeNull();
    expect({ ...ended, consumedAt: before.consumedAt, expiresAt: before.expiresAt }).toEqual(
      before
    );
    expect(f.service.consume(ticket.token, binding)).toEqual({
      outcome: 'consumed',
      approvalId: ticket.approvalId,
    });
    expect(f.expired).toEqual([ticket.approvalId]);
    const spent = ask();
    f.service.grant(spent.approvalId);
    expect(f.service.consume(spent.token, binding).outcome).toBe('granted');
    const spentRow = f.row(spent.approvalId);
    expect(f.service.retireRenamedRetry(spent.token, binding, [old])).toEqual({
      code: 'APPROVAL_ACTION_RENAMED',
      approvalId: spent.approvalId,
    });
    expect(f.row(spent.approvalId)).toEqual(spentRow);
    expect(f.expired).toEqual([ticket.approvalId]);
  });

  it('preserves exact action, parsed-input hash and authority binding on every mismatched retry', () => {
    const ticket = ask(),
      before = f.row(ticket.approvalId);
    for (const mismatch of [
      { ...binding, capabilityId: 'fixture.other' },
      { ...binding, inputHash: hashApprovalInput({ target: 'other' }) },
      { ...binding, authorityBindingDigest: 'other-digest' },
    ]) {
      expect(f.service.retireRenamedRetry(ticket.token, mismatch, [old])).toBeUndefined();
      expect(f.row(ticket.approvalId)).toEqual(before);
    }
    expect(f.service.retireRenamedRetry('unknown-token', binding, [old])).toBeUndefined();
    expect(
      f.service.retireRenamedRetry(ticket.token, binding, ['fixture.old.delete-extra'])
    ).toBeUndefined();
    expect(f.row(ticket.approvalId)).toEqual(before);
    expect(f.expired).toHaveLength(0);
    expect(f.service.grant(ticket.approvalId)).toBeUndefined();
    expect(f.service.consume(ticket.token, binding).outcome).toBe('granted');
  });

  it('preserves denied and current history without retiring or rebinding their tokens', () => {
    const denied = ask();
    f.service.deny(denied.approvalId, 'A real decision');
    const deniedRow = f.row(denied.approvalId);
    expect(f.service.retireRenamedRetry(denied.token, binding, [old])).toBeUndefined();
    expect(f.row(denied.approvalId)).toEqual(deniedRow);
    const current = f.ask('fixture.current.delete', 'current');
    f.service.grant(current.approvalId);
    expect(
      f.service.retireRenamedRetry(
        current.token,
        { capabilityId: 'fixture.current.delete', inputHash: 'current' },
        [old]
      )
    ).toBeUndefined();
    expect(
      f.service.consume(current.token, {
        capabilityId: 'fixture.current.delete',
        inputHash: 'current',
      }).outcome
    ).toBe('granted');
  });
});
