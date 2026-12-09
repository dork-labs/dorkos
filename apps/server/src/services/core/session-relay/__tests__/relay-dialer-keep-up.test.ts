/**
 * @vitest-environment node
 *
 * An agent computer stays connected to its home (spec `space-computer-contract`
 * §4.3, step W4, and the §14 row "never closing an idle agent computer's
 * connection"): it dials at boot, again after every drop on the backoff, and
 * never closes for idleness; a `computer` pin keeps today's rule. Nothing the
 * home or the network answers stops it; only a change on this computer does.
 * The real dialer meets the real home connection with real cryptography.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RELAY_IDLE_CLOSE_MS } from '@dorkos/shared/session-relay';
import { RELAY_REFUSED_STRETCH_AFTER_MS, RELAY_REFUSED_WAIT_MS } from '../dialer/relay-backoff.js';
import { statusOf } from '../../session-relay-doors/session-relay-capabilities.js';
import { RELAY_HANDSHAKE_TIMEOUT_MS, RELAY_SILENCE_TIMEOUT_MS } from '../relay-dialer.js';
import { LATER, pinAs, rig, type HomeMode } from './keep-up-rig.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The rig delivers a dial's first frames 1 ms after the dial, so a failure lands then. */
const DELIVERY = 1;

/** Each gap is its named wait, shortened by at most 20% and never lengthened. */
function expectWaits(gaps: readonly number[], named: readonly number[], extra = 0): void {
  expect(gaps.length).toBeGreaterThanOrEqual(named.length);
  named.forEach((wait, i) => {
    expect(gaps[i]! - extra).toBeGreaterThanOrEqual(wait * 0.8);
    expect(gaps[i]! - extra).toBeLessThanOrEqual(wait + DELIVERY);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('dialing at boot', () => {
  it('an agent-computer pin dials with no viewer_open; a computer pin does not', () => {
    const agent = rig();
    agent.dialer.keepUp();
    agent.pump();
    expect(agent.dials).toHaveLength(1);
    expect(agent.dialer.connected).toBe(true);

    const computer = rig({ role: 'computer' });
    computer.dialer.keepUp();
    computer.wait(10 * MINUTE);
    expect(computer.dials).toHaveLength(0);
  });

  it('keepUp twice at once (boot and a switch) makes one dial', () => {
    const r = rig();
    r.dialer.keepUp();
    r.dialer.keepUp();
    r.wait(MINUTE);
    expect(r.dials).toHaveLength(1);
    expect(r.dialer.connected).toBe(true);
  });
});

describe('every way in reads the same facts', () => {
  const facts = {
    'no dialable pin (unlinked, paused, a switch off)': { readPin: () => null },
    'no owner': { ownerExists: () => false },
    'a computer pin': { role: 'computer' as const },
  };

  for (const [fact, options] of Object.entries(facts)) {
    it(`${fact}: keepUp makes no dial`, () => {
      const r = rig(options);
      r.dialer.keepUp();
      r.wait(5 * MINUTE);
      expect(r.dials).toHaveLength(0);
    });

    it(`${fact}: a redial after a drop makes no dial, until keepUp again`, () => {
      let fact = false;
      const pin = pinAs('agent-computer');
      const r = rig({
        readPin: () => (fact && 'readPin' in options ? null : pin),
        ownerExists: () => !(fact && 'ownerExists' in options),
      });
      r.dialer.keepUp();
      r.pump();
      expect(r.dialer.connected).toBe(true);
      fact = true;
      if ('role' in options) {
        // The pin itself now says computer.
        Object.assign(pin, { role: 'computer' });
      }
      r.wire.drop();
      r.wait(10 * MINUTE);
      expect(r.dials).toHaveLength(1);
      // The fact clears, but nothing dials on its own until the next keepUp.
      fact = false;
      Object.assign(pin, { role: 'agent-computer' });
      r.wait(10 * MINUTE);
      expect(r.dials).toHaveLength(1);
      r.dialer.keepUp();
      r.pump();
      expect(r.dials).toHaveLength(2);
    });
  }

  it('no dialable pin or no owner: viewer_open makes no dial either', () => {
    expect(rig({ readPin: () => null }).dialer.onViewerOpen(LATER)).toBe('ignored');
    const r = rig({ ownerExists: () => false });
    expect(r.dialer.onViewerOpen(LATER)).toBe('refused:no-owner');
    expect(r.dials).toHaveLength(0);
  });
});

describe('never closing an idle agent computer (§14)', () => {
  it('an agent-computer pin told "no viewers" stays up past the idle window', () => {
    const r = rig();
    r.dialer.keepUp();
    r.pump();
    // The home reports no viewers when the connection opens, and again now.
    r.homeEnd!.setViewers(0);
    r.wait(3 * SESSION_RELAY_IDLE_CLOSE_MS);
    expect(r.dialer.connected).toBe(true);
    expect(r.homeEnd!.connected).toBe(true);
    expect(r.dials).toHaveLength(1);
  });

  it('a computer pin closes after the idle window and does not dial again on its own', () => {
    const r = rig({ role: 'computer' });
    expect(r.dialer.onViewerOpen(LATER)).toBe('applied');
    r.pump();
    expect(r.dialer.connected).toBe(true);
    r.wait(SESSION_RELAY_IDLE_CLOSE_MS + SECOND);
    expect(r.dialer.connected).toBe(false);
    r.wait(HOUR);
    expect(r.dials).toHaveLength(1);
  });

  it('silence still closes an agent-computer pin, which then dials again', () => {
    const r = rig();
    r.dialer.keepUp();
    r.pump();
    // Nothing from the home is delivered: no heartbeat reaches the computer.
    r.wait(RELAY_SILENCE_TIMEOUT_MS + SECOND, true);
    expect(r.dials).toHaveLength(2);
    r.pump();
    expect(r.dialer.connected).toBe(true);
  });

  it('a frame that fails to open still closes an agent-computer pin, which then dials again', () => {
    const r = rig();
    r.dialer.keepUp();
    r.pump();
    const first = r.wire;
    first.hub.send('{"type":"sealed","not":"a frame"}');
    r.pump();
    expect(first.computer.closed).toBe(true);
    r.wait(2 * SECOND);
    expect(r.dials).toHaveLength(2);
    expect(r.dialer.connected).toBe(true);
  });
});

describe('the backoff', () => {
  it('waits 1 s doubling to 60 s, with the jitter on every wait, the first included', () => {
    for (const [random, first] of [
      [0, SECOND],
      [0.999, 800],
    ] as const) {
      const r = rig({ random: () => random });
      r.dialer.keepUp();
      r.pump();
      r.home = 'down';
      const dropped = Date.now();
      r.wire.drop();
      r.wait(5 * MINUTE);
      expect(r.dials[1]! - dropped).toBeCloseTo(first, -1);
      expectWaits(
        r.gaps(1),
        [2, 4, 8, 16, 32, 60, 60].map((s) => s * SECOND)
      );
    }
  });

  it('a connection up less than 5 minutes keeps the count; one up 5 minutes starts it again', () => {
    const r = rig({ random: () => 0 });
    r.dialer.keepUp();
    r.pump();
    r.home = 'down';
    r.wire.drop();
    r.wait(3 * SECOND + 100); // waits of 1 s and 2 s
    r.home = 'up';
    r.wait(4 * SECOND + 100); // the 4 s wait, then connected
    expect(r.dialer.connected).toBe(true);
    r.wait(MINUTE);
    r.home = 'down';
    let before = Date.now();
    r.wire.drop();
    r.wait(9 * SECOND);
    expect(r.dials.at(-1)! - before).toBe(8 * SECOND);

    r.home = 'up';
    r.wait(MINUTE);
    expect(r.dialer.connected).toBe(true);
    r.wait(5 * MINUTE);
    before = Date.now();
    r.wire.drop();
    r.wait(2 * SECOND);
    expect(r.dials.at(-1)! - before).toBe(SECOND);
  });

  it('a connection that never proves itself does not start the count again', () => {
    const r = rig({ random: () => 0 });
    r.home = 'mute';
    r.dialer.keepUp();
    r.wait(3 * MINUTE);
    // Each try waits out the handshake, then the next, longer, wait.
    expectWaits(
      r.gaps(),
      [1, 2, 4, 8].map((s) => s * SECOND),
      RELAY_HANDSHAKE_TIMEOUT_MS
    );
    expect(r.dialer.connected).toBe(false);
  });
});

describe('nothing the home or the network answers stops the dialing', () => {
  const answers: HomeMode[] = [401, 404, 503, 'forged', 'refused-version', 'mute', 'down'];
  for (const answer of answers) {
    it(`${answer}: it keeps dialing, and connects once the home is back`, () => {
      const r = rig();
      r.home = answer;
      r.dialer.keepUp();
      r.wait(5 * MINUTE);
      expect(r.dials.length).toBeGreaterThan(5);
      r.home = 'up';
      r.wait(2 * MINUTE);
      expect(r.dialer.connected).toBe(true);
    });
  }

  it('shutdown, unlink and pause (each a close) stop it mid-wait, and nothing dials after', () => {
    const r = rig();
    r.home = 'down';
    r.dialer.keepUp();
    r.wait(10 * SECOND);
    const dials = r.dials.length;
    r.dialer.close();
    r.wait(HOUR);
    expect(r.dials).toHaveLength(dials);
  });
});

describe('a refusal after the secret was sent', () => {
  it('is named by kind, told once per run, apart from "could not reach", and clears on a proved connection', () => {
    const r = rig();
    r.home = 401;
    r.dialer.keepUp();
    r.wait(2 * MINUTE);
    expect(r.dialer.homeProblem).toBe('unrecognised');
    r.home = 'forged';
    r.wait(2 * MINUTE);
    expect(r.dialer.homeProblem).toBe('unproved');
    r.home = 'down';
    r.wait(2 * MINUTE);
    expect(r.dialer.homeProblem).toBe('unreachable');
    expect(r.refusals).toEqual(['unrecognised', 'unproved']);
    r.home = 'up';
    r.wait(2 * MINUTE);
    expect(r.dialer.homeProblem).toBeNull();
    r.home = 401;
    r.wire.drop();
    r.wait(MINUTE);
    expect(r.refusals).toEqual(['unrecognised', 'unproved', 'unrecognised']);
  });

  it('a close or a fresh keepUp forgets the named failure, and a new run is told again', () => {
    const r = rig();
    r.home = 401;
    r.dialer.keepUp();
    r.wait(MINUTE);
    expect(r.dialer.homeProblem).toBe('unrecognised');
    r.dialer.close();
    expect(r.dialer.homeProblem).toBeNull();
    r.dialer.keepUp();
    r.wait(MINUTE);
    expect(r.refusals).toEqual(['unrecognised', 'unrecognised']);
    // A fresh keepUp while the home still refuses: forgotten, then told again.
    r.dialer.keepUp();
    expect(r.dialer.homeProblem).toBeNull();
    r.wait(MINUTE);
    expect(r.refusals).toEqual(['unrecognised', 'unrecognised', 'unrecognised']);
  });

  it('asks to re-key on each dial the home refused for its secret, saying which way', () => {
    const r = rig();
    r.home = 409;
    r.dialer.keepUp();
    r.wait(4 * SECOND);
    expect(r.dials.length).toBeGreaterThan(0);
    expect(r.rekeysAsked).toEqual(r.dials.map(() => 409));
    expect(r.dialer.homeProblem).toBe('unrecognised');
    const unknown = rig();
    unknown.home = 401;
    unknown.dialer.keepUp();
    unknown.wait(4 * SECOND);
    expect(unknown.rekeysAsked).toEqual(unknown.dials.map(() => 401));
    const missing = rig();
    missing.home = 404;
    missing.dialer.keepUp();
    missing.wait(4 * SECOND);
    expect(missing.dials.length).toBeGreaterThan(0);
    expect(missing.rekeysAsked).toEqual([]);
    for (const each of [r, unknown, missing]) each.dialer.close();
  });

  it('counts every dial the home’s address refused, for its home to hear of, and nothing else', () => {
    const r = rig();
    r.home = 401;
    r.dialer.keepUp();
    r.wait(4 * SECOND);
    expect(r.refusedDials.count).toBeGreaterThanOrEqual(2);
    expect(r.refusedDials.count).toBe(r.dials.length);
    const down = rig();
    down.home = 'down';
    down.dialer.keepUp();
    down.wait(4 * SECOND);
    expect(down.refusedDials.count).toBe(0);
    r.dialer.close();
    down.dialer.close();
  });

  it('a version refusal the home signed is named apart, and is no refusal of the secret', () => {
    const r = rig();
    r.home = 'refused-version';
    r.dialer.keepUp();
    r.wait(2 * MINUTE);
    expect(r.dialer.homeProblem).toBe('outdated');
    expect(r.refusals).toEqual([]);
  });

  it('a computer pin’s failed dial names nothing and records nothing, as before', () => {
    for (const answer of [401, 'forged', 'refused-version'] as const) {
      const r = rig({ role: 'computer' });
      r.home = answer;
      expect(r.dialer.onViewerOpen(LATER)).toBe('applied');
      r.wait(SECOND);
      expect(r.dials).toHaveLength(1);
      expect(r.dialer.homeProblem).toBeNull();
      expect(r.refusals).toEqual([]);
    }
  });

  it('a proved connection ends a run of refusals, even one past 24 hours', () => {
    // The first stretched wait starts just past 24 hours. Midpoint jitter lets it finish by 25.
    const r = rig({ random: () => 0.5 });
    r.home = 401;
    r.dialer.keepUp();
    r.wait(RELAY_REFUSED_STRETCH_AFTER_MS + HOUR);
    expect(Math.max(...r.gaps())).toBeGreaterThan(45 * MINUTE);
    r.home = 'up';
    r.wait(HOUR + MINUTE);
    expect(r.dialer.connected).toBe(true);
    r.home = 401;
    const from = r.dials.length;
    const dropped = Date.now();
    r.wire.drop();
    r.wait(10 * MINUTE);
    const gaps = [r.dials[from]! - dropped, ...r.gaps(from)];
    expect(gaps.length).toBeGreaterThan(5);
    expect(gaps.every((gap) => gap <= MINUTE + DELIVERY)).toBe(true);
  });

  it('shows on the relay’s status while linked, and never for a computer with no pin', () => {
    const r = rig();
    r.home = 401;
    r.dialer.keepUp();
    r.wait(MINUTE);
    const relay = { suggestedName: () => 'Build box' };
    const dial = { connected: () => false, homeProblem: () => r.dialer.homeProblem };
    expect(statusOf({ ...relay, dial, readPin: () => r.pin }).homeProblem).toBe('unrecognised');
    expect(statusOf({ ...relay, dial, readPin: () => null })).not.toHaveProperty('homeProblem');
  });

  it('after 24 hours of refusals waits about an hour; keepUp starts over at once', () => {
    const r = rig();
    r.home = 401;
    r.dialer.keepUp();
    r.wait(RELAY_REFUSED_STRETCH_AFTER_MS);
    expect(Math.max(...r.gaps())).toBeLessThanOrEqual(MINUTE + DELIVERY);
    const before = r.dials.length;
    r.wait(3 * HOUR);
    expectWaits(r.gaps(before), [RELAY_REFUSED_WAIT_MS, RELAY_REFUSED_WAIT_MS]);

    const dials = r.dials.length;
    r.dialer.keepUp();
    r.wait(2 * SECOND);
    expect(r.dials.length).toBeGreaterThanOrEqual(dials + 2);
    expect(r.gaps(dials).every((gap) => gap <= SECOND + DELIVERY)).toBe(true);
  });

  it('a connection that opens but never proves itself is no break in the refusals; a failure to reach the home is', () => {
    const r = rig();
    // Each try opens a socket, then the welcome fails the pinned key.
    r.home = 'forged';
    r.dialer.keepUp();
    r.wait(RELAY_REFUSED_STRETCH_AFTER_MS + 2 * HOUR);
    expect(Math.max(...r.gaps())).toBeGreaterThan(45 * MINUTE);
    r.home = 'down';
    r.wait(2 * HOUR);
    const from = r.dials.length - 5;
    expect(r.gaps(from).every((gap) => gap <= MINUTE + DELIVERY)).toBe(true);
  });
});
