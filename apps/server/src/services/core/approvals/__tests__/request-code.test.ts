import { requestCodeForHashHex } from '@dork-labs/cloud-api';
import { describe, expect, it } from 'vitest';
import {
  hashApprovalInput,
  requestCodeForHash,
  toolApprovalHash,
  withToolApprovalCode,
  type PendingToolApproval,
} from '@dorkos/shared/approval-text';

describe('request codes', () => {
  it('is stable for the same full hash', () => {
    const hash = hashApprovalInput({ text: 'Read notes.' });
    expect(requestCodeForHash(hash)).toBe(requestCodeForHash(hash));
  });
  it('uses twelve read-aloud characters in three groups', () => {
    for (let i = 0; i < 100; i++) {
      expect(requestCodeForHash(hashApprovalInput({ i }))).toMatch(
        /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/
      );
    }
  });
  it('changes when the text changes', () => {
    expect(requestCodeForHash(hashApprovalInput({ text: 'Read notes.' }))).not.toBe(
      requestCodeForHash(hashApprovalInput({ text: 'Read other.' }))
    );
  });
  it('uses the end of the full hash too', () => {
    expect(requestCodeForHash('a'.repeat(64))).not.toBe(requestCodeForHash('a'.repeat(63) + 'b'));
  });
  // The same vectors pin `requestCodeForHashHex` in @dork-labs/cloud-api, which the
  // approve page and the hub's page use, so the derivations cannot drift apart.
  it.each([
    ['a'.repeat(64), '4FYK-8KMM-T7XQ'],
    ['0'.repeat(64), '36WX-XW5J-98KR'],
    ['69537f07719510a63407aee89ff1d5e77d54d77e029937916b3ca94c8235940e', '4R6A-XXJN-SV32'],
  ])('derives the shared fixed code for %s', async (hash, code) => {
    expect(requestCodeForHash(hash)).toBe(code);
    expect(await requestCodeForHashHex(hash)).toBe(code);
  });
});

// Security condition C12: the code is a read-aloud fingerprint of the hash and
// never an input to it, so adding it to a card cannot change what a step-up binds.
describe("a tool approval card's code", () => {
  const approval = {
    type: 'approval',
    interactionId: 'ask-1',
    toolCallId: 'call-1',
    toolName: 'Bash',
    input: '{"command":"ls"}',
    timeoutMs: 60_000,
  } as unknown as PendingToolApproval;

  // The values come from the code before the binding moved here (C23b): a changed
  // hash voids every open card's step-up, so it must stay byte for byte the same.
  it('binds the same bytes it always has, whatever the countdown says', () => {
    const hash = 'bad8e0b6a815b1c2cbc4971a937f7b0068806659d385ebc8306c304d391d8c3b';
    expect(toolApprovalHash('gen-1', approval)).toBe(hash);
    const later = { ...approval, remainingMs: 41_000, parked: true, requestCode: 'AAAA' };
    expect(toolApprovalHash('gen-1', later as PendingToolApproval)).toBe(hash);
    expect(withToolApprovalCode('gen-1', approval)).toMatchObject({
      requestCode: 'YTE8-NP7N-AC85',
    });
  });

  it('is not part of the hash it fingerprints', () => {
    const withCode = withToolApprovalCode('gen-1', approval);
    expect(withCode).toMatchObject({ requestCode: expect.any(String) });
    expect(toolApprovalHash('gen-1', withCode as PendingToolApproval)).toBe(
      toolApprovalHash('gen-1', approval)
    );
    expect(requestCodeForHash(toolApprovalHash('gen-1', approval))).toBe(
      (withCode as PendingToolApproval).requestCode
    );
  });
});
