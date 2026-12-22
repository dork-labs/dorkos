/**
 * The wire format of the daily heartbeat: what the DorkOS server POSTs to
 * `https://dorkos.ai/api/telemetry/heartbeat` about once a day while the
 * heartbeat channel is on.
 *
 * One definition for both sides, like the install event
 * (`./marketplace-install-telemetry`): the site's Edge route validates every
 * request against {@link HeartbeatPayloadSchema}, and the server's reporter
 * parses what it built against the same schema before it sends (DOR-5001).
 * Strict at every level, so a field that is not listed here is refused rather
 * than dropped quietly. Pure Zod, so it runs on the Edge runtime.
 *
 * Adding a field here is the only way new data can land in the site's
 * `instance_heartbeats` table: keep it and the Drizzle table in lockstep, add
 * it to the telemetry registry's docs, and never add a header-derived or
 * PII-shaped field.
 *
 * @module heartbeat-telemetry
 */

import { z } from 'zod';

import { COUNT_BUCKETS, bucketCount } from './telemetry-buckets.js';

const MAX_ID_LEN = 64;
const MAX_VERSION_LEN = 32;
const MAX_OS_LEN = 64;
const MAX_RUNTIME_LEN = 64;
const MAX_RUNTIMES = 16;
/** The largest exact count an older install may still send (DOR-5655). */
const MAX_LEGACY_COUNT = 1_000_000;

/**
 * Rough activity counts included in the heartbeat, each a range from
 * `COUNT_BUCKETS` (`0`, `1`, `2-5`…), never the exact number (DOR-5655).
 * Best-effort; may undercount.
 */
export const HeartbeatCountsSchema = z.strictObject({
  /** Registered mesh agents. */
  agents: z.enum(COUNT_BUCKETS),
  /** Scheduled tasks. */
  tasks: z.enum(COUNT_BUCKETS),
  /** Configured relay adapters (e.g. Telegram). */
  relayAdapters: z.enum(COUNT_BUCKETS),
});

/** The exact counts the server gathers before it sends them as ranges. */
export interface HeartbeatCountValues {
  agents: number;
  tasks: number;
  relayAdapters: number;
}

/**
 * The counts as the heartbeat sends them: each exact count as its range.
 *
 * @param values - The exact counts.
 */
export function bucketHeartbeatCounts(values: HeartbeatCountValues): HeartbeatCounts {
  return {
    agents: bucketCount(values.agents),
    tasks: bucketCount(values.tasks),
    relayAdapters: bucketCount(values.relayAdapters),
  };
}

/**
 * The complete heartbeat payload. Every field is anonymous and aggregate-safe
 * by construction: `instanceId` is the anonymous per-install UUID shared with
 * the other channels, never a user id.
 */
export const HeartbeatPayloadSchema = z.strictObject({
  /** Anonymous per-install UUID (shared with install telemetry). NOT a user id. */
  instanceId: z.string().uuid().max(MAX_ID_LEN),
  /** DorkOS version that produced the heartbeat (e.g. `0.46.0`). */
  dorkosVersion: z.string().min(1).max(MAX_VERSION_LEN),
  /** Platform and CPU architecture, e.g. `darwin-arm64`. */
  os: z.string().min(1).max(MAX_OS_LEN),
  /** Runtime ids the user has enabled, e.g. `["claude-code", "codex"]`. */
  runtimesConfigured: z.array(z.string().min(1).max(MAX_RUNTIME_LEN)).max(MAX_RUNTIMES),
  /** Whether the public tunnel is enabled (the mobile-access signal). */
  tunnelEnabled: z.boolean(),
  /** Whether this instance is device-linked to a DorkOS cloud account. */
  cloudLinked: z.boolean(),
  /** Rough activity counts. */
  counts: HeartbeatCountsSchema,
});

/** Rough activity counts included in the heartbeat. */
export type HeartbeatCounts = z.infer<typeof HeartbeatCountsSchema>;

/**
 * One count as the ingest accepts it: a range, or the exact whole number an
 * install from before DOR-5655 still sends, turned into its range on arrival
 * so only the range is ever stored. Anything else is refused.
 */
const IngestCountSchema = z.union([
  z.enum(COUNT_BUCKETS),
  z.number().int().min(0).max(MAX_LEGACY_COUNT).transform(bucketCount),
]);

/**
 * The heartbeat as the site's ingest accepts it: the wire schema, except each
 * count may also be an older install's exact number (checked field by field).
 * Parsing it always yields a {@link HeartbeatPayload} holding ranges only.
 */
export const HeartbeatIngestSchema = HeartbeatPayloadSchema.extend({
  counts: z.strictObject({
    agents: IngestCountSchema,
    tasks: IngestCountSchema,
    relayAdapters: IngestCountSchema,
  }),
});

/** The exact wire-format payload the server POSTs to `/api/telemetry/heartbeat`. */
export type HeartbeatPayload = z.infer<typeof HeartbeatPayloadSchema>;
