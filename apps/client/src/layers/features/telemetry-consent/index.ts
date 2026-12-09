/**
 * @module features/telemetry-consent
 *
 * The first-run sharing card, in three variants (ADR 261122-133041):
 *
 * - `opt-in` ({@link TelemetryConsentMoment}): the invitation, on every build
 *   whose per-build default is off (source builds, `DORKOS_TELEMETRY_DEFAULT=off`,
 *   a kill switch). Every channel is off until the
 *   person says yes (ADR 260727-182651).
 * - `inform` ({@link TelemetryInformMoment}): an official build outside the
 *   gated regions, where sharing is on by default once the card has shown.
 * - `choice` ({@link TelemetryChoiceMoment}): an official build in, or maybe
 *   in, the EU, EEA, UK or Switzerland. Two equal buttons.
 *
 * Shown as a one-time modal by the moments rail (`widgets/moments`), which
 * picks the variant with {@link telemetryCardVariant}.
 */
export { TelemetryConsentMoment } from './ui/TelemetryConsentMoment';
export { TelemetryInformMoment } from './ui/TelemetryInformMoment';
export { TelemetryChoiceMoment } from './ui/TelemetryChoiceMoment';
export {
  accountLinkTurnedOff,
  browserRegionSignals,
  telemetryCardOwed,
  telemetryCardVariant,
  type TelemetryCardConfig,
  type TelemetryCardVariant,
} from './model/card-variant';
