/**
 * The Transport slice for the owner's telemetry destinations (DOR-5000): where
 * consented usage data goes, read and changed in Settings → Privacy & Data →
 * Advanced.
 *
 * Every call is the person's own. A change that needs "Confirm it's you" (an
 * add, a change that sends more or somewhere new, turning dorkos.ai back on)
 * waits on the sheet inside the call and answers with what the change itself
 * answered. A cancel rejects with `code: 'step_up_required'`, having changed
 * nothing. No answer carries a secret.
 *
 * @module shared/transport-telemetry-destinations
 */
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationTestResult,
  TelemetryDestinationUpdateInput,
  TelemetryDestinationView,
  TelemetrySinkView,
} from './telemetry-destinations.js';

/** The telemetry destination methods every Transport implements. */
export interface TelemetryDestinationsTransport {
  /** Where usage data goes on this server, and what decides it. */
  getTelemetrySinkView(): Promise<TelemetrySinkView>;

  /**
   * Add a destination.
   *
   * @param input - Its format, address and any secret, typed once.
   */
  addTelemetryDestination(input: TelemetryDestinationAddInput): Promise<TelemetryDestinationView>;

  /**
   * Rename a destination, turn it on or off, or change where it sends.
   *
   * @param input - Its id and the fields to change.
   */
  updateTelemetryDestination(
    input: TelemetryDestinationUpdateInput
  ): Promise<TelemetryDestinationView>;

  /**
   * Remove a destination and every key saved for it.
   *
   * @param id - The destination's id.
   */
  removeTelemetryDestination(id: string): Promise<void>;

  /**
   * Send one test event to one saved destination.
   *
   * @param id - The destination's id.
   */
  testTelemetryDestination(id: string): Promise<TelemetryDestinationTestResult>;

  /**
   * Whether consented usage data also goes to dorkos.ai.
   *
   * @param alsoSendToDorkos - On or off.
   */
  setTelemetryBuiltInDestination(alsoSendToDorkos: boolean): Promise<TelemetrySinkView>;
}
