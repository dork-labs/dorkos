/**
 * Marketplace install telemetry hook.
 *
 * Thin registration point for a single process-wide telemetry reporter that
 * receives one {@link InstallEvent} per finished install or update (an update
 * reports as an install; uninstall reports nothing). The default is a no-op,
 * so the marketplace installer can call {@link reportInstallEvent}
 * unconditionally without leaking telemetry concerns into the orchestrator.
 *
 * The dorkos.ai reporter (`telemetry-reporter.ts`) plugs in through
 * {@link registerTelemetryReporter} at startup when the install channel is on.
 *
 * @module services/marketplace/telemetry/telemetry-hook
 */

import type { PackageType } from '@dorkos/marketplace';
import type { InstallTelemetrySourceType } from '@dorkos/shared/marketplace-install-telemetry';

/**
 * A single terminal outcome from the marketplace installer pipeline.
 *
 * Emitted exactly once per `install` or `update` operation, regardless of
 * which type-specific flow handled the package. Built by `buildInstallEvent`
 * (`install-event.ts`), which never sees the name the person typed.
 */
export interface InstallEvent {
  /** The resolved package name (e.g. `code-review-suite`), `<local>` or `<unresolved>`. */
  packageName: string;
  /** The marketplace the package was resolved from, or `<direct>`. */
  marketplace: string;
  /**
   * True only when the marketplace is one of the public ones DorkOS ships with,
   * matched by name AND address (`isSeededPublicSource`). Never sent: it decides
   * whether the reporter sends the names as written or hashed (DOR-4993).
   */
  fromPublicMarketplace: boolean;
  /** The package taxonomy bucket, or `unknown` when the install failed before its type was known. */
  type: PackageType | 'unknown';
  /** The terminal outcome of the install pipeline. */
  outcome: 'success' | 'failure' | 'cancelled';
  /** Wall-clock duration of the operation in milliseconds. */
  durationMs: number;
  /** Stable error code when `outcome === 'failure'`. */
  errorCode?: string;
  /**
   * The kind of source the package was installed from (see
   * `INSTALL_TELEMETRY_SOURCE_TYPES`). Only the kind, never a path or URL.
   */
  sourceType: InstallTelemetrySourceType;
}

/**
 * A telemetry reporter receives a single {@link InstallEvent} and persists or
 * forwards it. Reporters must be resilient — any thrown error is swallowed by
 * {@link reportInstallEvent}.
 */
export type TelemetryReporter = (event: InstallEvent) => Promise<void>;

let reporter: TelemetryReporter | null = null;

/**
 * Register the process-wide telemetry reporter. Replaces any previously
 * registered reporter.
 *
 * @param r - The reporter to install.
 */
export function registerTelemetryReporter(r: TelemetryReporter): void {
  reporter = r;
}

/**
 * Report a marketplace install event to the registered reporter.
 *
 * No-op when no reporter is registered. Errors thrown by the reporter are
 * swallowed — telemetry must never fail user operations.
 *
 * @param event - The terminal install event to report.
 */
export async function reportInstallEvent(event: InstallEvent): Promise<void> {
  if (!reporter) return;
  try {
    await reporter(event);
  } catch {
    // Telemetry must never fail user operations.
  }
}

/**
 * Reset the registered reporter to its default (unregistered) state so each
 * test starts from a clean module singleton.
 *
 * @internal Test-only — not part of the public API.
 */
export function _resetTelemetryReporter(): void {
  reporter = null;
}
