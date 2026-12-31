/**
 * What the first-run card's render leaves in `telemetry.channelNotice` (ADR
 * 261122-133041, "Upgrades": who can record "shown").
 *
 * The card for the per-build default tells the server it rendered, through
 * `POST /api/sharing-card/shown` (`routes/telemetry-card.ts`, which holds the
 * bars and writes the record). This module decides the record, purely. Only
 * the server writes `channelNotice`: every config door refuses it
 * (`refuseDedicatedConfigPaths`), and it is operator-only besides.
 *
 * The rules:
 *
 * - Nothing is recorded while the per-build default is `off` (a source build,
 *   or the switch off), under an env kill switch, or once the person has
 *   answered. The opt-in card never reports at all.
 * - The viewing browser's locale and time zone count with the server's own:
 *   if either needs the choice, the showing was the choice, and `informed`
 *   is `false`.
 * - Once a showing needed the choice, `informed` stays `false`, so a server
 *   already sending pauses until a button is pressed.
 * - The first informing showing also stores `true` for each channel with no
 *   value (`valuesStored`). No later one touches the channels, so a `false`
 *   somebody writes stays. A record from a version that stored no values
 *   counts as never shown.
 * - Nothing is recorded while the file turns all three channels off.
 *
 * @module services/telemetry/channel-notice
 */
import {
  channelDefaultForInstall,
  channelValuesToStore,
  isTelemetryDisabledByEnv,
  regionNeedsChoice,
  standingChannelNotice,
  type ChannelDefault,
  type ChannelNotice,
  type RegionSignals,
  type TelemetryEnv,
  type Tier1Channel,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';

/** What {@link channelNoticeAfterCard} decides from. */
export interface CardShownFacts {
  /** The stored telemetry block. */
  readonly stored: Tier1ConsentConfig | undefined;
  /** This build's per-build default. */
  readonly channelDefault: ChannelDefault;
  /** The viewing browser's locale and time zone. */
  readonly browser: RegionSignals;
  /** The env kill switches. */
  readonly env: TelemetryEnv;
  /** The running DorkOS version. */
  readonly version: string;
}

/** What a card render leaves in the stored telemetry block. */
export interface CardShownWrite {
  /** The record to store. */
  readonly channelNotice: ChannelNotice;
  /** The channel values to store with it; empty unless this is the first informing showing. */
  readonly values: Partial<Record<Tier1Channel, true>>;
}

/**
 * What a card render writes, or `null` to write nothing. Pure.
 *
 * @param facts - The stored block, the build's default, the browser's signals,
 *   the env and the version.
 */
export function channelNoticeAfterCard(facts: CardShownFacts): CardShownWrite | null {
  if (facts.stored?.userHasDecided === true || isTelemetryDisabledByEnv(facts.env)) return null;
  const channelDefault = channelDefaultForInstall(facts.stored, facts.channelDefault);
  if (channelDefault === 'off') return null;
  const informedHere = channelDefault === 'inform' && !regionNeedsChoice(facts.browser);
  const before = standingChannelNotice(facts.stored?.channelNotice);
  const informed = before ? before.informed && informedHere : informedHere;
  const stored = before?.valuesStored === true;
  return {
    channelNotice: {
      version: facts.version,
      informed,
      cardShown: true,
      ...((stored || informed) && { valuesStored: true }),
    },
    values: informed && !stored ? channelValuesToStore(facts.stored) : {},
  };
}
