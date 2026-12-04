/**
 * @module features/telemetry-consent
 *
 * First-run telemetry invitation. Asks about the Tier 1 channels, which are
 * opt-in today (daily anonymous heartbeat, marketplace install counts and
 * feature-usage events, all off until the person says yes; ADR 260727-182651),
 * previews an example payload for each, then records the shared
 * `telemetry.userHasDecided` flag so the disclosure never reappears. Shown as a
 * one-time modal by the moments rail (`widgets/moments`); it used to be an
 * app-wide banner, which asked a yes/no question in a surface built for standing
 * conditions and could sit there unanswered for weeks.
 */
export { TelemetryConsentMoment } from './ui/TelemetryConsentMoment';
