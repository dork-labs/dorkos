/**
 * The local record of telemetry payloads DorkOS dropped because they failed
 * their registry check (DOR-5655). The server adds to it on each drop; `dorkos
 * telemetry status` reads it, so a person can see that something was held
 * back. It names events only, never what they held, and it never leaves the
 * computer.
 *
 * Pure: the server and the CLI each do their own file reads and writes.
 *
 * @module telemetry-drop-record
 */
import { z } from 'zod';

/** The file in the data directory that holds the record. */
export const TELEMETRY_DROPS_FILENAME = 'telemetry-drops.json';

/** The largest record file a reader takes; anything bigger is not a record. */
export const MAX_TELEMETRY_DROPS_BYTES = 64 * 1024;

/**
 * The record: when the first drop was counted, and how many of each event
 * since. A name is held to a registry name's characters, so a hand-edited file
 * cannot put control characters into the CLI's output.
 */
export const TelemetryDropRecordSchema = z.strictObject({
  since: z.string().datetime(),
  counts: z.record(
    z
      .string()
      .max(64)
      .regex(/^[$a-z0-9_]+$/i),
    z.number().int().min(0)
  ),
});

/** A checked drop record. */
export type TelemetryDropRecord = z.infer<typeof TelemetryDropRecordSchema>;

/**
 * Parse the record file's text; `null` when it is missing, unreadable or not
 * a record.
 *
 * @param text - The file's contents, or `null` when there is no file.
 */
export function parseTelemetryDropRecord(text: string | null): TelemetryDropRecord | null {
  if (text === null || text.length > MAX_TELEMETRY_DROPS_BYTES) return null;
  try {
    const result = TelemetryDropRecordSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * The record with one more drop of `name` counted. A missing record starts at
 * `now`.
 *
 * @param record - The record so far, or `null` for none.
 * @param name - The dropped payload's registry name.
 * @param now - The time of this drop.
 */
export function addTelemetryDrop(
  record: TelemetryDropRecord | null,
  name: string,
  now: Date
): TelemetryDropRecord {
  const counts = { ...(record?.counts ?? {}) };
  counts[name] = (counts[name] ?? 0) + 1;
  return { since: record?.since ?? now.toISOString(), counts };
}

/** The total number of drops a record counts. */
export function totalTelemetryDrops(record: TelemetryDropRecord): number {
  return Object.values(record.counts).reduce((sum, n) => sum + n, 0);
}
