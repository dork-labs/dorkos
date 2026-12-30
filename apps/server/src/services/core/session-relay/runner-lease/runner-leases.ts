/**
 * An agent computer's runner leases (spec `space-computer-contract` §9, step
 * W18): which agents this computer may run now, by its own clock.
 *
 * - **Granted by the home only.** {@link RunnerLeases.apply} takes the renewals
 *   a status answer carried, and is called only from that answer's path, under
 *   `runner.lease`. Nothing a run, a copy or a request says grants a lease.
 * - **Counted from the send.** A renewal lasts its `lifeMs` from the moment
 *   this computer sent the status it answers, never from the answer's arrival,
 *   so a late answer shortens a lease and never lengthens it. An answer that
 *   arrives after that end grants nothing.
 * - **The lapse ends the agent here at once.** When a lease's end passes (a
 *   timer, and a check on every use), or the machine is seen to have slept, or
 *   its clock cannot be read, or the home or the pin changes ({@link RunnerLeases.clear}), each listener of
 *   {@link RunnerLeases.onLapse} is told in the same tick: the computer drops
 *   every copy of that agent and ends its runs.
 * - **Given up on a remove** ({@link RunnerLeases.release}) only when this
 *   computer holds no copy of the agent; a remove never stops a run. A status
 *   sent before that grants the agent nothing, however late its answer comes.
 *
 * In memory only: a restarted computer holds no lease until its home grants one.
 *
 * @module services/core/session-relay/runner-lease/runner-leases
 */
import {
  RUNNER_LEASE_FEATURE,
  RUNNER_LEASE_MAX_AGENTS,
  RUNNER_LEASE_MAX_LIFE_MS,
  type ComputerStatusLeases,
  type RunnerLeaseEndReason,
  type RunnerLeaseGrant,
} from '@dorkos/shared/wire/status';
import { leaseClock, type LeaseClock } from './lease-clock.js';
import { LeaseEnds } from './lease-ends.js';

/** The feature this computer names in its `hello` for the runner lease. */
const LEASE_FEATURES = [RUNNER_LEASE_FEATURE] as const;

/**
 * The longest the lapse timer sleeps. Timers stop while the machine is
 * suspended, so one set for the whole lease would fire late after a wake.
 */
const LAPSE_CHECK_MS = 1_000;

/** Why a lease ended here: this computer's own reasons, which its home is told, or the home's. */
export type LeaseEnd = RunnerLeaseEndReason | 'released' | 'cleared';

/** What the leases read. */
export interface RunnerLeasesDeps {
  /** The clock; this process's lease clock by default. */
  clock?: LeaseClock;
  /** Run `fn` after `ms`; `setTimeout` by default. Returns a way to cancel it. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

/** This computer's runner leases. */
export class RunnerLeases {
  /** The work stopped at a lease's end that the home has not heard of yet. */
  readonly stopped = new LeaseEnds();
  private readonly ends = new Map<string, number>();
  private readonly listeners = new Set<(agentId: string, why: LeaseEnd) => void>();
  private readonly clock: LeaseClock;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private cancelTimer: (() => void) | null = null;
  /** When each agent's lease was last given up; kept as long as a grant can last. */
  private readonly releasedAt = new Map<string, number>();
  /** When a sleep, or an unreadable clock, was last seen: a status sent before it grants nothing. */
  private sleptAt = Number.NEGATIVE_INFINITY;
  /** The home last read; `undefined` before the first read. */
  private home: string | null | undefined = undefined;

