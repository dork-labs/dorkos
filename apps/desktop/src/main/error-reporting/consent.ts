import { resolveTelemetryConsent, type TelemetryEnv } from '@dorkos/shared/telemetry-consent';

import type { UserConfigFile } from '../user-config';

/** The slice of `config.json` the desktop crash reporter reads; untrusted, like the rest. */
export type DesktopTelemetryConfig = Pick<UserConfigFile, 'telemetry'>;

/**
 * Whether the desktop main process may send a crash report now (DOR-5012).
 *
 * Read from the same state the server reads for its own crash reports, never
 * from a default of the shell's: `telemetry.errorReporting` in the same
 * `config.json`, folded through the same env kill switches
 * (`resolveTelemetryConsent`), with the environment the server child is given.
 * No file, or one nobody can parse, is a no.
 *
 * The desktop shell sends only to the dorkos.ai ingest, so it also needs
 * dorkos.ai to be where telemetry goes, read the way the server resolves its
 * built-in destination: `DORKOS_TELEMETRY_SINK`, when set, must be `dorkos`;
 * unset, the owner must not have turned dorkos.ai off
 * (`telemetry.destinations.alsoSendToDorkos`). Anything else sends nothing,
 * the same as a CLI crash report.
 *
 * @param config - The parsed `config.json`, or `null` when there is none.
 * @param env - The environment the server child gets: this process's, plus
 *   the kill switches the login shell exports.
 */
export function desktopErrorReportingAllowed(
  config: DesktopTelemetryConfig | null,
  env: TelemetryEnv
): boolean {
  const telemetry = config?.telemetry;
  if (!resolveTelemetryConsent(telemetry?.errorReporting === true, env)) return false;
  const rawSink = env.DORKOS_TELEMETRY_SINK;
  const sink = typeof rawSink === 'string' ? rawSink.trim().toLowerCase() : '';
  if (sink !== '') return sink === 'dorkos';
  return telemetry?.destinations?.alsoSendToDorkos !== false;
}
