/**
 * The TaskStore run-terminal hook's consumers, and the listener that composes
 * them (DOR-403, DOR-240, DOR-1573).
 *
 * The hook is the single seam that fires exactly once per non-terminal →
 * terminal transition, for BOTH scheduler-side writes and the relay-delivered
 * writes the receiver makes through `updateRun(...)`. `setOnRunTerminal` holds a
 * single listener, so the three consumers are composed here into one and wired
 * in `index.ts` via {@link createRunTerminalListener}.
 *
 * @module services/tasks/run-terminal-broadcaster
 */
import { wakeAgent } from '../heartbeats/event-wakes.js';
import { logger } from '../../lib/logger.js';
import type { TaskRun } from '@dorkos/shared/types';
import { eventFanOut } from '../core/event-fan-out.js';
import type { RunTerminalListener } from './task-store.js';
import type { ActivityService } from '../record/activity/activity-service.js';
import { notifyRunCompleted } from '../notifications/emitters/run-completed.js';
import { emitTerminalRunActivity } from './run-activity.js';
import { followLateRunOutput, type LateRunOutputDeps } from './session/late-run-output.js';
import { reportScheduleRunCompleted } from '../../lib/telemetry-events/product-events.js';

/**
 * Broadcast on `/api/events` that a run ended.
 *
 * `task_run_finished` for every run that ended on its own or was stopped, so
 * the Schedules list re-reads whether each schedule is failing: one run that
 * needs attention starts a failing streak, and one completed run clears it
 * (DOR-3123). `task_run_failed` too when the run did not do its job — `failed`
 * or `needs_attention`, the two statuses that make a schedule failing — which
 * the Pulse attention badge ticks on.
 *
 * Because the run-terminal hook fires exactly once per terminal transition and
 * never on an already-terminal re-write, neither can double-fire or fire on a
 * poll re-observation.
 *
 * @param run - The run as persisted at its terminal write.
 */
export function broadcastRunTerminal(run: TaskRun): void {
  eventFanOut.broadcast('task_run_finished', {
    runId: run.id,
    scheduleId: run.scheduleId,
    status: run.status,
  });
  if (run.status !== 'failed' && run.status !== 'needs_attention') return;
  eventFanOut.broadcast('task_run_failed', {
    runId: run.id,
    scheduleId: run.scheduleId,
    failedAt: run.finishedAt ?? new Date().toISOString(),
  });
}

/**
 * A schedule's failing streak, or `undefined` when there is no lookup or the
 * lookup throws. Never throws itself: the run-terminal listener runs every
 * consumer for a run, and one broken read must not skip the rest.
 *
 * @param streakOf - The lookup, when the caller wired one.
 * @param scheduleId - The schedule the run belongs to.
 */
function readStreak(
  streakOf: ((scheduleId: string) => number) | undefined,
  scheduleId: string
): number | undefined {
  if (!streakOf) return undefined;
  try {
    return streakOf(scheduleId);
  } catch (err) {
    logger.warn(`run-terminal: could not read the failing streak of ${scheduleId}`, err);
    return undefined;
  }
}

/** How long a run ran: its recorded duration, else the gap between its start and end. */
function runDurationMs(run: TaskRun): number | null {
  if (run.durationMs !== null) return run.durationMs;
  if (!run.startedAt || !run.finishedAt) return null;
  return Date.parse(run.finishedAt) - Date.parse(run.startedAt);
}

/**
 * Build the run-terminal listener that `index.ts` registers on the TaskStore.
 *
 * Composes the three consumers that ride the one terminal seam:
 *   1. {@link broadcastRunTerminal} — the Pulse "needs attention" badge ticks the
 *      instant a run fails, on every dispatch path.
 *   2. `notifyRunCompleted` — the inbox row for a completed or failed run, plus the chat
 *      ping when an integration can carry it.
 *   3. {@link emitTerminalRunActivity} — the live activity-feed event for a
 *      completed or failed run. This is the DOR-1573 addition: before it, a
 *      relay-delivered run reached the feed only on the next poll, because the
 *      relay path never called the activity emitter itself.
 *   4. {@link followLateRunOutput} — when the run's agent still holds
 *      background work, what it says in the turns it starts later is added to
 *      the run (DOR-2717). Only when `lateOutput` is given.
 *   5. The owning agent's heartbeat, woken for a failed run.
 *
 * A refused run (`needs_attention`) reaches neither 2 nor 5: who hears about it,
 * and when, is `notices/refused-schedule-teller.ts`'s (DOR-4545).
 *
 * @param activityService - The activity feed to emit terminal-run events to, or
 *   null when the feed is unavailable (the emit is then a no-op).
 * @param lateOutput - The store and runtime lookup the fourth consumer needs;
 *   omitted, a run's later turns reach its session but not its record.
 * @param streakOf - How many runs of a schedule have failed since its last good
 *   one (`failedStreakOf`); omitted, every failing run raises a notice.
 * @returns A listener that runs every terminal consumer for one run.
 */
export function createRunTerminalListener(
  activityService: ActivityService | null,
  lateOutput?: LateRunOutputDeps,
  streakOf?: (scheduleId: string) => number
): RunTerminalListener {
  return (run, task) => {
    broadcastRunTerminal(run);
    // How long the schedule has been failing, this run included, so a failing
    // streak raises one notice rather than one per run (DOR-3123). A lookup
    // that throws must not cost the consumers below, so it falls back to
    // "no streak known", which notifies every run, as before.
    // A refused run is told about by its own rule (`notices/refused-schedule-teller.ts`).
    if (run.status !== 'needs_attention') {
      void notifyRunCompleted(run, task, readStreak(streakOf, run.scheduleId));
    }
    emitTerminalRunActivity(activityService, task, run);
    // Anonymous usage (DOR-5002): how it ended and roughly how long it ran.
    reportScheduleRunCompleted(run.status, runDurationMs(run));
    if (lateOutput) followLateRunOutput(lateOutput, run);
    // A run of a schedule the agent owns that failed wakes its beat, once a day
    // per schedule (spec `heartbeats` §3.3). A refused one tells the agent itself.
    if (task?.agentId && run.status === 'failed') {
      wakeAgent(task.agentId, { type: 'run-failed', eventId: run.id, source: task.id });
    }
  };
}
