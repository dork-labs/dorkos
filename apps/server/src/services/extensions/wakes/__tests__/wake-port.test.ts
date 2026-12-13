/**
 * The wake port (spec `one-wake-and-watchers` §7): set once, fails closed
 * while unset, and an open call keeps the chat's live run as it opened, read
 * through it, or none.
 */
import { describe, expect, it } from 'vitest';
import { closeCall, getOpenCall, openCall } from '../../agent-tools/open-calls.js';
import { createWakesPortSlot, extensionWakes, type ExtensionWakesPort } from '../wake-port.js';

/** A port whose only answer is the chat's live run, from `live`. */
function portReading(live: Map<string, string>): ExtensionWakesPort {
  const refuse = (): never => {
    throw new Error('not in this test');
  };
  return {
    register: refuse,
    fire: refuse,
    cancel: refuse,
    get: refuse,
    list: refuse,
    endForRemovedApp: refuse,
    liveRunOf: (sessionId) => live.get(sessionId),
  };
}

/** Open a call for `sessionId`, read its entry, close it. */
function runAtOpen(sessionId: string | undefined): string | null | undefined {
  const callId = openCall({ extensionId: 'tide-app', toolName: 'look', sessionId, agentId: null });
  const entry = getOpenCall(callId, 'tide-app');
  closeCall(callId);
  return entry?.runId;
}

describe('the wake port', () => {
  // Purpose: nothing can swap the store watches are saved in after boot.
  it('is set once; a second set throws', () => {
    const slot = createWakesPortSlot();
    expect(slot.get()).toBeUndefined();
    slot.set(portReading(new Map()));
    expect(() => slot.set(portReading(new Map()))).toThrow('already set');
  });

  // Purpose: before startup sets it, a call is tied to no run, so it can never register.
  it('fails closed while unset: an open call holds no run', () => {
    expect(extensionWakes.get()).toBeUndefined();
    expect(runAtOpen('chat-a')).toBeNull();
  });

  // Purpose: the call keeps the run live when it opened, and none without a chat or a run.
  it('records the chat’s live run when a call opens', () => {
    const live = new Map([['chat-a', 'run-1']]);
    extensionWakes.set(portReading(live));
    expect(runAtOpen('chat-a')).toBe('run-1');
    expect(runAtOpen('chat-quiet')).toBeNull();
    expect(runAtOpen(undefined)).toBeNull();
    // The entry keeps the run of its opening, whatever runs later.
    const callId = openCall({
      extensionId: 'tide-app',
      toolName: 'look',
      sessionId: 'chat-a',
      agentId: null,
    });
    live.set('chat-a', 'run-2');
    expect(getOpenCall(callId, 'tide-app')?.runId).toBe('run-1');
    closeCall(callId);
  });
});
