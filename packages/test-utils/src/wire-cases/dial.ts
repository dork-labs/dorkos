/**
 * Dialing's case (spec `space-computer-contract` §15.1 H9, step W4): an agent
 * computer dials its home at boot, dials again after a drop on the backoff of
 * §4.3, and never closes for idleness, all with no `viewer_open`.
 *
 * @module test-utils/wire-cases/dial
 */
import { expect, vi } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { WireCase } from '../wire-conformance.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The waits §4.3 names: 1 second, doubling to at most 60. */
const WAITS = [1, 2, 4, 8, 16, 32, 60, 60, 60].map((seconds) => seconds * SECOND);

/** The runner delivers a dial's first frames 1 ms after the dial, so a failure lands then. */
const DELIVERY = 1;

/** Each wait is the named one, shortened by up to 20% and never lengthened. */
function expectWaits(gaps: readonly number[], named: readonly number[]): void {
  expect(gaps.length).toBeGreaterThanOrEqual(named.length);
  named.forEach((wait, i) => {
    expect(gaps[i]).toBeGreaterThanOrEqual(wait * 0.8);
    expect(gaps[i]).toBeLessThanOrEqual(wait + DELIVERY);
  });
}

/** The time between each dial and the one before it. */
const gapsOf = (dials: readonly number[]): number[] =>
  dials.slice(1).map((at, i) => at - dials[i]!);

/** H9. */
export const DIAL_CASES: readonly WireCase[] = [
  {
    name: 'H9: an agent computer dials at boot, again after a drop with the backoff, and never closes for idleness',
    channelOnly: 'dialing exists only on the channel: in process there is no socket to dial',
    async run(runner) {
      expect(runner.boot).toBeDefined();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      try {
        const ends = await runner.boot!({ computer: [...SESSION_RELAY_FEATURES], home: [] });
        // At boot, with no `viewer_open`.
        expect(ends.dials()).toHaveLength(1);
        expect(ends.computer.connected() && ends.home.connected()).toBe(true);

        // A drop while the home cannot be reached: each wait doubles to the cap.
        ends.unreachable(true);
        ends.drop();
        const dropped = Date.now();
        ends.wait(10 * MINUTE);
        expect(ends.computer.connected()).toBe(false);
        expectWaits(gapsOf([dropped, ...ends.dials().slice(1)]), WAITS);

        // The home is back: the next dial connects.
        ends.unreachable(false);
        ends.wait(MINUTE);
        expect(ends.computer.connected() && ends.home.connected()).toBe(true);
        const dialsWhenBack = ends.dials().length;

        // An hour with nothing to do: still connected, and no dial.
        ends.wait(HOUR);
        expect(ends.computer.connected() && ends.home.connected()).toBe(true);
        expect(ends.dials()).toHaveLength(dialsWhenBack);

        // Up for more than 5 minutes, so a drop starts the waits again from 1 second.
        const before = Date.now();
        ends.drop();
        ends.wait(2 * SECOND);
        expect(ends.dials()).toHaveLength(dialsWhenBack + 1);
        expectWaits([ends.dials().at(-1)! - before], [SECOND]);
        expect(ends.computer.connected()).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  },
];