  /**
   * Hold the clock the leases are counted on.
   *
   * @param deps - See {@link RunnerLeasesDeps}.
   */
  constructor(deps: RunnerLeasesDeps = {}) {
    this.clock = deps.clock ?? leaseClock();
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        (timer as { unref?: () => void }).unref?.();
        return () => clearTimeout(timer);
      });
    this.clock.onSuspend((at, why) => {
      this.sleptAt = at;
      this.endAll(why);
    });
  }

  /** The features it serves: `runner.lease`. */
  features(): readonly string[] {
    return LEASE_FEATURES;
  }

  /** Now, on the clock the leases are counted on: what a status's send is stamped with. */
  now(): number {
    return this.clock.now();
  }

  /**
   * Take the renewals one status answer carried.
   *
   * @param grants - The answer's `leases`.
   * @param sentAt - When this computer sent the status it answers, on {@link RunnerLeases.now}.
   * @returns Whether it granted an agent that held no lease before.
   */
  apply(grants: readonly RunnerLeaseGrant[], sentAt: number): boolean {
    const now = this.now();
    this.sweep(now);
    // With no clock to count it on, a grant would end at the next reading and be asked for again.
    if (!this.clock.readable() || sentAt < this.sleptAt) return false;
    let fresh = false;
    for (const { agentId, lifeMs } of grants) {
      const endsAt = sentAt + lifeMs;
      if (endsAt <= now) continue;
      const released = this.releasedAt.get(agentId);
      if (released !== undefined && sentAt <= released) continue;
      const held = this.ends.get(agentId);
      if (held === undefined) {
        if (this.ends.size >= RUNNER_LEASE_MAX_AGENTS) continue;
        fresh = true;
      }
      this.ends.set(agentId, Math.max(held ?? endsAt, endsAt));
    }
    this.arm(now);
    return fresh;
  }

  /**
   * Whether this computer holds the agent's lease now.
   *
   * @param agentId - The agent.
   */
  holds(agentId: string): boolean {
    this.sweep(this.now());
    return this.ends.has(agentId);
  }

  /** The leases held now, and the work stopped at a lease's end since the last, for the status. */
  held(): ComputerStatusLeases {
    this.sweep(this.now());
    const ended = this.stopped.untold();
    return {
      held: [...this.ends.keys()].slice(0, RUNNER_LEASE_MAX_AGENTS),
      more: false,
      ...(ended.length > 0 ? { ended } : {}),
    };
  }

  /**
   * Give up one agent's lease (a remove, when no copy of it is held here).
   *
   * @param agentId - The agent.
   */
  release(agentId: string): void {
    this.releasedAt.set(agentId, this.now());
    if (this.ends.delete(agentId)) this.told(agentId, 'released');
  }

  /** End every lease: the pin was removed or rewritten, or names another home. */
  clear(): void {
    this.stopped.forget();
    this.endAll('cleared');
  }

  /**
   * The home this computer is linked to now, as one key (its origin, its key
   * and this computer's id on it), or `null` with no pin to dial: a change, or
   * none, ends every lease (C12). The first key read is taken as is.
   *
   * @param home - The pinned home's key, or `null`.
   */
  homeIs(home: string | null): void {
    if (home !== this.home && (this.home !== undefined || home === null)) this.clear();
    this.home = home;
  }

  /**
   * Be told, in the tick it happens, of each lease that ends here.
   *
   * @param listener - Called with the agent and why.
   * @returns Stop listening.
   */
  onLapse(listener: (agentId: string, why: LeaseEnd) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private endAll(why: LeaseEnd): void {
    const agents = [...this.ends.keys()];
    this.ends.clear();
    for (const agentId of agents) this.told(agentId, why);
  }

  /** End each lease whose end has passed. */
  private sweep(now: number): void {
    for (const [agentId, endsAt] of [...this.ends]) {
      if (endsAt > now) continue;
      this.ends.delete(agentId);
      this.told(agentId, 'lapsed');
    }
    for (const [agentId, at] of [...this.releasedAt]) {
      if (now - at > RUNNER_LEASE_MAX_LIFE_MS) this.releasedAt.delete(agentId);
    }
  }

  /** Wake at the soonest end, or within a second, so a lapse is acted on with nobody asking. */
  private arm(now: number): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (this.ends.size === 0) return;
    const soonest = Math.min(...this.ends.values());
    this.cancelTimer = this.schedule(
      () => {
        this.cancelTimer = null;
        const at = this.now();
        this.sweep(at);
        this.arm(at);
      },
      Math.min(LAPSE_CHECK_MS, Math.max(0, soonest - now))
    );
  }

  private told(agentId: string, why: LeaseEnd): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(agentId, why);
      } catch {
        // One listener's failure never keeps the others from ending the agent.
      }
    }
  }
}
