import { describe, expect, it } from 'vitest';
import { APPROVAL_SUBJECT_LABEL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { DestructiveHoldService, type DestructiveHoldDeps } from '../destructive-hold.js';
import { heldActionLabel } from '../held-action-label.js';

/** A waiting action with these three names. */
const held = (actionName: string, serviceName: string, name: string) => ({
  requester: { agentPath: '/agents/made-up', name, sessionId: 'chat-made-up' },
  action: { actionName, serviceName },
});

describe('heldActionLabel', () => {
  it('shows the app and the agent whole beside a long action name', () => {
    const label = heldActionLabel(
      held('Delete every message in a label for good', 'Gmail', 'Scout')
    );
    expect(label).toMatch(/^“Delete every message in a.*…” in Gmail, asked by Scout$/);
    expect(label.length).toBeLessThanOrEqual(APPROVAL_SUBJECT_LABEL_MAX_LENGTH);
  });

  it('shows some of each name when all three are long, within the card’s limit', () => {
    const label = heldActionLabel(
      held('act on '.repeat(13), 'big app '.repeat(13), '🦊'.repeat(90))
    );
    expect(label).toMatch(/^“act on act.*…” in big app.*…, asked by (🦊){5,}…$/u);
    expect(label.length).toBeLessThanOrEqual(APPROVAL_SUBJECT_LABEL_MAX_LENGTH);
  });

  it('shows no part of a name that looks like a secret, beside two long names', () => {
    const hex = '0123456789abcdef'.repeat(4);
    const label = heldActionLabel(
      held('Delete every message', hex, 'Made-up agent with a long name')
    );
    expect(label).not.toMatch(/[0-9a-f]{8}/);
    expect(label).toMatch(/^“Delete.*” in .+, asked by Made-up/);
    expect(label.length).toBeLessThanOrEqual(APPROVAL_SUBJECT_LABEL_MAX_LENGTH);
  });

  it('shows an invisible character in a name as a visible mark', () => {
    expect(heldActionLabel(held('Delete', 'Gmail', 'Sc\u202Eout'))).toBe(
      '“Delete” in Gmail, asked by Sc<U+202E>out'
    );
  });
});

describe('a hold, as the cancel card reads it', () => {
  it('is named while a cancel would still stop it, and is gone once cancelled', async () => {
    const holds = new DestructiveHoldService({
      activity: { tryEmit: async () => true } as unknown as DestructiveHoldDeps['activity'],
      notify: (async () => ({ deduped: true })) as unknown as DestructiveHoldDeps['notify'],
      push: () => {},
    });
    const started = (await holds.start(held('Delete message', 'Gmail', 'Scout')))!;
    expect(heldActionLabel(holds.cancellable(started.holdId)!)).toBe(
      '“Delete message” in Gmail, asked by Scout'
    );
    holds.cancel(started.holdId, { kind: 'person' });
    expect(holds.cancellable(started.holdId)).toBeUndefined();
    await expect(started.ended).resolves.toEqual({ outcome: 'cancelled', by: 'A person' });
  });
});
