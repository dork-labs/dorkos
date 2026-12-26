/**
 * The server's own reading of the link-telemetry opt-in: live config plus the
 * server env kill switches. Kept apart from `link-telemetry.ts`, which the
 * `dorkos cloud` CLI also imports and which stays free of the config singleton.
 *
 * @module services/core/auth/link-telemetry-config
 */
import { resolveAccountLinkConsent } from '@dorkos/shared/telemetry-consent';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { channelDefaultHere } from '../../../lib/distribution/channel-default.js';
import { env } from '../../../env.js';
import { configManager } from '../config-manager.js';
import { resolveLinkTelemetryInstanceId } from './link-telemetry.js';

/** This server's kill switches. */
function killSwitches() {
  return {
    DO_NOT_TRACK: env.DO_NOT_TRACK,
    DORKOS_TELEMETRY_DISABLED: env.DORKOS_TELEMETRY_DISABLED,
  };
}

/**
 * Whether a link started now would carry this install's usage-data id: the
 * account-link rule, including the per-build default's (ADR 261122-133041).
 */
export function linkCarriesTelemetryId(): boolean {
  return resolveAccountLinkConsent(
    configManager.get('telemetry'),
    killSwitches(),
    channelDefaultHere()
  );
}

/**
 * Default telemetry-instance-id resolver backed by the live config + server env.
 * Returns the anonymous per-install id only when the account link is in force
 * (`resolveAccountLinkConsent`: it follows usage sharing) and no env kill switch is set;
 * otherwise `undefined`, so the descriptor omits it.
 */
export function resolveConfiguredLinkTelemetryInstanceId(): Promise<string | undefined> {
  return resolveLinkTelemetryInstanceId({
    linkAnalyticsToAccount: linkCarriesTelemetryId(),
    dorkHome: resolveDorkHome(),
    env: killSwitches(),
  });
}
