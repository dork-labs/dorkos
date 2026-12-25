/**
 * The clock an agent computer counts its runner leases on (spec
 * `space-computer-contract` §9, step W18; Security's C3).
 *
 * A lease must never outlive its length because the machine slept. A steady
 * clock that stops while the machine is suspended would do exactly that, and
 * the wall clock jumps. So:
 *
 * - **On Linux** the clock is the boot-time clock (`/proc/uptime`, which the
 *   kernel counts through a suspend and which no wall-clock change moves). A
 *   reading that fails lapses every lease, since it could hide a sleep.
 * - **Elsewhere** it is the steady clock, watched: when the wall clock has run
 *   ahead of the steady clock by more than {@link SUSPEND_SLACK_MS} since the
 *   last reading, the machine is taken to have slept, and the holder is told
 *   (`onSuspend`), which lapses every lease. That fails closed: a forward
 *   wall-clock jump of that size lapses the leases early too (spec ruling R18).
 *
 * Every source is injected, so a test can sleep the machine without sleeping.
 *
 * @module services/core/session-relay/runner-lease/lease-clock
 */
import { readFileSync } from 'node:fs';

/** How far the wall clock may run ahead of the steady clock before it reads as a sleep. */
export const SUSPEND_SLACK_MS = 2_000;

/** How often the clock is read while leases are held, so a sleep is seen soon after the wake. */
const WATCH_MS = 1_000;

/** Where a lease clock reads time. */
export interface LeaseClockSources {
  /** A boot-time clock that counts a suspend, in ms, or `null` where there is none. */
  boot: () => number | null;
  /** The steady clock, in ms. */
  steady: () => number;
  /** The wall clock, in ms; only compared with itself, to see a sleep. */
  wall: () => number;
}

/** The clock leases are counted on. */
export interface LeaseClock {
  /** Now, in ms, on a clock that counts a suspend. */
  now(): number;
  /**
   * Be told when the machine is seen to have slept, or when a clock that
   * counts a suspend by itself cannot be read.
   *
   * @param listener - Called with the time of the reading that saw it, on {@link LeaseClock.now}.
   * @returns Stop listening.
   */
  onSuspend(listener: (at: number) => void): () => void;
}

/** Linux's boot-time clock: seconds since boot, suspend included, read from `/proc/uptime`. */
function procUptimeMs(): number | null {
  try {
    const seconds = Number.parseFloat(readFileSync('/proc/uptime', 'utf8').split(' ')[0] ?? '');
    return Number.isFinite(seconds) ? seconds * 1_000 : null;
  } catch {
    return null;
  }
}

/** This process's sources: the boot-time clock on Linux only. */
export const LIVE_LEASE_CLOCK_SOURCES: LeaseClockSources = {
  boot: process.platform === 'linux' ? procUptimeMs : () => null,
  steady: () => performance.now(),
  wall: () => Date.now(),
};

/**
 * A lease clock over its sources.
 *
 * @param sources - Where it reads time; this process's by default.
 * @param watch - Whether a timer reads the clock between uses (production does).
 */
export function leaseClock(
  sources: LeaseClockSources = LIVE_LEASE_CLOCK_SOURCES,
  watch = true
): LeaseClock {
  const listeners = new Set<(at: number) => void>();
  const countsSuspend = sources.boot() !== null;
  let lastSteady = sources.steady();
  let lastWall = sources.wall();
  let lastBoot = sources.boot() ?? 0;
  const tell = (at: number): void => {
    for (const listener of [...listeners]) listener(at);
  };
  const read = (): number => {
    if (countsSuspend) {
      const boot = sources.boot();
      // A boot clock that cannot be read could hide a sleep: end every lease.
      if (boot === null) tell(lastBoot);
      else lastBoot = boot;
      return lastBoot;
    }
    const steady = sources.steady();
    const wall = sources.wall();
    const slept = wall - lastWall - (steady - lastSteady) > SUSPEND_SLACK_MS;
    lastSteady = steady;
    lastWall = wall;
    if (slept) tell(steady);
    return steady;
  };
  if (watch && !countsSuspend) {
    const timer = setInterval(read, WATCH_MS);
    (timer as { unref?: () => void }).unref?.();
  }
  return {
    now: read,
    onSuspend(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
