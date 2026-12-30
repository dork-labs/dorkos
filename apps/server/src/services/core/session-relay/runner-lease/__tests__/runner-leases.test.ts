/**
 * @vitest-environment node
 *
 * An agent computer's runner leases (spec `space-computer-contract` §9 and
 * L10, step W18; Security's C3): counted from the status's send on a clock
 * that counts a sleep, never moved by the wall clock, ended at once at the
 * lapse, and given up only when no copy is held.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leaseClock, SUSPEND_SLACK_MS, type LeaseClockSources } from '../lease-clock.js';
import { RunnerLeases, type LeaseEnd } from '../runner-leases.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YA02';
const LIFE = 300_000;

/** A machine whose clocks a test moves by hand. */
function machine(boot: boolean) {
  const t = { steady: 1_000, wall: 1_700_000_000_000, boot: 50_000, unreadable: false };
  const sources: LeaseClockSources = {
    boot: () => (boot && !t.unreadable ? t.boot : null),
    steady: () => t.steady,
    wall: () => t.wall,
  };
  // Timers run on the steady clock, as the process's do: they stop in a sleep.
  const timers: { at: number; fn: () => void }[] = [];
  const ended: [string, LeaseEnd][] = [];
  const leases = new RunnerLeases({
    clock: leaseClock(sources, false),
    schedule: (fn, ms) => {
      const timer = { at: t.steady + ms, fn };
      timers.push(timer);
      return () => timers.splice(timers.indexOf(timer), 1);
    },
  });
  leases.onLapse((agentId, why) => ended.push([agentId, why]));
  /** Time passes awake: every clock moves together. */
  const pass = (ms: number) => {
    t.steady += ms;
    t.wall += ms;
    t.boot += ms;
    for (const timer of [...timers]) {
      if (timer.at <= t.steady) {
        timers.splice(timers.indexOf(timer), 1);
        timer.fn();
      }
    }
  };
  return { t, leases, ended, pass };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RunnerLeases', () => {
  it('counts a lease from the status’s send, and lapses it at exactly its end (L10)', () => {
    const m = machine(true);
    const sentAt = m.leases.now();
    m.pass(2_000);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], sentAt)).toBe(true);
    m.pass(LIFE - 2_001);
    expect(m.leases.holds(AGENT)).toBe(true);
    m.pass(1);
    expect(m.leases.holds(AGENT)).toBe(false);
    expect(m.ended).toEqual([[AGENT, 'lapsed']]);
  });

  it('ends a lease with nobody asking, on its timer', () => {
    const m = machine(true);
    m.leases.apply([{ agentId: AGENT, lifeMs: 1_000 }], m.leases.now());
    m.pass(1_000);
    expect(m.ended).toEqual([[AGENT, 'lapsed']]);
  });

  it('grants nothing for an answer that arrives after its own end', () => {
    const m = machine(true);
    const sentAt = m.leases.now();
    m.pass(LIFE);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], sentAt)).toBe(false);
    expect(m.leases.holds(AGENT)).toBe(false);
  });

  it('never lets an older status’s answer push a lease past its own end', () => {
    const m = machine(true);
    const older = m.leases.now();
    m.pass(10_000);
    const newer = m.leases.now();
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], newer);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], older);
    m.pass(LIFE - 1);
    expect(m.leases.holds(AGENT)).toBe(true);
    m.pass(1);
    expect(m.leases.holds(AGENT)).toBe(false);
  });

  it('is made no longer by a wall clock set back (L10)', () => {
    const m = machine(true);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    m.t.wall -= 7_200_000;
    m.pass(LIFE - 1);
    expect(m.leases.holds(AGENT)).toBe(true);
    m.pass(1);
    expect(m.leases.holds(AGENT)).toBe(false);
  });

  it('counts a sleep on the boot-time clock, so the lease has lapsed at the wake (C3)', () => {
    const m = machine(true);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    // Asleep: the steady clock stops, the boot-time clock does not.
    m.t.boot += LIFE;
    m.t.wall += LIFE;
    expect(m.leases.holds(AGENT)).toBe(false);
  });

  it.each([
    ['the steady clock', false],
    ['the boot-time clock', true],
  ])('lapses every lease when the wall clock ran ahead of %s (C3, L10)', (_label, boot) => {
    const m = machine(boot);
    m.leases.apply(
      [
        { agentId: AGENT, lifeMs: LIFE },
        { agentId: OTHER, lifeMs: LIFE },
      ],
      m.leases.now()
    );
    // Stopped for a minute: the lease clock stood still while the wall clock ran.
    m.t.wall += 60_000;
    expect(m.leases.holds(AGENT)).toBe(false);
    expect(m.ended).toEqual([
      [AGENT, 'slept'],
      [OTHER, 'slept'],
    ]);
  });

  it('ends a lease that lapsed in a sleep within a second of the wake, with nobody asking (C3)', () => {
    const m = machine(true);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    m.t.boot += LIFE;
    m.t.wall += LIFE;
    m.pass(1_000);
    expect(m.ended).toEqual([[AGENT, 'lapsed']]);
  });

  it('grants nothing for the answer to a status sent before a sleep (C3)', () => {
    const m = machine(false);
    const sentAt = m.leases.now();
    m.t.wall += 600_000;
    m.pass(5);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], sentAt)).toBe(false);
    expect(m.leases.holds(AGENT)).toBe(false);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    expect(m.leases.holds(AGENT)).toBe(true);
  });

  it('ends every lease when the boot-time clock cannot be read (C3)', () => {
    const m = machine(true);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    m.t.unreadable = true;
    expect(m.leases.holds(AGENT)).toBe(false);
    expect(m.ended).toEqual([[AGENT, 'clock-unreadable']]);
  });

  it('grants nothing, and calls nothing new, while the boot-time clock cannot be read (C3)', () => {
    const m = machine(true);
    m.t.unreadable = true;
    const grant = [{ agentId: AGENT, lifeMs: LIFE }];
    expect(m.leases.apply(grant, m.leases.now())).toBe(false);
    expect(m.leases.holds(AGENT)).toBe(false);
    m.t.unreadable = false;
    expect(m.leases.apply(grant, m.leases.now())).toBe(true);
    expect(m.leases.holds(AGENT)).toBe(true);
  });

  it('takes a wall-clock step inside the slack as no sleep', () => {
    const m = machine(false);
    m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    m.t.wall += SUSPEND_SLACK_MS;
    expect(m.leases.holds(AGENT)).toBe(true);
    m.t.wall -= 3_600_000;
    expect(m.leases.holds(AGENT)).toBe(true);
  });

  it('gives a lease up on release, and every lease on clear (C12)', () => {
    const m = machine(true);
    m.leases.apply(
      [
        { agentId: AGENT, lifeMs: LIFE },
        { agentId: OTHER, lifeMs: LIFE },
      ],
      m.leases.now()
    );
    m.leases.release(AGENT);
    expect(m.leases.held()).toEqual({ held: [OTHER], more: false });
    m.leases.clear();
    expect(m.leases.held()).toEqual({ held: [], more: false });
    expect(m.ended).toEqual([
      [AGENT, 'released'],
      [OTHER, 'cleared'],
    ]);
  });

  it('grants nothing for a status sent before the lease was given up, and grants for one sent after', () => {
    const m = machine(true);
    const before = m.leases.now();
    m.pass(10);
    m.leases.release(AGENT);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], before)).toBe(false);
    expect(m.leases.holds(AGENT)).toBe(false);
    m.pass(1);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now())).toBe(true);
  });

  it('ends every lease when the pin names another home, or none (C12)', () => {
    const m = machine(true);
    const grant = () => m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now());
    m.leases.homeIs('home-a');
    grant();
    m.leases.homeIs('home-a');
    expect(m.leases.holds(AGENT)).toBe(true);
    m.leases.homeIs('home-b');
    expect(m.leases.holds(AGENT)).toBe(false);
    grant();
    m.leases.homeIs(null);
    expect(m.leases.holds(AGENT)).toBe(false);
    expect(m.ended).toEqual([
      [AGENT, 'cleared'],
      [AGENT, 'cleared'],
    ]);
  });

  it('says a grant is new only for an agent that held no lease', () => {
    const m = machine(true);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now())).toBe(true);
    expect(m.leases.apply([{ agentId: AGENT, lifeMs: LIFE }], m.leases.now())).toBe(false);
  });
});
