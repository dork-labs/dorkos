/**
 * The latest report each agent computer's live connection sent (spec
 * `space-computer-contract` §5.9, step W7, DOR-5288), each applied once.
 *
 * A status names its boot and carries the computer's call id, a ULID the
 * computer makes in increasing order. Per computer and boot the home keeps the
 * id it last applied; a status with that id again (a repeat after a drop) or
 * an older one changes nothing here. A new boot starts afresh.
 *
 * @module services/core/hub-relay/computer-status/computer-reports
 */
import type { ComputerStatusLeases, ComputerStatusRuns } from '@dorkos/shared/wire/status';

/** What a report holds: everything the status carried but its boot key, which is never kept. */
export type ComputerReportRuns = Omit<ComputerStatusRuns, 'bootKey'>;

/** One computer's latest applied report. */
export interface ComputerReport {
  /** The boot it came from. */
  readonly bootId: string;
  /** The call id it came with: the newest applied for this boot. */
  readonly statusId: string;
  /** What it reported. */
  readonly runs: ComputerReportRuns;
  /** The runner leases it says it holds (W18); none when it named none. */
  readonly leasesHeld: ReadonlySet<string>;
}

/** Every agent computer's latest report, as this home holds them. */
export class ComputerReports {
  private readonly reports = new Map<string, ComputerReport>();

  /**
   * Apply a status once.
   *
   * @param computerId - The computer.
   * @param statusId - The status call's id.
   * @param runs - What it reported.
   * @param leases - The runner leases it named, under `runner.lease`.
   * @returns Whether it was applied: `false` for a repeat or an older one.
   */
  apply(
    computerId: string,
    statusId: string,
    runs: ComputerReportRuns,
    leases?: ComputerStatusLeases
  ): boolean {
    const last = this.reports.get(computerId);
    if (last && last.bootId === runs.bootId && statusId <= last.statusId) return false;
    this.reports.set(computerId, {
      bootId: runs.bootId,
      statusId,
      runs,
      leasesHeld: new Set(leases?.held),
    });
    return true;
  }

  /**
   * The computer's latest applied report, or `null` before its first.
   *
   * Its readers: the forwarding runtimes, made from the runtimes a computer
   * names (W8); admission's waits and the remote start (W15); `isLive`, the
   * status handler and the decide step (W17). Until they land, nothing in
   * production reads it.
   *
   * @param computerId - The computer.
   */
  latest(computerId: string): ComputerReport | null {
    return this.reports.get(computerId) ?? null;
  }
}
