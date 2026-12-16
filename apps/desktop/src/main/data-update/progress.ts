/**
 * What the shell knows about the server's data update right now, and who wants
 * to hear about it.
 *
 * The supervisor (`watch.ts`, inside `startServer`) reports; the start-up
 * window (`boot.ts`) and the quit question (`confirm-quit.ts`) listen. A leaf
 * module, so neither side imports the other.
 *
 * @module main/data-update/progress
 */

import type { DataUpdateMigration, StartKind } from '../../shared/data-update-page';

/**
 * Why an update stopped, which picks the failed screen's notice: the server
 * reported an error or died (`error`), it went quiet for too long (`stalled`),
 * or it ran past the overall cap (`too-long`).
 */
export type DataUpdateCause = 'error' | 'stalled' | 'too-long';

/** Where a start stopped, and the server's own words for why. */
export interface DataUpdateFailure {
  /** The kind of start: a data update, a new install's setup, or neither. */
  kind: StartKind;
  /** Why it stopped. */
  cause: DataUpdateCause;
  /** The step that was running, 1-based, or `null` before the first one. */
  step: number | null;
  /** How many steps the update has, or `null` before the server said. */
  total: number | null;
  /** The raw error, never reworded. */
  error: string;
  /**
   * Whether the data was already updated: the stop came in step 3 or 4, the
   * server's boot after its migrations committed. Before that, nothing changed.
   */
  changed: boolean;
  /** The migration it stopped in, when the server said; for Copy details only. */
  migration?: DataUpdateMigration;
}

/** One change in the data update's progress. */
export type DataUpdateEvent =
  /** `firstBoot`: a new install's first start, shown as "Starting DorkOS" if slow. */
  | { kind: 'started'; total: number | null; firstBoot: boolean }
  | { kind: 'step'; step: number; total: number }
  /** The data is updated (steps 1 and 2 are over); the server's start goes on. */
  | { kind: 'updated' }
  | { kind: 'finished' }
  | { kind: 'failed'; failure: DataUpdateFailure }
  /** A start with no data update reached step 3 or 4. */
  | { kind: 'boot-step'; step: number }
  /**
   * A start with no data update failed. Its error stays the start's own (the
   * generic box reports it); this is for a start-up window already open.
   */
  | { kind: 'start-failed'; failure: DataUpdateFailure };

/**
 * A start that failed during a data update. The migrations run in one
 * transaction, so a stop before they commit leaves the data as it was (and one
 * after says so, {@link DataUpdateFailure.changed}); what the person needs is the step and
 * the server's words, on the update's own screen rather than the generic
 * "DorkOS couldn't start" box.
 */
export class DataUpdateFailedError extends Error {
  /** Where it stopped, and why. */
  readonly failure: DataUpdateFailure;

  /**
   * Wrap a data update's failure.
   *
   * @param failure - See {@link DataUpdateFailure}; its `error` becomes the message.
   */
  constructor(failure: DataUpdateFailure) {
    super(failure.error);
    this.name = 'DataUpdateFailedError';
    this.failure = failure;
  }
}

const listeners = new Set<(event: DataUpdateEvent) => void>();
let running = false;
let updated = false;
// A new install's first start: nothing to lose, so a quit asks nothing.
let settingUp = false;

/**
 * Tell every listener about a change. Called by the supervisor only.
 *
 * @param event - What changed.
 */
export function reportDataUpdate(event: DataUpdateEvent): void {
  if (event.kind === 'started') [running, updated, settingUp] = [true, false, event.firstBoot];
  if (event.kind === 'updated') updated = true;
  if (event.kind === 'finished' || event.kind === 'failed') running = false;
  for (const listener of [...listeners]) listener(event);
}

/**
 * Hear every change from now on.
 *
 * @param listener - Called with each {@link DataUpdateEvent}.
 * @returns A function that stops listening.
 */
export function onDataUpdate(listener: (event: DataUpdateEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Is a data update under way right now (started, not yet finished or failed)?
 * Its last two steps are the server's own start, after the data is updated.
 */
export function isDataUpdateRunning(): boolean {
  return running;
}

/**
 * Is the data itself still being updated (steps 1 and 2)? Only then does a
 * quit make the update start over next time. Never on a new install's first
 * start, which has no data to lose.
 */
export function isDataStillUpdating(): boolean {
  return running && !updated && !settingUp;
}
