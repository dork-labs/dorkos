/**
 * How many lines of one kind another computer may write at this home in an
 * hour (step W20 S4a). The computer counts its own repeats, but a broken or
 * hostile one may not, so the home counts too.
 *
 * Past the cap a line is counted, never dropped in silence: when the hour ends,
 * or DorkOS stops, one line says how many more there were, in the words of the
 * newest. The cap is on lines alone. A mark a record carries is always kept.
 *
 * @module services/runs/records/hourly-cap
 */
import { recordCount } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';

const HOUR_MS = 60 * 60_000;

/** How long before a counting line that could not be written is tried again. */
const RETRY_MS = 60_000;

/**
 * Most lines an hour from one computer, for each kind that only informs.
 *
 * @internal Exported for testing.
 */
export const LINES_PER_HOUR = 60;

/**
 * Most lines an hour from one computer, for what a mark did, a launch at Full
 * and a changed sign-in: each is worth its own line, so only a flood is counted
 * together.
 *
 * @internal Exported for testing.
 */
export const NOTABLE_LINES_PER_HOUR = 600;

/**
 * What the line that counts the rest says after its own words.
 *
 * @param more - How many got no line of their own.
 */
export const andMore = (more: number) =>
  `, and ${recordCount(more)} more like it from that computer this hour`;

/** One computer's lines of one kind, this hour. */
interface Hour {
  lines: number;
  /** How many got no line, the newest aside. */
  more: number;
  /** How many the newest one stands for. */
  newest: number;
  /** Writes the newest one, with how many more there were; none when it was the only one. */
  say?: (more?: number) => void;
  timer: ReturnType<typeof setTimeout>;
}

const hours = new Map<string, Hour>();

/** Write the counting line, when one is owed; `false` when it could not be written. */
function sayMore(key: string, hour: Hour): boolean {
  if (!hour.say) return true;
  try {
    hour.say(hour.more || undefined);
  } catch (error) {
    logger.warn('[records] a line that counts more lines could not be written', {
      of: key,
      more: hour.more + hour.newest,
      error: error instanceof Error ? error.name : 'unknown error',
    });
    return false;
  }
  hour.say = undefined;
  hour.more = 0;
  hour.newest = 0;
  return true;
}

/** End the hour after this long, unless the process ends first. */
function endIn(key: string, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    const hour = hours.get(key)!;
    if (sayMore(key, hour)) hours.delete(key);
    else hour.timer = endIn(key, RETRY_MS);
  }, ms);
  timer.unref?.();
  return timer;
}

/**
 * Whether one more line may be written now. When it may not, it is counted.
 *
 * @param of - Whose line it is, and what it is about.
 * @param of.hostId - The computer that reported it.
 * @param of.kind - The kind of line.
 * @param limit - Most lines of that kind an hour.
 * @param say - Writes this one, with how many more got no line.
 * @param times - How many times this one stands for.
 */
export function lineAllowed(
  of: { hostId: string; kind: string },
  limit: number,
  say: (more?: number) => void,
  times = 1
): boolean {
  const key = `${of.hostId} ${of.kind}`;
  let hour = hours.get(key);
  if (!hour) {
    hour = { lines: 0, more: 0, newest: 0, timer: endIn(key, HOUR_MS) };
    hours.set(key, hour);
  }
  if (hour.lines < limit) {
    hour.lines += 1;
    return true;
  }
  hour.more += hour.newest;
  hour.newest = times;
  hour.say = say;
  return false;
}

/** Write every counting line still owed, before the hour ends: for a normal stop. */
export function flushCountedLines(): void {
  for (const [key, hour] of hours) sayMore(key, hour);
}

/**
 * Forget every count.
 *
 * @internal Exported for testing.
 */
export function resetCountedLines(): void {
  for (const { timer } of hours.values()) clearTimeout(timer);
  hours.clear();
}
