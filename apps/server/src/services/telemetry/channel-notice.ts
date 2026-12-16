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
 *
 * @module services/telemetry/channel-notice
 */
import {
  isTelemetryDisabledByEnv,
  readChannelNotice,
  regionNeedsChoice,
  type ChannelDefault,
  type ChannelNotice,
  type RegionSignals,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';

/** What {@link channelNoticeAfterCard} decides from. */
export interface CardShownFacts {
  /** The stored telemetry block. */
  readonly stored: { userHasDecided?: unknown; channelNotice?: unknown } | undefined;
  /** This build's per-build default. */
  readonly channelDefault: ChannelDefault;
  /** The viewing browser's locale and time zone. */
  readonly browser: RegionSignals;
  /** The env kill switches. */
  readonly env: TelemetryEnv;
  /** The running DorkOS version. */
  readonly version: string;
}

/**
 * The record a card render leaves, or `null` to write nothing. Pure.
 *
 * @param facts - The stored block, the build's default, the browser's signals,
 *   the env and the version.
 */
export function channelNoticeAfterCard(facts: CardShownFacts): ChannelNotice | null {
  if (facts.channelDefault === 'off' || isTelemetryDisabledByEnv(facts.env)) return null;
  if (facts.stored?.userHasDecided === true) return null;
  const informedHere = facts.channelDefault === 'inform' && !regionNeedsChoice(facts.browser);
  const before = readChannelNotice(facts.stored?.channelNotice);
  return {
    version: facts.version,
    informed: before ? before.informed && informedHere : informedHere,
    cardShown: true,
  };
}
