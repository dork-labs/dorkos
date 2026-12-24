/**
 * Every window's line for a live run on another computer stays true (spec
 * `space-computer-contract` §5.2, `isLive`; step W17): a run's chat is
 * announced again whenever what the home knows of it changes, live or not
 * heard from, so "Waiting to hear from <computer>" shows while its computer
 * redials and goes once it is back. Checked on each status a computer
 * reports, and every 30 seconds, which is how an absence shows.
 *
 * @module startup/computers/remote-liveness
 */
import type { RunStore } from '../../services/runs/run-store.js';
import { remoteRunLiveness } from '../../services/runs/remote-runs/remote-run-face.js';
import { isRemoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';

/** Announces a remote run's chat when what the home knows of it changes. */
export class RemoteLivenessLines {
  private readonly last = new Map<string, string>();

  /**
   * Watch the run record's remote runs.
   *
   * @param runs - The run record, when installed.
   */
  constructor(
    private readonly runs: () => Pick<RunStore, 'liveRuns' | 'get' | 'noteChatChanged'> | undefined
  ) {}

  /** Look again: announce each remote run's chat whose answer changed. */
  check(): void {
    const store = this.runs();
    if (!store) return;
    const live = store.liveRuns().filter((run) => isRemoteRunOwner(run.ownerEpoch));
    const seen = new Set<string>();
    for (const run of live) {
      seen.add(run.id);
      const now = remoteRunLiveness(store, run.id) ?? 'live';
      const before = this.last.get(run.id);
      this.last.set(run.id, now);
      if (before !== undefined && before !== now) store.noteChatChanged(run.sessionId);
      if (before === undefined && now === 'unknown') store.noteChatChanged(run.sessionId);
    }
    for (const runId of this.last.keys()) if (!seen.has(runId)) this.last.delete(runId);
  }
}
