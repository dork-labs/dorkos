/**
 * @vitest-environment node
 *
 * Presence as a lease (spec `space-computer-contract` §4.5, P1's record half):
 * `lastSeenAt` is written at most once a minute while a computer is present,
 * and once more when its lease runs out, with the exact time it was last
 * heard. The lease is measured on the steady clock, so the wall clock jumping
 * moves nothing. The wire half of P1 runs in `wire-conformance.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPUTER_PRESENCE_LEASE_MS } from '@dorkos/shared/wire/status';
import { ComputerPresence } from '../computer-presence.js';

const START = Date.parse('2026-12-01T10:00:00.000Z');

describe('ComputerPresence', () => {
  let written: { computerId: string; at: string }[];
  let wallJump: number;
  let presence: ComputerPresence;

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    written = [];
    wallJump = 0;
    presence = new ComputerPresence(
      { steady: () => Date.now(), wall: () => Date.now() + wallJump },
      (computerId, at) => written.push({ computerId, at })
    );
  });
  afterEach(() => {
    presence.stop();
    vi.useRealTimers();
  });

  const at = (ms: number) => new Date(START + ms).toISOString();

  it('writes at most once a minute while present, and the last-heard time when the lease runs out', () => {
    presence.renew('box');
    vi.advanceTimersByTime(30_000);
    presence.renew('box');
    expect(written).toEqual([{ computerId: 'box', at: at(0) }]);
    expect(presence.present('box')).toBe(true);

    vi.advanceTimersByTime(COMPUTER_PRESENCE_LEASE_MS - 1);
    expect(presence.present('box')).toBe(true);
    expect(written).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(presence.present('box')).toBe(false);
    // The record ends on the exact time it was last heard, not the minute's write.
    expect(written).toEqual([
      { computerId: 'box', at: at(0) },
      { computerId: 'box', at: at(30_000) },
    ]);
  });

  it('writes again once a minute has passed while it keeps reporting', () => {
    for (let ms = 0; ms <= 60_000; ms += 30_000) {
      presence.renew('box');
      vi.advanceTimersByTime(30_000);
    }
    expect(written.map((one) => one.at)).toEqual([at(0), at(60_000)]);
  });

  it('keeps the lease on the steady clock when the wall clock jumps', () => {
    presence.renew('box');
    wallJump = 24 * 60 * 60_000;
    vi.advanceTimersByTime(60_000);
    expect(presence.present('box')).toBe(true);
    wallJump = -24 * 60 * 60_000;
    expect(presence.present('box')).toBe(true);
  });

  it('knows nothing of a computer that never reported', () => {
    expect(presence.present('never')).toBeNull();
    expect(presence.lastHeardAt('never')).toBeNull();
  });
});
