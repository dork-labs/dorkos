/**
 * The telemetry half of the wipe rules, kept beside `protected-state.ts`, which
 * imports these and spreads {@link TELEMETRY_CARRYOVERS} into
 * `PROTECTIVE_CARRYOVERS`.
 *
 * @module services/core/config/protected/telemetry-protections
 */
import { z } from 'zod';
import type { ProtectiveCarryover } from './protected-state.js';

/**
 * The value every telemetry channel takes to protect the person: OFF.
 *
 * Stated once for all of them, because the clamp in
 * {@link salvageTelemetryDecision} has to know which side protects. It is also
 * what an unmentioned channel falls back to: a person's answer is only ever as
 * wide as the question they were asked, so a channel absent from the stored file
 * comes back OFF rather than at its schema default — the same reasoning
 * `backfillTelemetryUsageChannel` applies on the upgrade path.
 *
 * A future channel that did NOT protect by being off could not be clamped by
 * this code and would need its own rule.
 */
export const PROTECTIVE_TELEMETRY_VALUE = false;

/**
 * Every telemetry channel, as the clamp and the whole-decision carryover
 * enumerate them.
 *
 * A channel added to the schema but missed here would keep its own default
 * through a wipe instead of being clamped, so `applyProtectedState` merges onto
 * the fresh section rather than replacing it — that way the miss costs the
 * clamp, never the whole block's validity.
 */
export const TELEMETRY_CHANNELS = [
  'install',
  'heartbeat',
  'errorReporting',
  'usage',
  'linkAnalyticsToAccount',
  'aiMetadata',
] as const;

/**
 * The stored telemetry block, read defensively. Every field is optional because
 * the source file failed validation and may be from any prior schema, and every
 * field carries `.catch(undefined)` so an unreadable value is dropped ON ITS OWN
 * rather than taking the whole decision down with it — a single hand-edited
 * channel must not cost the person the rest of their answer. A dropped field
 * then falls to the protective OFF, never to the schema's permissive default.
 */
export const StoredTelemetrySchema = z
  .object({
    userHasDecided: z.boolean().optional().catch(undefined),
    install: z.boolean().optional().catch(undefined),
    heartbeat: z.boolean().optional().catch(undefined),
    errorReporting: z.boolean().optional().catch(undefined),
    lastPromptedVersion: z.string().nullable().optional().catch(undefined),
    usage: z.boolean().optional().catch(undefined),
    linkAnalyticsToAccount: z.boolean().optional().catch(undefined),
    aiMetadata: z.boolean().optional().catch(undefined),
    destinations: z
      .object({ alsoSendToDorkos: z.boolean().optional().catch(undefined) })
      .loose()
      .optional()
      .catch(undefined),
  })
  .loose();

/**
 * The telemetry entries of `PROTECTIVE_CARRYOVERS`: the account link (no
 * stored value follows usage on an official build, ADR 261122-133041, so a
 * stored `false`, a person's no, must survive a wipe), and the owner's choice
 * not to send to dorkos.ai (DOR-5000).
 */
export const TELEMETRY_CARRYOVERS: readonly ProtectiveCarryover[] = [
  {
    path: 'telemetry.linkAnalyticsToAccount',
    direction: 'boolean',
    protectiveValue: false,
    reason:
      'No stored value follows usage on an official build (ADR 261122-133041). A stored no must survive a wipe, or recovery could link an install whose owner said no.',
  },
  {
    path: 'telemetry.destinations.alsoSendToDorkos',
    direction: 'boolean',
    protectiveValue: false,
    reason:
      'The fresh default sends consented data to dorkos.ai. An owner who chose not to must not start sending there after a wipe (DOR-5000).',
  },
];

/** The part of the config store a one-section reset touches. */
interface ResettableStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  reset(key: string): void;
}

/**
 * Reset one top-level section to its defaults, as `dorkos config reset <key>`
 * asks. Resetting `telemetry` keeps a stored account-link "no" (DOR-5723): with
 * no stored value the link follows usage sharing on an official build, so a
 * plain reset would turn a no back on. Only the owner's door on
 * `/api/telemetry-account-link` does that.
 *
 * @param store - The config store.
 * @param key - The top-level section to reset.
 */
export function resetConfigSection(store: ResettableStore, key: string): void {
  const before = key === 'telemetry' ? store.get('telemetry') : undefined;
  const saidNo =
    before !== null &&
    typeof before === 'object' &&
    (before as Record<string, unknown>).linkAnalyticsToAccount === false;
  store.reset(key);
  if (saidNo) {
    const fresh = store.get('telemetry');
    store.set('telemetry', {
      ...(fresh !== null && typeof fresh === 'object' ? fresh : {}),
      linkAnalyticsToAccount: false,
    });
  }
}
