/**
 * The Transport slice for "Forget this install" (DOR-5010), in Settings ›
 * Privacy & data: read whether the row shows, and forget this install.
 *
 * A forget never throws for a refusal: it answers `ok: false` with why, and the
 * id stays as it was.
 *
 * @module shared/transport-telemetry-forget
 */
import type { TelemetryForgetResult, TelemetryForgetStatus } from './telemetry-forget.js';

/** The "Forget this install" methods every Transport implements. */
export interface TelemetryForgetTransport {
  /** Whether the row shows, how this computer stands with an account, and when it last ran. */
  getTelemetryForgetStatus(): Promise<TelemetryForgetStatus>;

  /** Give this install a new anonymous id and ask for the old one's data to be deleted. */
  forgetTelemetryInstall(): Promise<TelemetryForgetResult>;
}
