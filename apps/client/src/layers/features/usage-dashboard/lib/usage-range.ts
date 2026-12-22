/**
 * The Usage view's ranges as windows of whole local days, and the daily
 * series its chart draws.
 *
 * Every window ends at the start of tomorrow, so it stays the same all day
 * and a read's query key does not move with the clock.
 *
 * @module features/usage-dashboard/lib/usage-range
 */
import type { TurnUsageGroup } from '@dorkos/shared/turn-port';

/** The ranges the Usage view offers. */
export type UsageRange = 'today' | '7d' | '30d' | 'all';

/** The ranges in the order the control shows them, with their labels. */
export const USAGE_RANGES: readonly { value: UsageRange; label: string; phrase: string }[] = [
  { value: 'today', label: 'Today', phrase: 'today' },
  { value: '7d', label: '7 days', phrase: 'in the last 7 days' },
  { value: '30d', label: '30 days', phrase: 'in the last 30 days' },
  { value: 'all', label: 'All', phrase: 'yet' },
];

/** How many local days each bounded range covers, today included. */
const RANGE_DAYS: Record<Exclude<UsageRange, 'all'>, number> = { today: 1, '7d': 7, '30d': 30 };

/** Where "all" starts: before any turn the ledger can hold. */
const ALL_TIME_FROM = '2000-01-01T00:00:00.000Z';

/** A read window, ISO 8601: `from` inclusive, `to` exclusive. */
interface UsageWindow {
  from: string;
  to: string;
}

/** A range's window and, for a bounded range, the period of the same length before it. */
export interface UsageWindows extends UsageWindow {
  /** The period before, or `null` for all time. */
  previous: UsageWindow | null;
}

/** Local midnight `offset` days from `now`'s day. */
function localMidnight(now: Date, offset: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

/**
 * A range's window in whole local days, ending at the start of tomorrow.
 *
 * @param range - The range.
 * @param now - The clock.
 */
export function rangeWindows(range: UsageRange, now: Date): UsageWindows {
  const to = localMidnight(now, 1).toISOString();
  if (range === 'all') return { from: ALL_TIME_FROM, to, previous: null };
  const days = RANGE_DAYS[range];
  const from = localMidnight(now, 1 - days).toISOString();
  return { from, to, previous: { from: localMidnight(now, 1 - 2 * days).toISOString(), to: from } };
}

/** The reader's clock as minutes from UTC, as the usage read takes it. */
export function utcOffsetMinutes(now: Date): number {
  return -now.getTimezoneOffset();
}

/** A local date as a day key: `2026-12-16`. */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** One bar of the daily chart. */
export interface UsageDay {
  /** The local day, `YYYY-MM-DD`. */
  key: string;
  costUsd: number;
  tokens: number;
  turns: number;
  unpricedTurns: number;
  /** This is today's bar. */
  isToday: boolean;
}

/**
 * One bar per local day from `from` to today, oldest first; a day with no
 * turns is a zero bar.
 *
 * @param groups - The read grouped by day, on the reader's clock.
 * @param from - The first day's start, ISO 8601.
 * @param now - The clock.
 */
export function dailySeries(
  groups: readonly TurnUsageGroup[],
  from: string,
  now: Date
): UsageDay[] {
  const byKey = new Map(groups.map((group) => [group.key, group]));
  const today = dayKey(now);
  const days: UsageDay[] = [];
  const start = new Date(from);
  for (
    let day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    dayKey(day) <= today;
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  ) {
    const key = dayKey(day);
    const group = byKey.get(key);
    days.push({
      key,
      costUsd: group?.costUsd ?? 0,
      tokens: (group?.inputTokens ?? 0) + (group?.outputTokens ?? 0),
      turns: group?.turns ?? 0,
      unpricedTurns: group?.unpricedTurns ?? 0,
      isToday: key === today,
    });
  }
  return days;
}
