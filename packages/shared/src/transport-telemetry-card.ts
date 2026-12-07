/**
 * The Transport slice for the first-run sharing card's report (ADR
 * 261122-133041): the card says it rendered, with the viewing browser's
 * region signals, and the server records it in `telemetry.channelNotice`.
 *
 * @module shared/transport-telemetry-card
 */
import type { ChannelNotice, RegionSignals } from './telemetry-consent.js';

/** The card's report. */
export interface TelemetryCardTransport {
  /**
   * Say the per-build sharing card rendered in this window. Returns the record
   * the server now holds, or `null` when it recorded nothing (the default is
   * off, a kill switch is on, or the person already answered).
   */
  reportTelemetryCardShown(browser: RegionSignals): Promise<ChannelNotice | null>;
}
