import { expect, it } from 'vitest';
import { agentLaunchMaxLive, isAgentLaunchCapFull, reserveCappedLaunch } from '../launch-cap.js';

it('moves the same last slot from an exact reservation to its launch', () => {
  const owner = { sessionId: 'fixture-chat', runId: 'fixture-run' };
  const cleanup: Array<() => void> = [];
  function reserve(key: Parameters<typeof reserveCappedLaunch>[0]) {
    const slot = reserveCappedLaunch(key);
    if (!slot) throw new Error('Expected a launch slot');
    cleanup.push(slot.cancel);
    return slot;
  }
  try {
    const slot = reserve(owner);
    for (let i = 1; i < agentLaunchMaxLive(); i++) reserve({ sessionId: `other-chat-${i}` });
    expect(isAgentLaunchCapFull()).toBe(true);
    expect(reserveCappedLaunch({ sessionId: 'waiting-chat' })).toBeUndefined();
    expect(slot.adopt({ ...owner, sessionId: 'other-chat' })).toBeUndefined();
    expect(slot.adopt({ ...owner, runId: 'other-run' })).toBeUndefined();

    const finish = slot.adopt(owner);
    if (!finish) throw new Error('The original launch did not receive its slot');
    cleanup.push(finish);
    slot.cancel();
    expect(isAgentLaunchCapFull()).toBe(true);
    expect(slot.adopt(owner)).toBeUndefined();

    finish();
    expect(isAgentLaunchCapFull()).toBe(false);
    const next = reserve({ sessionId: 'waiting-chat' });
    // A chat can hold its place before its first run has been assigned.
    const finishNext = next.adopt({ sessionId: 'waiting-chat', runId: 'waiting-first-run' });
    if (!finishNext) throw new Error('The first run did not receive its held slot');
    cleanup.push(finishNext);
    finish();
    expect(isAgentLaunchCapFull()).toBe(true);
    finishNext();
    const cancelled = reserve({ sessionId: 'cancelled-chat' });
    cancelled.cancel();
    expect(cancelled.adopt({ sessionId: 'cancelled-chat' })).toBeUndefined();
    expect(isAgentLaunchCapFull()).toBe(false);
  } finally {
    for (const release of cleanup) release();
  }
});
