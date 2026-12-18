/**
 * One computer's calls on its home (spec `space-computer-contract` §5.3, step
 * W12): a repeat joins the running call of the same boot, at most eight wait on
 * a person, and a later boot or an unlink ends the others at once.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_COMPUTER_MAX_INFLIGHT_CALLS } from '@dorkos/shared/wire/limits';
import { AGENT_COMPUTER_MAX_HELD_CALLS } from '@dorkos/shared/wire/tools';
import { CallAbandoned, ComputerCalls } from '../computer-calls.js';

const PC = 'computer-1';
const conn = {};
const boot = (bootId: string | null) => ({ end: conn, bootId });

describe('ComputerCalls', () => {
  it('lets a repeat of the same boot join the running call, and no other', async () => {
    const calls = new ComputerCalls(() => 0);
    const place = calls.start(PC, 'call-1', boot('boot-a'), 'tools.call')!;
    place.answering(Promise.resolve('the answer'));
    await expect(calls.joining(PC, 'boot-a', 'call-1')).resolves.toBe('the answer');
    expect(calls.joining(PC, 'boot-b', 'call-1')).toBeUndefined();
    // A computer that reports no boot is never joined.
    calls.start(PC, 'call-2', boot(null), 'tools.call')!.answering(Promise.resolve(1));
    expect(calls.joining(PC, null, 'call-2')).toBeUndefined();
    place.finish();
    expect(calls.joining(PC, 'boot-a', 'call-1')).toBeUndefined();
  });

  it('lets at most eight calls wait on a person, and frees a place when one ends', () => {
    const calls = new ComputerCalls(() => 0);
    const places = Array.from({ length: AGENT_COMPUTER_MAX_HELD_CALLS }, (_, i) =>
      calls.start(PC, `held-${i}`, boot('boot-a'), 'tools.call')!
    );
    expect(places.every((place) => place.hold())).toBe(true);
    const ninth = calls.start(PC, 'held-9', boot('boot-a'), 'tools.call')!;
    expect(ninth.hold()).toBe(false);
    places[0]!.finish();
    expect(ninth.hold()).toBe(true);
  });

  it('ends an earlier boot’s calls when a new boot is live, and every call on an unlink', () => {
    const calls = new ComputerCalls(() => 0);
    const old = calls.start(PC, 'call-1', boot('boot-a'), 'tools.call')!;
    const current = calls.start(PC, 'call-2', boot('boot-b'), 'tools.call')!;
    calls.endEarlierBoots(PC, 'boot-b');
    expect(old.signal.reason).toBeInstanceOf(CallAbandoned);
    expect(current.signal.aborted).toBe(false);
    // Its place is free at once, and its late finish touches no later call with the same key.
    const again = calls.start(PC, 'call-1', boot('boot-a'), 'tools.call')!;
    old.finish();
    expect(calls.start(PC, 'call-1', boot('boot-a'), 'tools.call')).toBeNull();
    calls.endAll(PC);
    expect(again.signal.reason).toBeInstanceOf(CallAbandoned);
    expect(current.signal.reason).toBeInstanceOf(CallAbandoned);
  });

  it('keeps an ended call under the in-flight cap until its work settles', () => {
    const calls = new ComputerCalls(() => 0);
    const places = Array.from({ length: AGENT_COMPUTER_MAX_INFLIGHT_CALLS }, (_, i) =>
      calls.start(PC, `c${i}`, boot('boot-a'), 'tools.call')!
    );
    // A redial with a new boot cannot start a seventeenth while the old work still runs.
    calls.endEarlierBoots(PC, 'boot-b');
    expect(calls.full(PC)).toBe(true);
    places[0]!.finish();
    expect(calls.full(PC)).toBe(false);
  });
});
