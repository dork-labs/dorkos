/**
 * A failed turn's one line for its run (spec `turns-survive-restarts`
 * §3.4.1, T17b): what the runtime said went wrong, cut to the length the run
 * record keeps. The space side reads it from the run, never from a projector.
 *
 * @module services/session/turn-port/failure-line
 */
import { RUN_FAILURE_MAX_CHARS } from '@dorkos/shared/turn-port';

/**
 * The line a failed run keeps, or `undefined` when the runtime said nothing.
 *
 * @param error - The error as the projector held it, or the runtime's words.
 */
export function failureLine(
  error: { message: string } | string | null | undefined
): string | undefined {
  const text = (typeof error === 'string' ? error : error?.message)?.trim();
  if (!text) return undefined;
  return text.length > RUN_FAILURE_MAX_CHARS
    ? `${text.slice(0, RUN_FAILURE_MAX_CHARS - 1)}…`
    : text;
}
