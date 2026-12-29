/**
 * A remote turn's end, and its background copy (spec `space-computer-contract`
 * §5.6, background items 1 to 5; step W17, G13). When a run's `ended` fact
 * comes from the very boot that holds it, the home signs the run's copy again
 * in the `background` phase, naming the items the run registered while it ran
 * (the home's own record; nothing in the fact names one), at the run's level
 * and marks as they stood when the turn ended (marks raised during it
 * included), or drops it when none were registered or the turn was asked to stop. A fact from an earlier
 * boot, or one for a run whose copy this process does not hold (it restarted
 * since), signs nothing: that copy ends with its life. Each copy signed or
 * dropped is written to the audit log.
 *
 * @module startup/computers/remote-turn-end
 */
import { logger } from '../../lib/logger.js';
import type {
  BackgroundCopyEvent,
  HomeRules,
  RulesChannel,
} from '../../services/core/hub-relay/rules-copy/home-rules.js';
import type { RemoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';
import type { RemoteFactCaller } from '../../services/runs/remote-runs/remote-facts.js';
import type { StoredMarks } from '../../services/runs/remote-runs/run-bounds.js';
import type { TurnRun } from '../../services/runs/run-store.js';

/** What a remote turn's end reads and sends through. */
export interface RemoteTurnEndDeps {
  readonly home: Pick<HomeRules, 'endTurn' | 'views'>;
  readonly kept: Pick<RemoteRunRules, 'addMarks'>;
  /** The computer's live connection, by its record, or `null` while it is away. */
  channelOf(hostRef: string): RulesChannel | null;
  /** The boot the computer's latest status names, by its record. */
  bootOf(hostRef: string): string | null;
  /** The items the run registered while it ran that nobody stopped. */
  itemsOf(runId: string): string[];
  /** The marks the run's row carries now. */
  marksOf(runId: string): StoredMarks | undefined;
}

/**
 * The turn-end step the remote facts call.
 *
 * @param deps - The home's copies, the kept rules and the run's records.
 */
export function remoteTurnEnd(deps: RemoteTurnEndDeps) {
  return (run: TurnRun, caller: RemoteFactCaller): void => {
    const view = deps.home.views.live(run.id);
    const channel = deps.channelOf(caller.hostId);
    if (!view || view.run.phase !== 'turn' || channel === null) return;
    // Only the boot that holds the run now: an earlier boot's work died with it.
    const items = deps.bootOf(caller.hostId) === caller.bootId ? deps.itemsOf(run.id) : [];
    const marks = deps.marksOf(run.id);
    if (marks && (marks.outsider || marks.teammate)) deps.kept.addMarks(run.id, marks);
    // DorkOS refuses a stopped run's background calls (`run-of-call.ts`), so its copy ends too.
    const stopped = (run.endingDetail.stopRequests ?? []).length > 0;
    void deps.home
      .endTurn(channel, view.run, { backgroundWorkIds: items, stopped })
      .catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not end a remote turn’s rules', {
          error: (error as Error).name,
        });
      });
  };
}

/**
 * One audit row for a background copy signed or ended.
 *
 * @param event - What happened to it.
 */
export function recordBackgroundCopy(event: BackgroundCopyEvent): void {
  const signed = event.kind === 'signed';
  recordAudit({
    action: signed ? 'hub.relay.rules.background_signed' : 'hub.relay.rules.background_dropped',
    operation: signed ? 'create' : 'remove',
    outcome: 'ok',
    target: { type: 'run', id: event.runId, containerId: event.computerId },
    summary: signed
      ? 'Background work on another computer may go on after its turn'
      : 'Background work on another computer may no longer go on',
    reason: signed
      ? [
          `items ${event.backgroundWorkIds.join(', ')}`,
          `deadline in ${Math.round(event.deadlineMs / 1_000)} s`,
          `level ${JSON.stringify(event.rules?.level ?? null)}`,
          `marks ${JSON.stringify(event.rules?.marks ?? null)}`,
        ].join('; ')
      : event.why,
  });
}

let installed: ((run: TurnRun, caller: RemoteFactCaller) => void) | null = null;

/**
 * Install this home's turn-end step. Startup calls it once on a home; `null` withdraws it.
 *
 * @param step - What {@link remoteTurnEnd} made.
 */
export function installRemoteTurnEnd(step: typeof installed): void {
  installed = step;
}

/**
 * A remote turn ended: the step installed, if any.
 *
 * @param run - The run, as its `ended` fact left it.
 * @param caller - The computer and boot the fact came from.
 */
export function remoteTurnEnded(run: TurnRun, caller: RemoteFactCaller): void {
  installed?.(run, caller);
}
