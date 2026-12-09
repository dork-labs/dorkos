/**
 * What happens to a session's timers when its warm process ends (DOR-2717,
 * DOR-3755).
 *
 * A timer the agent set (CronCreate, ScheduleWakeup, /loop) lives inside its
 * Claude Code process, so it ends with it, and the next process has none until
 * its own first Stop hook says otherwise. When DorkOS's own upkeep is what
 * ended the process (a slot reclaimed for another chat, the four-hour ceiling,
 * a record sweep), nothing runs the chat again until its next turn, so a timer
 * due in between never fires. Claude Code's own resume notice covers a
 * past-due ScheduleWakeup but not a one-shot CronCreate, so the agent's next
 * turn is told here, through its own one-time note
 * (`session/turn-cutoff/timers-stopped.ts`).
 *
 * Every other ending says nothing:
 *
 * - a server shutdown is answered at the next boot, which wakes the chat
 *   because the background-work record holds timers too
 *   (`background-work-ledger.ts`);
 * - a crash is not DorkOS ending the process, and its recovery may relaunch it
 *   before the timer is due;
 * - a `stop` (a person's pause, a credits unlink) ended the work on purpose;
 * - a `replace` relaunches the process for a turn that runs at once.
 *
 * A pause or a relaunch can still drop a one-shot timer that is not due yet,
 * with no note, and that is accepted: the pause meant to stop the agent's work,
 * and the relaunched turn runs straight away, and Claude Code's resume can set
 * a session timer that is not yet due up again there.
 *
 * A note, not a wake: a wake would relaunch a `/loop` chat for ever. Background
 * jobs the same ending took do wake the chat once (`runs/effects/background-wake.ts`).
 *
 * The same ending owes the chat a line when it took background jobs with it
 * (DOR-3844, {@link reportWorkEnded}): the pump saves which ending it was (the
 * ceiling, a slot reclaim, a pause, a credits unlink) and what was running, and
 * reports it `pending` before the close and settled once the process is gone.
 *
 * @module services/runtimes/claude-code/sessions/dispatch/session-timers
 */
import type { PumpState, PumpTeardownReason, PumpWorkEnding } from '../session-pump-contract.js';
import type { AgentSession } from '../../agent-types.js';
import { noteTimersStopped } from '../../../../session/turn-cutoff/timers-stopped.js';
import { reportBackgroundEnded } from '../../../shared/background/background-endings.js';

/** The states a pump reaches when its process has ended. */
const PROCESS_ENDED: ReadonlySet<PumpState> = new Set(['cold', 'reaped', 'crashed']);

/**
 * On a move that ends the process, forget its timers, and owe the agent a note
 * when DorkOS's upkeep ended it with timers still pending. Any other move does
 * nothing.
 *
 * @param key - The session's resolved key
 * @param session - The session whose timers were counted at its last turn end
 * @param to - The state the pump just moved into
 * @param reason - Why the pump was torn down, for a `cold` move
 * @param now - When it moved, as epoch ms
 */
export function endSessionTimers(
  key: string,
  session: Pick<AgentSession, 'pendingTimers'>,
  to: PumpState,
  reason: PumpTeardownReason | undefined,
  now: number = Date.now()
): void {
  if (!PROCESS_ENDED.has(to)) return;
  const pending = session.pendingTimers ?? 0;
  session.pendingTimers = undefined;
  if (pending === 0) return;
  // A reap is always DorkOS's upkeep (the idle timer or the warm ceiling), and
  // so is a record sweep.
  if (to === 'reaped' || (to === 'cold' && reason === 'sweep')) {
    noteTimersStopped(key, { timers: pending, at: now });
  }
}

/**
 * The pump's `onWorkEnded`: report background work DorkOS ended with the
 * process, under the key its timers note uses, so the next turn takes both.
 *
 * @param key - The session's resolved key
 */
export function reportWorkEnded(key: string) {
  return (ending: PumpWorkEnding): void => reportBackgroundEnded({ sessionId: key, ...ending });
}
