/**
 * One quiet system line for a wake, failure streak or recovery (DOR-4078, DOR-4073).
 * Never sends a chat message, starts a turn or asks an agent to act.
 * @module services/tasks/notices/schedule-notices
 */
import { Cron } from 'croner';
import { streakCountsFrom } from '../history/schedule-health.js';
import type { Task, TaskRun } from '@dorkos/shared/types';
import type { RoomEntryBody } from '@dorkos/shared/room-schemas';
import {
  isSleptDuringRunError,
  scheduleClockTime,
  scheduleFailureClause,
  scheduleFailureTitle,
  scheduleNextClause,
  scheduleNoticeName,
} from '@dorkos/shared/schedule-notice-copy';
import type { TaskStore } from '../task-store.js';
import { STALE_SKIP_REASON } from '../timing/occurrence.js';
import { failureReasonOf } from '../history/schedule-health.js';

/** The app-copy cap a room line keeps to (`writing-app-copy`). */
const MAX_LINE_WORDS = 15;

/** Only the quiet room writer, a current store and the person's timezone are needed. */
export interface ScheduleNoticeDeps {
  store: TaskStore;
  post: (task: Task, body: RoomEntryBody) => void;
  timezone: () => string | null;
}

/** Schedule history owns streak state, including across restarts. */
export class ScheduleNotices {
  constructor(private readonly deps: ScheduleNoticeDeps) {}

  /** Attach to both write paths, including relay-side terminal writes. */
  observe(): void {
    this.deps.store.runNotices.scheduled = (run) => this.missed(run);
    this.deps.store.runNotices.terminal = (run) => this.finished(run);
  }

  private time(instant: Date): string {
    return scheduleClockTime(instant, this.deps.timezone());
  }

  private next(task: Task, label: 'run' | 'try'): string {
    if (!task.enabled || task.status !== 'active' || !task.cron) return '';
    try {
      const next = new Cron(task.cron, {
        paused: true,
        timezone: task.timezone ?? undefined,
      }).nextRun();
      return next ? ` ${scheduleNextClause(label, this.time(next))}` : '';
    } catch {
      return '';
    }
  }

  private missed(run: TaskRun): void {
    const stale = run.status === 'skipped' && run.error === STALE_SKIP_REASON;
    const count = (run.missedTicks ?? 0) + (stale ? 1 : 0);
    const task = this.deps.store.getTask(run.scheduleId);
    if (!task?.cron || !run.scheduledFor || count === 0) return;
    const latest = new Date(run.scheduledFor);
    const job = new Cron(task.cron, { paused: true, timezone: task.timezone ?? undefined });
    const shown = Math.min(count, 1000);
    const previous = job.previousRuns(shown, latest);
    const last = stale ? latest : previous[0];
    const first = stale ? (count === 1 ? latest : previous[shown - 2]) : previous[shown - 1];
    if (!first || !last) return;
    const when =
      count === 1
        ? this.time(last)
        : `${count >= 1000 ? '1000+' : count} runs (${this.time(first)}–${this.time(last)})`;
    this.deps.post(task, {
      text: `${scheduleNoticeName(task)} missed ${when}, likely because this computer was asleep.${this.next(task, 'run')}`,
      notice: 'schedule_missed',
    });
  }

  private finished(run: TaskRun): void {
    // A refused run posts no line: the agent or the person is told once instead
    // (`refused-schedule-teller.ts`, DOR-4545).
    if (run.status !== 'failed' && run.status !== 'completed') return;
    // A run the computer's sleep broke says nothing about the schedule, and is
    // tried again on wake: it neither counts toward a streak nor ends one, as
    // in `schedule-health.ts` (DOR-3286).
    const told = (r: TaskRun) => !isSleptDuringRunError(r.error);
    if (!told(run)) return;
    const task = this.deps.store.getTask(run.scheduleId);
    if (!task) return;
    // A callback can run after a later row was written. Bound this snapshot to
    // this occurrence so a burst cannot turn the first failure into the second.
    const history = this.deps.store
      .listRuns({ taskId: task.id, limit: 1000 })
      .filter(
        (r) => r.id <= run.id && (r.status === 'failed' || r.status === 'completed') && told(r)
      )
      .sort((a, b) => b.id.localeCompare(a.id));
    const older = history.filter((r) => r.id !== run.id);
    // Only runs since the schedule last changed count, the same rule as the
    // Needs you card (DOR-4127), so the room line and the card agree.
    const from = streakCountsFrom(task.updatedAt);
    const streak = (rows: TaskRun[]) => {
      const recent = rows.filter((r) => Date.parse(r.startedAt ?? r.createdAt) >= from);
      const completed = recent.findIndex((r) => r.status === 'completed');
      return completed < 0 ? recent.length : completed;
    };
    if (run.status === 'completed') {
      const recoveredAt = run.finishedAt ?? run.startedAt;
      // An older overlapping run completing must not claim recovery while
      // the schedule's newest runs are still failing.
      if (
        recoveredAt &&
        this.deps.store.runHistory()(task.id).health.state === 'ok' &&
        streak(older) >= 2
      )
        this.deps.post(task, {
          text: `${scheduleNoticeName(task)} ran again at ${this.time(new Date(recoveredAt))}.`,
        });
      return;
    }
    if (streak(history) !== 2) return;
    const reason = failureReasonOf({
      ...run,
      startedAt: run.startedAt ?? run.createdAt,
      error: run.error ?? null,
      outcome: run.outcome ?? null,
      refusedTools: run.refusedTools ? JSON.stringify(run.refusedTools) : null,
    });
    const line = `${scheduleFailureTitle(task, false)}: ${scheduleFailureClause(reason)}.`;
    const withNext = `${line}${this.next(task, 'try')}`;
    // A room line stays within fifteen words. A longer cause beside a two-word
    // name can leave no room for the next try, which the Needs you card and
    // the Schedules row still say.
    this.deps.post(task, {
      text: withNext.split(/\s+/).length <= MAX_LINE_WORDS ? withNext : line,
      notice: 'schedule_failed',
      scheduleRun: { scheduleId: task.id, runId: run.id },
    });
  }
}
