/**
 * The home's view of each runner lease it granted (spec
 * `space-computer-contract` §6.5 and §9, step W18): which computer may still be
 * running which agent, as far as this home can know.
 *
 * - **On the home's steady clock, in memory.** A grant's view ends its life
 *   plus the silence timeout after the status it answers arrived. The computer
 *   counts the same life from when it sent that status, so its lease always
 *   ends first. No wall-clock time is compared, so a clock that jumps on
 *   either side moves nothing.
 * - **One boot at a time.** A lease is granted to the boot of the computer
 *   that asked. A new boot of the same computer gets the agent's lease only
 *   once the view of the older boot's has ended.
 * - **After the home restarts** ({@link HomeRunnerLeases.ensureAfterBoot}),
 *   every lease that was out is counted one full length from the home's boot,
 *   whatever time was saved. Such a view never ends early.
 *
 * What to grant, and to whom, is decided in `services/space-computers`
 * (`lease-grants.ts`), which owns the placements.
 *
 * @module services/core/hub-relay/runner-lease/home-runner-leases
 */
import { RUNNER_LEASE_MAX_LIFE_MS } from '@dorkos/shared/wire/status';
import { HUB_RELAY_SILENCE_TIMEOUT_MS } from '../computer-connection.js';

/**
 * How long the home counts one grant: its life, and the silence timeout.
 *
 * @internal Exported for testing.
 */
export const RUNNER_LEASE_VIEW_MS = RUNNER_LEASE_MAX_LIFE_MS + HUB_RELAY_SILENCE_TIMEOUT_MS;

/** One lease as the home counts it. */
interface LeaseView {
  /** When the home's view ends, on its steady clock. */
  readonly endsAt: number;
  /** The boot it was granted to; `null` when a restart lost it. */
  readonly bootId: string | null;
  /** Counted from the home's restart: no grant of this process stands behind it. */
  readonly restored: boolean;
}

/** Every runner lease this home has out, by computer record and agent. */
export class HomeRunnerLeases {
  private readonly views = new Map<string, LeaseView>();

  /**
   * Count leases on a steady clock.
   *
   * @param steady - The home's steady clock; `performance.now` by default.
   * @param bootAt - When this process started, on that clock; its origin by default.
   */
  constructor(
    private readonly steady: () => number = () => performance.now(),
    private readonly bootAt = 0
  ) {}

  /**
   * Whether a boot of a computer may be granted the agent's lease now: no
   * other boot's lease is still out in the home's view.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   * @param bootId - The boot that asks.
   */
  mayGrant(hostId: string, agentId: string, bootId: string): boolean {
    const view = this.live(hostId, agentId);
    return view === null || view.bootId === bootId;
  }

  /**
   * Grant or renew an agent's lease for the status that arrived now.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   * @param bootId - The boot the status named.
   * @returns How long it lasts, for the answer, or `null` when it may not be granted.
   */
  grant(hostId: string, agentId: string, bootId: string): number | null {
    if (!this.mayGrant(hostId, agentId, bootId)) return null;
    this.views.set(keyOf(hostId, agentId), {
      endsAt: this.steady() + RUNNER_LEASE_VIEW_MS,
      bootId,
      restored: false,
    });
    return RUNNER_LEASE_MAX_LIFE_MS;
  }

  /**
   * The home-restart rule: a lease that may have been out when the home
   * stopped is counted one full length from its boot. A lease granted since
   * keeps its view.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   * @param bootId - The boot it was last granted to, or `null` when unknown.
   */
  ensureAfterBoot(hostId: string, agentId: string, bootId: string | null): void {
    const key = keyOf(hostId, agentId);
    if (this.views.has(key)) return;
    this.views.set(key, { endsAt: this.bootAt + RUNNER_LEASE_VIEW_MS, bootId, restored: true });
  }

  /**
   * Whether the computer may still be running the agent, as far as the home knows.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   */
  out(hostId: string, agentId: string): boolean {
    return this.live(hostId, agentId) !== null;
  }

  /**
   * Whether this process granted the agent's lease to exactly this boot, and
   * it is still out: the only boot whose word about the lease counts.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   * @param bootId - The boot.
   */
  grantedTo(hostId: string, agentId: string, bootId: string): boolean {
    const view = this.live(hostId, agentId);
    return view !== null && !view.restored && view.bootId === bootId;
  }

  /**
   * How long the computer's own lease can still last, in whole milliseconds:
   * the home's view without the silence timeout. Nothing signed for the agent
   * there may live longer. 0 for a lease only a restart stands behind.
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   */
  leftMs(hostId: string, agentId: string): number {
    const view = this.live(hostId, agentId);
    if (view === null || view.restored) return 0;
    return Math.max(0, Math.floor(view.endsAt - HUB_RELAY_SILENCE_TIMEOUT_MS - this.steady()));
  }

  /**
   * Forget a lease the computer gave up. The caller checked that the boot it
   * was granted to said so ({@link HomeRunnerLeases.grantedTo}).
   *
   * @param hostId - The computer's record.
   * @param agentId - The agent.
   */
  end(hostId: string, agentId: string): void {
    this.views.delete(keyOf(hostId, agentId));
  }

  private live(hostId: string, agentId: string): LeaseView | null {
    const key = keyOf(hostId, agentId);
    const view = this.views.get(key);
    if (!view) return null;
    if (this.steady() < view.endsAt) return view;
    this.views.delete(key);
    return null;
  }
}

/** A computer record's id is a ULID, so the pair reads one way only. */
const keyOf = (hostId: string, agentId: string): string => `${hostId}:${agentId}`;

/** This home's runner leases. */
export const homeRunnerLeases = new HomeRunnerLeases();
