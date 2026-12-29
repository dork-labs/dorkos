/**
 * The rules copies of remote runs after the home restarts (spec
 * `space-computer-contract` §5.6, §6.5; step W17, proofs D12 and D16). The
 * home keeps its view of each copy in memory, so a restart forgets them; the
 * computer's copy would end with its life and its turn with it.
 *
 * On each status a computer reports, every run that status holds which is
 * still live here, owned by that very boot, and has no rules this process
 * keeps, gets a new copy built from its row: its kept bound, its marks (raises
 * included) and the agent's level read now, whichever holds tighter. Until
 * that read is done the run is held to the strictest level; a run whose bound
 * was never kept gets no copy at all. A run the status holds that has already
 * ended here gets `rules.drop`, and so does one asked to stop or pause, since
 * the drop its stop owed went with the last process: a background copy is never signed again after
 * a restart, and ends within its life.
 *
 * @module startup/computers/remote-rules-restore
 */
import { hostRefOf } from '@dorkos/shared/space-computers';
import { logger } from '../../lib/logger.js';
import type {
  HomeRules,
  RulesChannel,
} from '../../services/core/hub-relay/rules-copy/home-rules.js';
import type {
  RemoteRunInputs,
  RemoteRunRules,
} from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import type { RunStore } from '../../services/runs/run-store.js';
import type { RunBounds, StoredMarks } from '../../services/runs/remote-runs/run-bounds.js';
import { isOwnedBy } from '../../services/runs/wire-receipts/remote-owner.js';

/** What the restore reads and sends through. */
export interface RulesRestoreDeps {
  readonly runs: Pick<RunStore, 'get'>;
  readonly kept: Pick<RemoteRunRules, 'keeps' | 'keep' | 'readLevel'>;
  readonly home: Pick<HomeRules, 'putRules' | 'dropRules' | 'views'>;
  /** The computer's live connection, or `null` while it is away. */
  channel(computerId: string): RulesChannel | null;
  /** The computer's latest applied status. */
  latest(computerId: string): Pick<ComputerStatusRuns, 'bootId' | 'held'> | null;
  /** The computer record a channel names, or `null`. */
  hostOfChannel(computerId: string): string | null;
  /** What holds a run, as its row keeps it, or `undefined` when it was never kept. */
  boundsOf(runId: string): { bounds: RunBounds; marks: StoredMarks } | undefined;
}

const LIVE: ReadonlySet<string> = new Set(['starting', 'started', 'running']);

/** Builds copies again after a restart; one build at a time per run. */
export class RemoteRulesRestore {
  private readonly building = new Set<string>();

  /**
   * Build the restore over its sources.
   *
   * @param deps - The run record, the kept rules, the home's copies and the computers.
   */
  constructor(private readonly deps: RulesRestoreDeps) {}

  /**
   * A status from a computer was applied: give each run it holds that this
   * process keeps no copy of what the rules above say.
   *
   * @param computerId - The computer's channel id.
   */
  async statusApplied(computerId: string): Promise<void> {
    const { deps } = this;
    const latest = deps.latest(computerId);
    const channel = deps.channel(computerId);
    const record = deps.hostOfChannel(computerId);
    if (!latest || !channel || record === null) return;
    const hostId = hostRefOf(record);
    for (const { runId } of latest.held) {
      if (this.building.has(runId) || deps.kept.keeps(runId) || deps.home.views.live(runId))
        continue;
      const run = deps.runs.get(runId);
      if (!run || !isOwnedBy(run.ownerEpoch, hostId, latest.bootId)) continue;
      this.building.add(runId);
      try {
        const stopped = (run.endingDetail.stopRequests ?? []).length > 0;
        if (stopped || !LIVE.has(run.status)) await deps.home.dropRules(channel, runId);
        else await this.signAgain(channel, run);
      } catch (error) {
        logger.warn('[SpaceComputers] could not give a remote run its rules again', {
          error: (error as Error).name,
        });
      } finally {
        this.building.delete(runId);
      }
    }
  }

  /** Build a live run's copy from its row, then sign and send it. */
  private async signAgain(
    channel: RulesChannel,
    run: { id: string; sessionId: string; agentId: string | null }
  ): Promise<void> {
    const kept = this.deps.boundsOf(run.id);
    // Never signed from the agent's level alone: no kept bound, no copy.
    if (!kept || run.agentId === null) return;
    const inputs: RemoteRunInputs = {
      computerId: channel.computerId,
      sessionId: run.sessionId,
      agentId: run.agentId,
      ...(kept.bounds.permissionCeiling
        ? { permissionCeiling: kept.bounds.permissionCeiling }
        : {}),
      ...(kept.bounds.sendMode ? { sendMode: kept.bounds.sendMode } : {}),
      ...(kept.marks.outsider || kept.marks.teammate ? { marks: kept.marks } : {}),
      ...(kept.bounds.unattended ? { unattended: true } : {}),
    };
    this.deps.kept.keep(run.id, inputs);
    await this.deps.kept.readLevel(run.id);
    await this.deps.home.putRules(channel, {
      computerId: channel.computerId,
      agentId: run.agentId,
      runId: run.id,
      sessionId: run.sessionId,
      phase: 'turn',
    });
  }
}
