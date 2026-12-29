/**
 * The computer waits' release wakes (spec `space-computer-contract` §6.4, H4,
 * O10; W15): a computer that can take runs again wakes the waiting starts at
 * once, and a steady state wakes nothing.
 */
import { describe, expect, it } from 'vitest';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { remoteComputerWait, type RemoteComputerState } from '../remote-admission.js';
import { RemoteWaitWaker } from '../remote-waits.js';

const READY: RemoteComputerState = {
  present: true,
  agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
  bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
  outboxFull: false,
};

/** A waker counting its wakes. */
function counting() {
  let wakes = 0;
  return { waker: new RemoteWaitWaker(() => (wakes += 1)), wakes: () => wakes };
}

describe('RemoteWaitWaker', () => {
  it('wakes when a computer that lacked the minimum features says hello with them (H4)', () => {
    const { waker, wakes } = counting();
    waker.noteState('c1', { ...READY, agreed: ['turn.start'] });
    expect(wakes()).toBe(0);
    waker.noteState('c1', READY);
    expect(wakes()).toBe(1);
  });

  it('wakes when a full outbox drains, and when an away computer is back (O10)', () => {
    const { waker, wakes } = counting();
    waker.noteState('c1', { ...READY, outboxFull: true });
    waker.noteState('c1', READY);
    expect(wakes()).toBe(1);
    waker.noteState('c1', { ...READY, present: false });
    waker.noteState('c1', READY);
    expect(wakes()).toBe(2);
  });

  it('holds an unhealthy computer’s runs as not ready, and wakes them once it answers (G7)', () => {
    const { waker, wakes } = counting();
    expect(remoteComputerWait({ ...READY, unhealthy: true })).toBe('computer_not_ready');
    waker.noteState('c1', { ...READY, unhealthy: true });
    expect(wakes()).toBe(0);
    waker.noteState('c1', READY);
    expect(wakes()).toBe(1);
  });

  it('wakes nothing for a computer whose state did not change for the better', () => {
    const { waker, wakes } = counting();
    waker.noteState('c1', READY);
    waker.noteState('c1', READY);
    waker.noteState('c1', { ...READY, outboxFull: true });
    waker.noteState('c1', { ...READY, outboxFull: true });
    expect(wakes()).toBe(1);
  });

  it('wakes when a status newly names an agent’s runner lease, and not while it goes on naming it (W18)', () => {
    const { waker, wakes } = counting();
    waker.noteLeases('c1', new Set());
    expect(wakes()).toBe(0);
    waker.noteLeases('c1', new Set(['a1']));
    waker.noteLeases('c1', new Set(['a1']));
    expect(wakes()).toBe(1);
    waker.noteLeases('c1', new Set());
    waker.noteLeases('c1', new Set(['a1']));
    expect(wakes()).toBe(2);
    waker.noteLeases('c2', new Set(['a1']));
    expect(wakes()).toBe(3);
  });
});
