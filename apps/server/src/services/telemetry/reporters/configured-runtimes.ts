/**
 * Which agent runtimes are on, the one rule `app_started` (as a count),
 * `workspace_snapshot` (`runtimesConfigured`) and `$groupidentify`
 * (`runtimeKinds`) all share (DOR-5695): Claude Code always, Codex and
 * OpenCode when enabled, and DorkOS's own engine when it counts as on.
 *
 * @module services/telemetry/reporters/configured-runtimes
 */
import type { TelemetryRuntime } from '@dorkos/shared/telemetry-product-events';

/** The runtime switches the list reads. */
export interface RuntimeSwitches {
  /** `runtimes.codex.enabled`. */
  codex: { enabled: boolean };
  /** `runtimes.opencode.enabled`. */
  opencode: { enabled: boolean };
}

/**
 * The runtimes that are on, in a fixed order, each at most once.
 *
 * @param runtimes - The Codex and OpenCode settings, read now.
 * @param doeOn - Whether DorkOS's engine counts as on: switched on and able to
 *   run, by local state only (`doeCountsAsOn` in the runtime's folder).
 */
export function configuredRuntimes(runtimes: RuntimeSwitches, doeOn: boolean): TelemetryRuntime[] {
  return [
    'claude-code',
    ...(runtimes.codex.enabled ? (['codex'] as const) : []),
    ...(runtimes.opencode.enabled ? (['opencode'] as const) : []),
    ...(doeOn ? (['doe'] as const) : []),
  ];
}
