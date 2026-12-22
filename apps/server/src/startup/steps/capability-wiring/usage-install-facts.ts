/**
 * Live install facts for the usage channel, read each time they are asked:
 * whether DorkOS's engine counts as on (DOR-5695), and the install group's
 * facts for `$groupidentify` (DOR-5009). Local state only.
 *
 * @module startup/steps/capability-wiring/usage-install-facts
 */
import type { InstallGroupSet } from '@dorkos/shared/telemetry-group-identify';

import { currentDistribution } from '../../../lib/distribution/index.js';
import { SERVER_VERSION } from '../../../lib/version.js';
import { configManager } from '../../../services/core/config-manager.js';
import { doeCountsAsOn, type DoeTelemetrySettings } from '../../../services/runtimes/doe/index.js';
import { installGroupFacts } from '../../../services/telemetry/reporters/install-group.js';
import { installChannelOf } from '../../../services/telemetry/reporters/lifecycle-events.js';

/**
 * Whether DorkOS's engine counts as on right now, by local state only
 * ({@link doeCountsAsOn}). The one answer `app_started`, `workspace_snapshot`
 * and the install group share.
 *
 * @param readSettings - Reads `runtimes.doe` (tests); defaults to live settings.
 */
export function doeOnNow(
  readSettings: () => DoeTelemetrySettings = () => configManager.get('runtimes').doe
): boolean {
  try {
    return doeCountsAsOn(readSettings());
  } catch {
    // Settings that can't be read are not known, and not known counts as no.
    return false;
  }
}

/**
 * This install's group facts now, for a linked install's `$groupidentify`.
 *
 * @param readSettings - Reads `runtimes.doe` (tests); defaults to live settings.
 */
export function liveInstallGroupFacts(readSettings?: () => DoeTelemetrySettings): InstallGroupSet {
  return installGroupFacts({
    platform: process.platform,
    arch: process.arch,
    version: SERVER_VERSION,
    channel: installChannelOf(currentDistribution().kind),
    runtimes: configManager.get('runtimes'),
    doeOn: doeOnNow(readSettings),
  });
}
