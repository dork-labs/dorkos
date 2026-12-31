/**
 * The marks a scheduled run starts with: those of another agent that wrote its task
 * (`cross-agent.ts`, DOR-3938), and the outsider mark when the task said it reads outside text
 * (`core/turn-power/declared-readers.ts`, DOR-3969).
 *
 * The relay's task payload carries no marks, so a run that starts with any of them runs in this
 * process instead, where the marks always reach the turn.
 *
 * @module services/tasks/approvals/run-marks
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { Task } from '@dorkos/shared/types';
import {
  carryWorkWords,
  noteFlaggedStart,
  noteWorkWriter,
  taskReadsOutsideText,
  workWordsKept,
} from '../../core/turn-power/declared-readers.js';
import {
  creatorMarked,
  refusalTurnMarks,
  withCreatorMarks,
  type WriterSource,
} from './cross-agent.js';

/**
 * Whether a run of this task must start with marks, so it runs in this process rather than over
 * the relay.
 *
 * @param store - The task store.
 * @param task - The task about to run.
 */
export function runMarked(store: WriterSource, task: Pick<Task, 'id' | 'flaggedOrigin'>): boolean {
  // A schedule a marked turn once made runs here too, where its start is noted (fewer asks §7.1).
  // So does one whose writers' saved records name anything, for its chat's own record.
  return (
    creatorMarked(store, task) ||
    taskReadsOutsideText(task.id) ||
    task.flaggedOrigin === true ||
    workWordsKept('schedule', task.id)
  );
}

/**
 * Keep, with a schedule, where the words of the agent chat that just made or edited it came from
 * (`mark-record/work-words.ts`), for the record of each chat it runs in.
 *
 * @param id - The schedule.
 * @param sessionId - The writing chat, from the verified caller, or `null` when unknown.
 */
export function noteScheduleWriter(id: string, sessionId: string | null): void {
  noteWorkWriter('schedule', id, sessionId);
}

/**
 * A run's send settings with every mark it starts with: its writer's (`withCreatorMarks`), and
 * the outsider mark for a task that reads outside text. The two only ever add the same mark, so
 * one never clears the other.
 *
 * @param store - The task store.
 * @param task - The task about to run.
 * @param settings - The run's resolved settings.
 * @param sessionId - The chat the run starts in. A schedule a marked turn once made or edited
 *   starts there as no plain start, so the "Outside text" switch never lets its reads through.
 */
export function withRunMarks<T extends object>(
  store: WriterSource,
  task: Pick<Task, 'id' | 'flaggedOrigin'>,
  settings: T,
  sessionId?: string
): T & Pick<MessageOpts, 'carriedMarks' | 'permissionCeiling'> {
  if (sessionId !== undefined) noteScheduleStart(task, sessionId);
  const marked = withCreatorMarks(store, task, settings);
  if (!taskReadsOutsideText(task.id)) return marked;
  return { ...marked, carriedMarks: { ...marked.carriedMarks, outsider: true } };
}

/**
 * Note the chat a schedule's words open: its record takes where they came from, and it is no plain
 * start when a marked turn ever made or edited the schedule. That note is kept in memory, so it is
 * made again when a restart reads a refused schedule's words back.
 *
 * @param task - The schedule.
 * @param sessionId - The chat the turn opens.
 */
export function noteScheduleStart(
  task: Pick<Task, 'id' | 'flaggedOrigin'>,
  sessionId: string
): void {
  carryWorkWords('schedule', task.id, sessionId);
  if (task.flaggedOrigin === true) noteFlaggedStart(sessionId);
}

/**
 * The marks the turn about a refused schedule starts with (`refusalTurnMarks`, DOR-4545), noting
 * its chat as no plain start when a marked turn ever made or edited the schedule, as its runs are.
 *
 * @param store - The task store.
 * @param task - The schedule.
 * @param run - The refused run's row, or `undefined` once it is pruned.
 * @param sessionId - The chat the turn opens.
 */
export function notedRefusalMarks(
  store: WriterSource,
  task: Pick<Task, 'id' | 'originMarks' | 'flaggedOrigin'>,
  run: { creatorMarks: string | null } | undefined,
  sessionId: string
): Pick<MessageOpts, 'carriedMarks' | 'permissionCeiling'> {
  noteScheduleStart(task, sessionId);
  return refusalTurnMarks(store, task, run);
}
