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
  return COUNT_BUCKETS[index === -1 ? COUNT_BUCKETS.length - 1 : index];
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
  return DURATION_BUCKETS[index === -1 ? DURATION_BUCKETS.length - 1 : index];
}
