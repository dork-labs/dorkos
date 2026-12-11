/**
 * Coarse buckets for numbers a telemetry event could otherwise send exactly.
 *
 * An exact count of agents, rooms or tasks can single out one install (few
 * people run exactly 37 agents), so the telemetry registry's rule is that such
 * a number leaves as a bucket, never as itself (DOR-5072, analytics plan §7).
 * The bucket labels are `const` tuples, so an event schema can declare a field
 * as `z.enum(COUNT_BUCKETS)` and refuse anything else.
 *
 * Pure: safe for the browser, the server and the Edge.
 *
 * @module telemetry-buckets
 */

/** The count buckets, smallest first: 0, 1, 2-5, 6-20, 21-50, 51+. */
export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-50', '51+'] as const;

/** One of {@link COUNT_BUCKETS}. */
export type CountBucket = (typeof COUNT_BUCKETS)[number];

/** The upper edge (inclusive) of each count bucket but the last. */
const COUNT_UPPER_EDGES = [0, 1, 5, 20, 50] as const;

/**
 * The bucket a count falls in. A fraction is rounded down first; a negative
 * number, `NaN` or a non-number counts as `0`, so a broken counter can never
 * make up a large bucket.
 *
 * @param count - How many of something there are.
 * @returns The bucket label, e.g. `'6-20'` for 12.
 */
export function bucketCount(count: number): CountBucket {
  const n =
    count === Infinity ? count : Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const index = COUNT_UPPER_EDGES.findIndex((edge) => n <= edge);
  return (index === -1 ? undefined : COUNT_BUCKETS[index]) ?? '51+';
}

/**
 * The duration buckets, shortest first: under a second, 1-5 s, 5-30 s,
 * 30 s-2 min, 2-10 min, and 10 min or more.
 */
export const DURATION_BUCKETS = ['<1s', '1-5s', '5-30s', '30s-2m', '2-10m', '10m+'] as const;

/** One of {@link DURATION_BUCKETS}. */
export type DurationBucket = (typeof DURATION_BUCKETS)[number];

/** The upper edge (exclusive, in milliseconds) of each duration bucket but the last. */
const DURATION_UPPER_EDGES_MS = [1_000, 5_000, 30_000, 120_000, 600_000] as const;

/**
 * The bucket a duration falls in. A negative duration, `NaN` or a non-number
 * counts as `<1s`; an edge belongs to the longer bucket (exactly 1,000 ms is
 * `1-5s`).
 *
 * @param durationMs - How long something took, in milliseconds.
 * @returns The bucket label, e.g. `'5-30s'` for 12,000 ms.
 */
export function bucketDuration(durationMs: number): DurationBucket {
  const ms = durationMs > 0 ? durationMs : 0;
  const index = DURATION_UPPER_EDGES_MS.findIndex((edge) => ms < edge);
  return (index === -1 ? undefined : DURATION_BUCKETS[index]) ?? '10m+';
}

/**
 * The token buckets, smallest first: none, up to 1,000, up to 10,000, up to
 * 50,000, up to 200,000, up to a million, and more. For one agent turn's input
 * or output token count.
 */
export const TOKEN_BUCKETS = [
  '0',
  '1-1k',
  '1k-10k',
  '10k-50k',
  '50k-200k',
  '200k-1m',
  '1m+',
] as const;

/** One of {@link TOKEN_BUCKETS}. */
export type TokenBucket = (typeof TOKEN_BUCKETS)[number];

/** The upper edge (inclusive) of each token bucket but the last. */
const TOKEN_UPPER_EDGES = [0, 1_000, 10_000, 50_000, 200_000, 1_000_000] as const;

/**
 * The bucket a token count falls in. A negative number, `NaN` or a
 * non-number counts as `0`, like {@link bucketCount}.
 *
 * @param tokens - How many tokens.
 * @returns The bucket label, e.g. `'1k-10k'` for 4,200.
 */
export function bucketTokens(tokens: number): TokenBucket {
  const n =
    tokens === Infinity ? tokens : Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0;
  const index = TOKEN_UPPER_EDGES.findIndex((edge) => n <= edge);
  return (index === -1 ? undefined : TOKEN_BUCKETS[index]) ?? '1m+';
}

/**
 * The cost buckets in US dollars, cheapest first: nothing, under a cent, up to
 * 10 cents, up to 50 cents, up to $2, up to $10, and more. For one agent
 * turn's cost.
 */
export const COST_BUCKETS = [
  '0',
  '<0.01',
  '0.01-0.10',
  '0.10-0.50',
  '0.50-2',
  '2-10',
  '10+',
] as const;

/** One of {@link COST_BUCKETS}. */
export type CostBucket = (typeof COST_BUCKETS)[number];

/** The upper edge (exclusive, in USD) of each cost bucket after `0`, but the last. */
const COST_UPPER_EDGES_USD = [0.01, 0.1, 0.5, 2, 10] as const;

/**
 * The bucket a cost falls in. Zero, a negative number, `NaN` or a non-number
 * is `0`; an edge belongs to the dearer bucket (exactly $2 is `2-10`).
 *
 * @param costUsd - What something cost, in US dollars.
 * @returns The bucket label, e.g. `'0.10-0.50'` for $0.24.
 */
export function bucketCost(costUsd: number): CostBucket {
  if (!(costUsd > 0)) return '0';
  const index = COST_UPPER_EDGES_USD.findIndex((edge) => costUsd < edge);
  return index === -1 ? '10+' : (COST_BUCKETS[index + 1] ?? '10+');
}
