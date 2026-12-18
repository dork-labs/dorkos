/**
 * How the Usage view writes money, counts and changes: tabular, compact and
 * honest about turns that carried no price.
 *
 * @module features/usage-dashboard/lib/usage-format
 */

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

const DOLLARS = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const COMPACT_DOLLARS = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Amounts from here up are written short: `$48.2K`. */
const COMPACT_DOLLARS_FROM = 10_000;

/** A count written short: `950`, `12K`, `1.2M`. */
export function formatCompact(value: number): string {
  return COMPACT.format(value);
}

/** The turns behind an amount, to tell "free" from "no price". */
export interface PricedTurns {
  /** How many turns the amount covers. */
  turns: number;
  /** How many of them reported no price. */
  unpricedTurns: number;
}

/**
 * An estimated cost: `—` when no turn behind it had a price, `<$0.01` for a
 * sliver, compact from $10K.
 *
 * @param usd - The amount.
 * @param priced - The turns behind it.
 */
export function formatCost(usd: number, priced: PricedTurns): string {
  if (usd === 0 && priced.turns > 0 && priced.unpricedTurns === priced.turns) return '—';
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return usd >= COMPACT_DOLLARS_FROM ? COMPACT_DOLLARS.format(usd) : DOLLARS.format(usd);
}

/** A change against the previous period. */
export interface UsageDelta {
  /** `+20%`, `−50%` or `0%`. */
  text: string;
  /** Which way it went. */
  direction: 'up' | 'down' | 'flat';
}

/**
 * The change from the previous period, or `null` when there is nothing to
 * compare with (no turns then).
 *
 * @param current - This period's value.
 * @param previous - The previous period's value.
 */
export function formatDelta(current: number, previous: number): UsageDelta | null {
  if (previous <= 0) return null;
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return { text: '0%', direction: 'flat' };
  return pct > 0
    ? { text: `+${pct}%`, direction: 'up' }
    : { text: `−${Math.abs(pct)}%`, direction: 'down' };
}

/** A day key (`2026-12-16`) as a short date: `Dec 16`. */
export function formatDayKey(key: string): string {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year!, month! - 1, day!).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/** An ISO time as a date: `Dec 3, 2026`. */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** An ISO time as a date and time: `Dec 14, 3:20 PM`. */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
