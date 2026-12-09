/**
 * What DorkOS owes a chat when it ends the chat's background work itself
 * (DOR-3844), connected at startup to the runtimes' hook
 * (`runtimes/shared/background/background-endings.ts`):
 *
 * - the one-time `background_stopped` note to its next turn, with the reason
 *   (`background-stopped.ts`), so the agent does not wait on work that will
 *   never report. Owed once the outcome is known, before the line is settled;
 * - the saved line the chat shows (`chat-messages/stops/background-stop-record.ts`),
 *   keyed once per chat and ending so it survives a restart and is written once;
 * - for the four-hour ceiling, one wake, so that next turn comes
 *   (`runs/effects/background-wake.ts`, handed in by startup). Asked for after
 *   the note is owed, so the woken turn takes it.
 *
 * @module services/session/turn-cutoff/background-ended
 */
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { noteBackgroundStopped } from './background-stopped.js';

/**
 * The reporter startup connects: owe the note, save the line, then wake.
 *
 * @param saveLine - Saves the chat's line, when the store is wired.
 * @param wake - Wakes the chat for an ending that owes it a turn (`backgroundEndedWake`).
 */
export function backgroundEndingReport(
  saveLine?: (ending: BackgroundEnding) => Promise<void>,
  wake?: (ending: BackgroundEnding) => Promise<boolean>
) {
  return (ending: BackgroundEnding): Promise<void> | void => {
    if (ending.outcome !== 'pending' && ending.jobs > 0) {
      noteBackgroundStopped(ending.sessionId, {
        answer: ending.outcome,
        at: ending.at,
        reason: ending.reason,
        jobs: ending.jobs,
      });
    }
    const saved = saveLine?.(ending);
    if (!wake) return saved;
    return Promise.all([saved, wake(ending)]).then(() => undefined);
  };
}

/**
 * The reporter startup connects for a Stop that ended its own turn's background
 * jobs (DOR-3285): the same one-time note, saying the stopped turn took them.
 *
 * @returns The reporter.
 */
export function turnWorkStoppedReport(): (stopped: {
  sessionId: string;
  jobs: number;
  at: number;
}) => void {
  return ({ sessionId, jobs, at }) =>
    noteBackgroundStopped(sessionId, { answer: 'ended', at, jobs, cause: 'turn-stop' });
}
