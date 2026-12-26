/**
 * How many refusal rows of one kind one computer may write (W12, Security's Should on G10; its
 * refused runs too, W17):
 * at most {@link REFUSAL_ROWS_PER_WINDOW} rows per {@link REFUSAL_WINDOW_MS} per computer.
 * Past that, a refusal writes no row of its own but is counted, and once that window has
 * passed one row says how many were not written one by one. A hostile computer can send
 * calls without end; the audit log grows by at most eleven rows a minute for it.
 *
 * Memory stays bounded: one entry per computer that was refused in a window not yet
 * passed, and an entry is dropped as soon as its window has passed.
 *
 * @module startup/wire-tools/refusal-limit
 */

/** The most refusal rows one computer writes in one window. */
const REFUSAL_ROWS_PER_WINDOW = 10;

/** One window, in milliseconds. */
const REFUSAL_WINDOW_MS = 60_000;

/** What one refusal may write. */
interface RefusalTake {
  /** Whether this refusal writes its own row. */
  readonly record: boolean;
  /** Computers whose passed window left refusals unwritten, with how many. */
  readonly summaries: readonly { readonly hostId: string; readonly suppressed: number }[];
}

/** Counts refusals per computer, per window. */
export interface RefusalLimiter {
  /** Count one refusal from `hostId` now, and say what it may write. */
  take(hostId: string): RefusalTake;
}

interface Window {
  readonly start: number;
  rows: number;
  suppressed: number;
}

/**
 * Build a limiter over a clock.
 *
 * @param now - The clock, in milliseconds; the wall clock by default.
 */
export function createRefusalLimiter(now: () => number = Date.now): RefusalLimiter {
  const windows = new Map<string, Window>();
  return {
    take(hostId) {
      const at = now();
      const summaries: { hostId: string; suppressed: number }[] = [];
      for (const [host, window] of windows) {
        if (at - window.start < REFUSAL_WINDOW_MS) continue;
        windows.delete(host);
        if (window.suppressed > 0) summaries.push({ hostId: host, suppressed: window.suppressed });
      }
      const window = windows.get(hostId);
      if (!window) {
        windows.set(hostId, { start: at, rows: 1, suppressed: 0 });
        return { record: true, summaries };
      }
      if (window.rows < REFUSAL_ROWS_PER_WINDOW) {
        window.rows += 1;
        return { record: true, summaries };
      }
      window.suppressed += 1;
      return { record: false, summaries };
    },
  };
}
