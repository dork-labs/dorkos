import {
  readChannelNotice,
  regionNeedsChoice,
  type RegionSignals,
} from '@dorkos/shared/telemetry-consent';

/**
 * Which first-run sharing card to show (ADR 261122-133041):
 *
 * - `opt-in`: the invitation card. Every build where the per-build default
 *   is off: a source build, a local pack or image, or a kill switch set.
 * - `inform`: an official build outside the gated regions. One honest card
 *   that says sharing is on, and one click to turn it off.
 * - `choice`: an official build where the server's or this browser's locale
 *   or time zone points at the EU, EEA, UK or Switzerland, or says nothing.
 *   Two equal buttons; nothing is sent until one is pressed.
 */
export type TelemetryCardVariant = 'opt-in' | 'inform' | 'choice';

/** The parts of `GET /api/config`'s `telemetry` the card reads. */
export interface TelemetryCardConfig {
  readonly userHasDecided?: boolean;
  readonly channelDefault?: 'off' | 'choice' | 'inform';
  readonly channelNotice?: unknown;
  readonly linkAnalyticsToAccount?: boolean;
}

/** This browser's own locale and time zone. Never an IP lookup. */
export function browserRegionSignals(): RegionSignals {
  let timeZone: string | null = null;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    // An engine with no time zone data says nothing, which needs the choice.
  }
  const locale = typeof navigator === 'undefined' ? null : (navigator.language ?? null);
  return { timeZone, locale };
}

/**
 * Pick the card's variant from the server's per-build default and this
 * browser's signals. The server already folds in its own signals: a gated
 * server reports `choice`.
 *
 * @param telemetry - The config's `telemetry` block.
 * @param browser - This browser's signals.
 */
export function telemetryCardVariant(
  telemetry: TelemetryCardConfig | undefined,
  browser: RegionSignals
): TelemetryCardVariant {
  const channelDefault = telemetry?.channelDefault ?? 'off';
  if (channelDefault === 'off') return 'opt-in';
  if (channelDefault === 'choice' || regionNeedsChoice(browser)) return 'choice';
  return 'inform';
}

/**
 * Whether the card for this variant is still owed. Today's card and the
 * choice wait for an answer. The informing card is shown once: after its
 * render is recorded it is not owed again, though this launch keeps it up
 * (see the descriptor in `widgets/moments`).
 *
 * @param telemetry - The config's `telemetry` block.
 * @param variant - The card's variant.
 */
export function telemetryCardOwed(
  telemetry: TelemetryCardConfig | undefined,
  variant: TelemetryCardVariant
): boolean {
  if (telemetry?.userHasDecided === true) return false;
  if (variant !== 'inform') return true;
  return readChannelNotice(telemetry?.channelNotice)?.cardShown !== true;
}

/**
 * Whether the account link is off by a stored "no". The card shows the link
 * row unchecked then (ADR 261122-133041, "Account link").
 *
 * @param telemetry - The config's `telemetry` block.
 */
export function accountLinkTurnedOff(telemetry: TelemetryCardConfig | undefined): boolean {
  return telemetry?.linkAnalyticsToAccount === false;
}
