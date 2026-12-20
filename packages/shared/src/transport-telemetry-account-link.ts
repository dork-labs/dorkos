/**
 * The Transport slice for the account link (DOR-5723), in Settings › Privacy &
 * data: whether the next link to a DorkOS account also ties usage data.
 *
 * @module shared/transport-telemetry-account-link
 */
import type { TelemetryAccountLink } from './telemetry-account-link.js';

/** The account-link method every Transport implements. */
export interface TelemetryAccountLinkTransport {
  /** The stored choice, and whether a yes waits for this computer's next link. */
  getTelemetryAccountLink(): Promise<TelemetryAccountLink>;

  /**
   * Store the owner's choice. Turning it on waits for "Confirm it's you". Nothing is sent until
   * the next account link.
   */
  setTelemetryAccountLink(on: boolean): Promise<TelemetryAccountLink>;
}
