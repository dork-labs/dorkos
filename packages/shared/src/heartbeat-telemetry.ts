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

const MAX_ID_LEN = 64;
const MAX_VERSION_LEN = 32;
const MAX_OS_LEN = 64;
const MAX_RUNTIME_LEN = 64;
const MAX_RUNTIMES = 16;
const MAX_COUNT = 1_000_000;

/** Rough activity counts included in the heartbeat. Best-effort; may undercount. */
export const HeartbeatCountsSchema = z.strictObject({
  /** Registered mesh agents. */
  agents: z.number().int().min(0).max(MAX_COUNT),
  /** Scheduled tasks. */
  tasks: z.number().int().min(0).max(MAX_COUNT),
  /** Configured relay adapters (e.g. Telegram). */
  relayAdapters: z.number().int().min(0).max(MAX_COUNT),
});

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

/** The exact wire-format payload the server POSTs to `/api/telemetry/heartbeat`. */
export type HeartbeatPayload = z.infer<typeof HeartbeatPayloadSchema>;
