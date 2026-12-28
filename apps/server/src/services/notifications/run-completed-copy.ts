/**
 * What a finished scheduled run's notification says, and who it reaches out
 * to — the `run.completed` registry entry's wording, kept beside it rather than
 * inside it so the registry stays one table.
 *
 * @module services/notifications/run-completed-copy
 */
import type { NotificationActionDTO } from '@dorkos/shared/notification-schemas';
import type { RunCompletionStatus } from './notification-registry.js';

/** What a `run.completed` notification is told: a scheduled run reached a terminal status. */
export interface RunCompletedPayload {
  runId: string;
  taskId: string;
  taskName: string;
  agentId?: string;
  status: RunCompletionStatus;
  /** How much a `needs_attention` run got done (DOR-3123); absent otherwise. */
  outcome?: 'partial' | 'nothing_done';
  /** The tools a `needs_attention` run was refused, as a person reads them. */
  refusedTools?: string[];
  /** The run was held because its file changed: approving the file is the fix. */
  fileChanged?: true;
  /**
   * Set on the one notice a failing streak gets (DOR-3123): the schedule
   * stays quiet until a run completes and a later one fails again.
   */
  oncePerStreak?: true;
  /** How long it took, already written, e.g. `2m 14s`. */
  duration?: string;
  /** The first line of output or error. */
  detail?: string;
  /** The sentence an out-of-app channel says. Preserves the wording DOR-240 shipped. */
  channelMessage: string;
}

/** Refusals open the schedule; other outcomes retain their run details. */
export function runCompletedLocation(p: RunCompletedPayload) {
  return p.status === 'needs_attention'
    ? { subjectType: 'task' as const, subjectId: p.taskId, agentId: p.agentId }
    : { subjectId: p.runId, agentId: p.agentId };
}

/**
 * The row's title names a refused command or tool. Other failures retain
 * their existing title.
 *
 * @param p - The run's payload.
 */
export function runCompletedTitle(p: RunCompletedPayload): string {
  if (p.status === 'needs_attention') {
    const tools = p.refusedTools ?? [];
    return tools.includes('Bash')
      ? `${p.taskName} had a command refused`
      : `${p.taskName} was refused ${tools[0] ?? 'a tool'}`;
  }
  return p.status === 'completed' ? `${p.taskName} finished` : `${p.taskName} needs attention`;
}

/** The one fix a failing schedule's notice offers: its own settings, never a raise. */
export const OPEN_TO_FIX_LINE = 'Open the schedule to fix it.';

/** What the one notice of a failing streak promises (DOR-3123). */
export const ONCE_PER_STREAK_LINE = 'No more notices until it runs cleanly and fails again.';

/** How long an error is quoted before it is cut. */
const MAX_ERROR_CHARS = 60;

/** The prefix an expired sign-in's stored line carries (`run-outcome`). */
const SIGN_IN_PREFIX = 'Sign in again:';

/**
 * An error cut to what fits on a row, at a word where it can.
 *
 * @param message - The error's first line.
 */
