/**
 * The lease of each run on another computer, as the home counts it (spec
 * `space-computer-contract` §6.5; step W15). Security signed this rule.
 *
 * - **On the home's steady clock, in memory.** A remote run's lease ends one
 *   full length (the copy's life plus the
 *   silence timeout) after the moment the home sent its start or the status
 *   that renewed it arrived. No wall-clock time is compared with the clock
 *   now, so a clock that jumps on either side moves no lease.
 * - **Its owner** is the computer's boot, `host:<hostId>:<bootId>`
 *   (`remoteRunOwner`), written on the run when it moves to `starting`.
 *   `lease_until` is never relied on for a remote run.
 * - **After the home restarts**, every remote run it finds live is to be
 *   counted a full length from the home's boot, whatever was saved; the home's
 *   boot recovery skips runs a computer owns (`selectForeignExpired`).
 *
 * What ends a lapsed run (`lost_contact`) is the lost-contact pass, which
 * reads {@link RemoteLeases.holds}.
 *
 * @module services/runs/remote-runs/remote-lease
 */
import { RULES_COPY_MAX_LIFE_MS } from '@dorkos/shared/wire/rules';

/** How long the home waits without hearing from a computer before it counts it away (§4.5). */
const REMOTE_SILENCE_MS = 90_000;

/** One remote run's lease: the copy's life plus the silence timeout. */
const REMOTE_RUN_LEASE_MS = RULES_COPY_MAX_LIFE_MS + REMOTE_SILENCE_MS;

/** Every remote run's lease, on one steady clock. */
export class RemoteLeases {
  private readonly ends = new Map<string, number>();

  /**
   * Count leases on a steady clock.
   *
   * @param steady - The home's steady clock; `performance.now` by default.
   */
  constructor(private readonly steady: () => number = () => performance.now()) {}

  /**
   * Lease a run whose start is being sent, from now.
   *
   * @param runId - The run.
   */
  lease(runId: string): void {
    this.ends.set(runId, this.steady() + REMOTE_RUN_LEASE_MS);
  }

  /**
   * Renew the leases a status names, from when it arrived. A run this home
   * holds no lease for is not given one.
   *
   * @param runIds - The runs the status listed as held.
   * @param arrivedAt - When the status arrived, on the steady clock; now by default.
   */
  renew(runIds: readonly string[], arrivedAt: number = this.steady()): void {
    for (const runId of runIds) {
      if (this.ends.has(runId)) this.ends.set(runId, arrivedAt + REMOTE_RUN_LEASE_MS);
    }
  }

  /**
   * Whether the run's lease still holds now.
   *
   * @param runId - The run.
   */
  holds(runId: string): boolean {
    const end = this.ends.get(runId);
    return end !== undefined && this.steady() < end;
  }

  /**
   * The run ended or went back in line: it holds no lease.
   *
   * @param runId - The run.
   */
  drop(runId: string): void {
    this.ends.delete(runId);
  }
}

/** This home's leases of remote runs: the status handler renews them, the hand-over takes them. */
export const remoteRunLeases = new RemoteLeases();
