/**
 * The `config_get` snapshot: the allowlisted config, with each telemetry switch
 * shown as it is in force (DOR-4406).
 *
 * A stored switch is not always the truth. A Tier 1 channel nobody has answered
 * for sends nothing whatever the file says, and `DO_NOT_TRACK` or
 * `DORKOS_TELEMETRY_DISABLED` turn every channel off. An agent reading the
 * stored flags would tell a person telemetry is on when nothing is sent, so
 * `telemetry` carries the values in force (the same helper every sender reads)
 * and `telemetrySource` says what is stored and whether the environment
 * forces everything off.
 *
 * @module services/core/operator/config-get/config-get-snapshot
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import {
  TELEMETRY_SWITCHES,
  effectiveTelemetrySwitches,
  isTelemetryDisabledByEnv,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';
import { env } from '../../../../env.js';
import { channelDefaultHere } from '../../../../lib/distribution/channel-default.js';
import { sanitizedConfigSnapshot } from '../config-patch.js';

/** What `config_get` tells an agent it returns; the capability's description. */
export const CONFIG_GET_DESCRIPTION =
  'Get the DorkOS user configuration snapshot (an allowlisted view of the stored config.json): ' +
  'sidebar/status-bar prefs, scheduler, logging, mesh scan roots, telemetry choices, runtimes, ' +
  'workspace and server paths, and more. Left out: every secret (tunnel auth token, tunnel auth, ' +
  'MCP api key, cloud instance token), every credential reference (the providers map and the Codex ' +
  'credentialRef), and the linked account label. In their place you get boolean *Configured flags ' +
  'plus providersConfigured (the provider ids that have a credential), so you can see what is set up ' +
  'without seeing where the material lives. The telemetry switches show what is in force: off until ' +
  'the person has answered, and off when DO_NOT_TRACK or DORKOS_TELEMETRY_DISABLED is set. ' +
  'telemetrySource.stored holds the stored values, and telemetrySource.offByEnvironment says ' +
  'whether the environment turns every channel off. linkAnalyticsToAccount only takes effect ' +
  'while this computer is linked to a DorkOS account.';

/** Where the telemetry switches shown in `telemetry` come from. */
export interface TelemetrySource {
  /** The switches as stored in config.json, before the answer rule and env kill switches. */
  stored: Record<string, unknown>;
  /** True when `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED` turns every channel off. */
  offByEnvironment: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Build the `config_get` payload: {@link sanitizedConfigSnapshot}, with each
 * disclosed telemetry switch replaced by its value in force, plus a
 * `telemetrySource` block naming the stored values.
 *
 * Every switch in `TELEMETRY_SWITCHES` is one the disclosure projection
 * exposes, so this reveals nothing the snapshot would not. A switch with no
 * stored value is still shown in force, and left out of `telemetrySource.stored`.
 *
 * @param config - The stored config. Left out, {@link sanitizedConfigSnapshot} reads the live store.
 * @param telemetryEnv - The env record holding the kill switches. Defaults to the server's parsed env.
 * @returns A fresh object safe to serialize to an untrusted caller.
 */
export function configGetSnapshot(
  config?: UserConfig,
  telemetryEnv: TelemetryEnv = {
    DO_NOT_TRACK: env.DO_NOT_TRACK,
    DORKOS_TELEMETRY_DISABLED: env.DORKOS_TELEMETRY_DISABLED,
  }
): Record<string, unknown> {
  const snapshot = sanitizedConfigSnapshot(config);
  const disclosed = snapshot.telemetry;
  if (!isRecord(disclosed)) return snapshot;

  const inForce = effectiveTelemetrySwitches(disclosed, telemetryEnv, channelDefaultHere());
  const telemetry: Record<string, unknown> = { ...disclosed };
  const stored: Record<string, unknown> = {};
  for (const name of TELEMETRY_SWITCHES) {
    // Every switch is shown as it is in force, stored or not: a new install
    // stores no account link, and it is still a no while the default is off.
    telemetry[name] = inForce[name];
    if (name in disclosed) stored[name] = disclosed[name];
  }
  const telemetrySource: TelemetrySource = {
    stored,
    offByEnvironment: isTelemetryDisabledByEnv(telemetryEnv),
  };
  return { ...snapshot, telemetry, telemetrySource };
}
