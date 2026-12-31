/**
 * The record that the per-build telemetry default was shown, and the values
 * that showing stores (ADR 261122-133041). Pure, so the server, the CLI and the
 * client read it the same way. Re-exported by `telemetry-consent`, which is
 * where callers import it from.
 *
 * ## A `false` in the file means no
 *
 * New installs store no value for the three channels, and no value is off. The
 * informing notice or card, the first time it reaches a person, stores `true`
 * for each channel that has no value yet, in the same write as its record
 * (`valuesStored`). From then on the stored values are what is sent, and DorkOS
 * never turns a `false` or a missing one into `true` by itself.
 *
 * Versions before {@link CHANNEL_VALUES_SINCE} stored `false` for every channel
 * by default and ignored it, so on those installs a `false` says nothing. The
 * upgrade clears it once, and the notice is owed once more.
 *
 * @module telemetry-notice
 */
import type { ChannelDefault } from './telemetry-consent.js';

/** The three anonymous, first-party channels a person answers once for (ADR 260727-181825). */
export const TIER1_CHANNELS = ['install', 'heartbeat', 'usage'] as const;

/** One of {@link TIER1_CHANNELS}. */
export type Tier1Channel = (typeof TIER1_CHANNELS)[number];

/**
 * The stored telemetry shape these helpers read. Loose on purpose: it is read
 * straight from a settings file a person may have written by hand, so nothing
 * in it is trusted to be the type the schema says.
 */
export interface Tier1ConsentConfig {
  userHasDecided?: unknown;
  install?: unknown;
  heartbeat?: unknown;
  usage?: unknown;
  /** The last version whose first-run notice this install saw. */
  lastPromptedVersion?: unknown;
  /** The per-build default's shown marker, read by {@link readChannelNotice}. */
  channelNotice?: unknown;
  /** The account link's stored answer, read by `resolveAccountLinkConsent`. */
  linkAnalyticsToAccount?: unknown;
}

/**
 * The first version whose stored channel values mean something before an
 * answer. The config migration that clears the old seeded `false` is keyed to
 * the same version.
 */
export const CHANNEL_VALUES_SINCE = '0.169.0';

/**
 * The record that the notice or card for the per-build default was shown
 * (`telemetry.channelNotice`). Only the server writes it, and no config door
 * can (`config-write-policy.ts` plus the refusal in `config-write.ts`).
 */
export interface ChannelNotice {
  /** The DorkOS version that showed it. */
  readonly version: string;
  /**
   * Whether it was the informing notice, shown outside the gated regions. Only
   * `true` stands in for an answer. Once a showing needed the choice it stays
   * `false`, so a browser in a gated region pauses sending until a button.
   */
  readonly informed: boolean;
  /** Whether the first-run card has rendered in a person's own app window. */
  readonly cardShown: boolean;
  /**
   * `true` once an informing showing stored the channel values. Never on a
   * record an older version wrote, which therefore stands in for nothing.
   */
  readonly valuesStored?: true;
}

/**
 * Read a stored {@link ChannelNotice}, or `null` for anything else. Strict: the
 * file may have been edited by hand, and a malformed record must never stand
 * in for an answer.
 *
 * @param raw - The stored `telemetry.channelNotice`.
 */
export function readChannelNotice(raw: unknown): ChannelNotice | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.version !== 'string' || record.version === '') return null;
  if (typeof record.informed !== 'boolean' || typeof record.cardShown !== 'boolean') return null;
  return {
    version: record.version,
    informed: record.informed,
    cardShown: record.cardShown,
    ...(record.valuesStored === true && { valuesStored: true }),
  };
}

/**
 * The stored record, unless it is an informing one from a version that stored
 * no values: that one counts as never shown, so the notice is owed once more.
 *
 * @param raw - The stored `telemetry.channelNotice`.
 */
export function standingChannelNotice(raw: unknown): ChannelNotice | null {
  const record = readChannelNotice(raw);
  return record?.informed === true && record.valuesStored !== true ? null : record;
}

/**
 * Whether the per-build default stands in for an answer this install never
 * gave: never answered (`userHasDecided !== true`), an `inform` build, and the
 * informing notice or card recorded with its values stored. Each channel's own
 * stored value still decides whether it sends.
 *
 * @param config - The stored telemetry block.
 * @param channelDefault - This build's `resolveChannelDefault`; absent means `off`.
 */
export function channelDefaultStandsIn(
  config: Tier1ConsentConfig | undefined | null,
  channelDefault: ChannelDefault | undefined | null
): boolean {
  if (config == null || config.userHasDecided === true) return false;
  if (channelDefault !== 'inform') return false;
  return standingChannelNotice(config.channelNotice)?.informed === true;
}

/** Whether a version string is older than {@link CHANNEL_VALUES_SINCE}. Unreadable is not. */
export function beforeStoredValues(version: unknown): boolean {
  const parts = (raw: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw)?.slice(1).map(Number);
  const mine = typeof version === 'string' ? parts(version) : undefined;
  const since = parts(CHANNEL_VALUES_SINCE)!;
  if (mine === undefined) return false;
  const at = since.findIndex((part, i) => part !== mine[i]);
  return at !== -1 && mine[at]! < since[at]!;
}

/**
 * Whether nobody answered and a version from before stored values already ran
 * here, so a stored `false` is that version's default as likely as a person's
 * no. Every version's first start leaves its number in `lastPromptedVersion`,
 * so a file somebody prepared before the first start is not one of these.
 *
 * @param config - The stored telemetry block.
 */
export function channelValuesAreOldDefaults(
  config: Tier1ConsentConfig | undefined | null
): boolean {
  if (config == null || config.userHasDecided === true) return false;
  const record = readChannelNotice(config.channelNotice);
  if (record?.valuesStored === true) return false;
  return beforeStoredValues(record?.version) || beforeStoredValues(config.lastPromptedVersion);
}

/**
 * The channels the file already turns off, which an informing notice must
 * leave off and must not say are shared.
 *
 * @param config - The stored telemetry block.
 */
export function channelsStoredOff(config: Tier1ConsentConfig | undefined | null): Tier1Channel[] {
  return TIER1_CHANNELS.filter((channel) => config?.[channel] === false);
}

/**
 * The per-build default for one install: the build's own, except that an
 * informing one is `off` while its notice is still owed and the file turns all
 * three channels off. Nothing would be shared, so nothing may say it is.
 *
 * @param config - The stored telemetry block.
 * @param channelDefault - This build's `resolveChannelDefault`.
 */
export function channelDefaultForInstall(
  config: Tier1ConsentConfig | undefined | null,
  channelDefault: ChannelDefault
): ChannelDefault {
  if (channelDefault !== 'inform' || config?.userHasDecided === true) return channelDefault;
  if (standingChannelNotice(config?.channelNotice) !== null) return channelDefault;
  return channelsStoredOff(config).length === TIER1_CHANNELS.length ? 'off' : channelDefault;
}

/**
 * The values an informing showing stores: `true` for each channel with no
 * stored value. Any value already there stays, so a `false` somebody wrote
 * before the first start survives.
 *
 * @param config - The stored telemetry block.
 */
export function channelValuesToStore(
  config: Tier1ConsentConfig | undefined | null
): Partial<Record<Tier1Channel, true>> {
  const values: Partial<Record<Tier1Channel, true>> = {};
  for (const channel of TIER1_CHANNELS) {
    if (config?.[channel] === undefined) values[channel] = true;
  }
  return values;
}
