/**
 * The Transport slice for "Forget this install" (DOR-5010), in Settings ›
 * Privacy & data: read whether the row shows, and forget this install.
 *
 * A forget never throws for a refusal: it answers `ok: false` with why, having
 * changed nothing.
 *
 * @module shared/transport-telemetry-forget
 */
import type { TelemetryForgetResult, TelemetryForgetStatus } from './telemetry-forget.js';

/** The "Forget this install" methods every Transport implements. */
export interface TelemetryForgetTransport {
  /** Whether the row shows, whether a link to an account turns it off, and when it last ran. */
  getTelemetryForgetStatus(): Promise<TelemetryForgetStatus>;

  /** Give this install a new anonymous id and ask dorkos.ai to delete the old one's data. */
  forgetTelemetryInstall(): Promise<TelemetryForgetResult>;
}
