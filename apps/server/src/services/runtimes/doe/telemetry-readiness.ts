/**
 * Whether DorkOS's own engine counts as "on" for anonymous usage data
 * (DOR-5695): `app_started`, `workspace_snapshot` and the install group's
 * `$groupidentify` all read this one answer.
 *
 * It reads only what this computer already holds: the settings and the
 * credits picture DorkOS has cached. It never makes a request, so building a
 * usage fact can't reach the network. Anything not known locally counts as
 * no, which is stricter than the runtime's own readiness check: that one says
 * yes before the first credits token or catalog arrives, since the first turn
 * decides then.
 *
 * @module services/runtimes/doe/telemetry-readiness
 */
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';

import { doeCreditsInUse, peekDoeCreditsPick } from './auto-model.js';
import { inspectDoeInference } from './credentials.js';

/** The part of `runtimes.doe` the answer reads. */
export interface DoeTelemetrySettings {
  /** The runtime's own on/off switch. */
  enabled: boolean;
  /** Its own model and source, or `null` when DorkOS picks on credits. */
  inference: DoeInferenceConfig | null;
}

/** Local reads, each defaulting to the real one (tests swap them). */
export interface DoeTelemetryReadinessDeps {
  /** Whether its own inference is set up (`inspectDoeInference`). */
  configured?: (inference: DoeInferenceConfig) => boolean;
  /** Whether new DorkOS chats run on credits. */
  creditsInUse?: () => boolean;
  /** Whether the cached catalog holds a model to pick. */
  creditsPick?: () => boolean;
}

/**
 * Whether DorkOS's engine is on and can run, as far as this computer knows
 * now: switched on, and either its own model is set up, or new chats run on
 * credits and the cached catalog already has a model to pick. Only yes or no
 * leaves; never which of the two made it yes.
 *
 * @param settings - `runtimes.doe`, read now.
 * @param deps - Local reads (tests).
 */
export function doeCountsAsOn(
  settings: DoeTelemetrySettings,
  deps: DoeTelemetryReadinessDeps = {}
): boolean {
  if (!settings.enabled) return false;
  try {
    if (settings.inference) {
      return (deps.configured ?? ((c) => inspectDoeInference(c).configured))(settings.inference);
    }
    if (!(deps.creditsInUse ?? doeCreditsInUse)()) return false;
    return (deps.creditsPick ?? (() => peekDoeCreditsPick() !== null))();
  } catch {
    // A read that fails is not known, and not known counts as no.
    return false;
  }
}
