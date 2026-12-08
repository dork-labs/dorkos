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

/** Where a data update stopped, and the server's own words for why. */
export interface DataUpdateFailure {
  /** The step that was running, 1-based, or `null` before the first one. */
  step: number | null;
  /** How many steps the update has, or `null` before the server said. */
  total: number | null;
  /** The raw error, never reworded. */
  error: string;
}

/** One change in the data update's progress. */
export type DataUpdateEvent =
  | { kind: 'started'; total: number | null }
  | { kind: 'step'; step: number; total: number }
  | { kind: 'finished' }
  | { kind: 'failed'; failure: DataUpdateFailure };

/**
 * A start that failed during a data update. The update runs in one
 * transaction, so the data is as it was; what the person needs is the step and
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

/**
 * Tell every listener about a change. Called by the supervisor only.
 *
 * @param event - What changed.
 */
export function reportDataUpdate(event: DataUpdateEvent): void {
  if (event.kind === 'started') running = true;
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

/** Is a data update under way right now (started, not yet finished or failed)? */
export function isDataUpdateRunning(): boolean {
  return running;
}
