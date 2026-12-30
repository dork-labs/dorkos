/**
 * The telemetry half of the wipe rules, kept beside `protected-state.ts`, which
 * imports these and spreads {@link TELEMETRY_CARRYOVERS} into
 * `PROTECTIVE_CARRYOVERS`.
 *
 * @module services/core/config/protected/telemetry-protections
 */
import { z } from 'zod';
import {
  TIER1_CHANNELS,
  beforeStoredValues,
  channelValuesAreOldDefaults,
  readChannelNotice,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';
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

/**
 * What a wipe keeps of the three anonymous channels when it cannot carry a whole
 * answer (`salvageTelemetryDecision`), as telemetry leaves to store.
 *
 * - **Each channel the file turns off, as `false`.** The notice record is never
 *   carried, so the notice is owed again, and it stores `true` where there is no
 *   value: without this, a person's `false` would come back on. Once somebody
 *   answered, or values were stored, a channel with no value is off as well. A
 *   value that is not a boolean (`"false"`) counts as off too. Only the `false`
 *   an old version seeded is not kept, and the migration has cleared those from
 *   any file it ran on.
 * - **The version an old install last prompted at.** It is what tells an upgraded
 *   install from a new one, so its notice still says an earlier `false` no
 *   longer counts, and a Docker install's log still does not count.
 *
 * @param telemetry - The stored telemetry block, as it was before the wipe.
 * @param migratedAt - The migration version stored in the same file.
 */
function telemetryLeavesToKeep(
  telemetry: unknown,
  migratedAt: unknown
): Record<string, false | string> {
  if (telemetry === null || typeof telemetry !== 'object') return {};
  const stored = telemetry as Tier1ConsentConfig;
  const notice = readChannelNotice(stored.channelNotice);
  const kept: Record<string, false | string> = {};
  const old = channelValuesAreOldDefaults(stored);
  if (old) {
    const last = stored.lastPromptedVersion;
    kept.lastPromptedVersion =
      typeof last === 'string' && beforeStoredValues(last) ? last : notice!.version;
  }
  if (old && (typeof migratedAt !== 'string' || beforeStoredValues(migratedAt))) return kept;
  const settled = stored.userHasDecided === true || notice?.valuesStored === true;
  for (const channel of TIER1_CHANNELS) {
    if (stored[channel] === true || (!settled && stored[channel] === undefined)) continue;
    kept[channel] = false;
  }
  return kept;
}

/**
 * Add what {@link telemetryLeavesToKeep} names to the dot-paths a recovery carries.
 * A file that is not JSON may have said anything, a `false` included, so every
 * channel is stored off and DorkOS asks again.
 *
 * @param file - The parsed config file, as it was before the wipe, or anything
 *   but an object when it could not be parsed.
 * @param leaves - The carried values, by dot-path. Added to in place.
 * @returns The same `leaves`.
 */
export function keepTelemetryLeaves<Value>(
  file: unknown,
  leaves: Record<string, Value | string | boolean>
): Record<string, Value | string | boolean> {
  if (file === null || typeof file !== 'object') {
    for (const channel of TIER1_CHANNELS) leaves[`telemetry.${channel}`] = false;
    return leaves;
  }
  const stored = file as {
    telemetry?: unknown;
    __internal__?: { migrations?: { version?: unknown } };
  };
  const migratedAt = stored.__internal__?.migrations?.version;
  for (const [leaf, value] of Object.entries(telemetryLeavesToKeep(stored.telemetry, migratedAt)))
    leaves[`telemetry.${leaf}`] = value;
  return leaves;
}

/** The part of the config store a one-section reset touches. */
interface ResettableStore {
  delete(key: string): void;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  reset(key: string): void;
}

/**
 * Reset one top-level section to its defaults, as `dorkos config reset <key>`
 * asks. Resetting `telemetry` keeps a stored account-link "no" (DOR-5723): with
 * no stored value the link follows usage sharing on an official build, so a
 * plain reset would turn a no back on. Only the owner's door on
 * `/api/telemetry-account-link` does that. It keeps what
 * {@link telemetryLeavesToKeep} names for the same reason.
 *
 * Resetting one anonymous channel (`telemetry.usage`) removes its value, because
 * these have no stored default to go back to. That is off once the notice has
 * stored the values; before then, the notice decides, as on a new install.
 *
 * @param store - The config store.
 * @param key - The top-level section to reset.
 */
export function resetConfigSection(store: ResettableStore, key: string): void {
  if (TIER1_CHANNELS.some((channel) => key === `telemetry.${channel}`)) {
    store.delete(key);
    return;
  }
  const before = key === 'telemetry' ? store.get('telemetry') : undefined;
  store.reset(key);
  if (before === null || typeof before !== 'object') return;
  const kept = {
    ...telemetryLeavesToKeep(before, store.get('__internal__.migrations.version')),
    ...((before as Record<string, unknown>).linkAnalyticsToAccount === false && {
      linkAnalyticsToAccount: false,
    }),
  };
  if (Object.keys(kept).length === 0) return;
  const fresh = store.get('telemetry');
  store.set('telemetry', {
    ...(fresh !== null && typeof fresh === 'object' ? fresh : {}),
    ...kept,
  });
}