function shortError(message: string): string {
  const text = message.replace(/[.\s]+$/, '');
  if (text.length <= MAX_ERROR_CHARS) return text;
  const cut = text.slice(0, MAX_ERROR_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${space > MAX_ERROR_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * End a sentence with a full stop, unless it already ends in one, an ellipsis,
 * "!" or "?" — so a cut error never reads "…." (DOR-3123).
 *
 * @param text - The sentence.
 */
function asSentence(text: string): string {
  return /[.…!?]$/.test(text) ? text : `${text}.`;
}

/** A tool name (`WebFetch`, `gmail: search`) plain enough to repeat; any other is "that tool". */
const PLAIN_TOOL = /^[A-Za-z0-9_.-]{1,64}(: [A-Za-z0-9_.-]{1,64})?$/;

/**
 * The one thing that fixes a refused run, naming the tool (DOR-4545). DorkOS
 * keeps the name of a refused tool, never the command, so a command stays one.
 * The task comes first, and the mode is for review: never a raise (SF-18).
 *
 * @param p - What was refused, and whether the run was held for a changed file.
 */
export function refusalFix(p: Pick<RunCompletedPayload, 'refusedTools' | 'fileChanged'>): string {
  if (p.fileChanged) return 'Its file changed. Open the schedule and approve the file.';
  const tools = p.refusedTools ?? [];
  const [first] = tools;
  let tool = 'that tool';
  if (tools.includes('Bash')) tool = 'that command';
  else if (first && PLAIN_TOOL.test(first)) tool = first;
  return `Open the schedule. Change its task so it skips ${tool}, or review its mode.`;
}

/**
 * The recorded reason, without guessing from an editable schedule mode.
 *
 * @param p - A failing run's payload.
 */
export function runFailureReason(p: RunCompletedPayload): string {
  if (p.status === 'needs_attention') {
    // The persisted run retains tool names, not the runtime's reasonType, so
    // this names the fix and never a cause.
    return refusalFix(p);
  }
  const message = p.detail?.trim();
  if (message?.startsWith(SIGN_IN_PREFIX))
    return 'Its sign-in expired. Sign in again, then run it.';
  return message ? asSentence(`Didn’t finish: ${shortError(message)}`) : 'Didn’t finish.';
}

/**
 * The row's body.
 *
 * A failing run says why, in the row's own words, points at the schedule as
 * the one place to fix it — never at raising its level (spec
 * `schedules-failing` SF-18) — and, on the notice that opens a failing streak,
 * says no more will follow. A completed run says how long it took and what it
 * said.
 *
 * @param p - The run's payload.
 */
export function runCompletedBody(p: RunCompletedPayload): string | undefined {
  if (p.status !== 'completed') {
    return [
      runFailureReason(p),
      p.status === 'needs_attention' ? null : OPEN_TO_FIX_LINE,
      p.oncePerStreak ? ONCE_PER_STREAK_LINE : null,
    ]
      .filter(Boolean)
      .join(' ');
  }
  const timing = p.duration ? `Done in ${p.duration}.` : undefined;
  return [timing, p.detail].filter(Boolean).join(' ') || undefined;
}

/**
 * Whether the notification reaches a phone or chat on its own.
 *
 * Failures always reach out; successes only where the operator asked for them
 * (DOR-240's policy, moved from the notifier to the declaration). A run that
 * needs attention reaches out too (DOR-2101, DOR-3123): it is the outcome a
 * person cannot notice for themselves, because the task looks like it ran. It
 * stays bearable because a failing streak raises one notice, not one per run
 * (`notifyRunCompleted`).
 *
 * @param p - The run's payload.
 */
export function runCompletedRelay(p: RunCompletedPayload): 'opt-in' | 'always' {
  return p.status === 'completed' ? 'opt-in' : 'always';
}

/**
 * A failing run's one fix: its schedule's settings, never a raise (DOR-3123,
 * spec `schedules-failing` SF-18). The inbox row draws it beside the row.
 */
const OPEN_SCHEDULE_ACTION: NotificationActionDTO[] = [
  { id: 'open-schedule', label: 'Open schedule', style: 'primary' },
];

/**
 * What the person can do about the notice: open the schedule, on a failing run.
 *
 * @param p - The run's payload.
 */
export function runCompletedActions(p: RunCompletedPayload): NotificationActionDTO[] {
  return p.status === 'completed' ? [] : OPEN_SCHEDULE_ACTION;
}

/**
 * Which of the Schedules row's marks the notice draws: a padlock for a refusal,
 * a cross for a run that did not finish, none for a success (DOR-3123).
 *
 * @param p - The run's payload.
 */
export function runCompletedMark(p: RunCompletedPayload): 'refused' | 'failed' | undefined {
  if (p.status === 'needs_attention') return 'refused';
  return p.status === 'failed' ? 'failed' : undefined;
}

/** The `run.completed` registry entry's wording, action and reach, in one piece. */
export const RUN_COMPLETED_COPY = {
  locate: runCompletedLocation,
  title: runCompletedTitle,
  body: runCompletedBody,
  actions: runCompletedActions,
  relay: runCompletedRelay,
} as const;
