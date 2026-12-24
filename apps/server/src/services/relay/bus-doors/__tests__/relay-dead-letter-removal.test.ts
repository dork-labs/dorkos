/**
 * Removing a group of Relay's dead letters (`relay.remove_dead_letters`, DOR-4978): only the
 * owner, behind the account-owner bar, and each removal leaves an audit row with its count.
 *
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import { removeDeadLettersCapability } from '../relay-dead-letter-removal.js';

/** Three dead letters: two from one sender for one reason, one from another. */
function bus() {
  const letters = [
    { endpointHash: 'h1', messageId: 'm1', reason: 'no route', envelope: { from: 'relay.a' } },
    { endpointHash: 'h1', messageId: 'm2', reason: 'no route', envelope: { from: 'relay.a' } },
    { endpointHash: 'h2', messageId: 'm3', reason: 'no route', envelope: { from: 'relay.b' } },
  ];
  return {
    getDeadLetters: vi.fn(async () => letters),
    removeDeadLetter: vi.fn(async () => undefined),
  };
}

describe('relay.remove_dead_letters', () => {
  it('sits behind the account-owner bar, for a person only, with no MCP tool', () => {
    const http = removeDeadLettersCapability.surfaces.http!;
    expect([http.callerBar, http.audience, http.deleteBody]).toEqual([
      'account-owner',
      'person',
      true,
    ]);
    expect(removeDeadLettersCapability.surfaces.mcp).toBeUndefined();
    expect(removeDeadLettersCapability.tier).not.toBe('observe');
  });

  it('removes only the named group and records one audit row with the count', async () => {
    const relayCore = bus();
    const recordAudit = vi.fn();
    const result = await removeDeadLettersCapability.invoke(
      { relayBusDeps: { relayCore, recordAudit } } as never,
      { source: 'relay.a', reason: 'no route' },
      {} as never
    );
    expect(result).toEqual({ removed: 2 });
    expect(relayCore.removeDeadLetter.mock.calls).toEqual([
      ['h1', 'm1'],
      ['h1', 'm2'],
    ]);
    expect(recordAudit).toHaveBeenCalledOnce();
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'relay.dead_letters_removed',
        outcome: 'ok',
        target: { type: 'relay-dead-letters', id: 'relay.a', name: 'no route' },
        summary: 'Removed 2 dead letters',
      })
    );
  });
});
