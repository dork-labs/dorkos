/**
 * Where usage data goes on this server, as Settings shows it (DOR-5000).
 *
 * Read by `GET /api/telemetry-destinations`. It says what the environment
 * decides, so the app can lock those rows and say why:
 *
 * - `builtIn`: dorkos.ai, the environment's PostHog, or none, and whether
 *   `DORKOS_TELEMETRY_SINK` set it (then `alsoSendToDorkos` does nothing);
 * - `defaultOverride`: `DORKOS_TELEMETRY_DEFAULT=off` is in force;
 * - `killSwitch`: `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED` stops everything;
 * - `envPosthog`: the environment's PostHog host, and whether a key is set,
 *   never the key;
 * - `destinations`: the owner's own, never a secret.
 *
 * @module services/telemetry/sink/telemetry-sink-view
 */
import { isTelemetryDisabledByEnv } from '@dorkos/shared/telemetry-consent';
import type { TelemetrySinkView } from '@dorkos/shared/telemetry-destinations';

import { isEnvSinkSet, parsePosthogHost } from './destinations.js';
import type { TelemetryDestinationStore } from './destination-store.js';
import type { TelemetryDispatchEnv } from './telemetry-dispatch.js';

/**
 * The view, from the environment and the store.
 *
 * @param env - The kill switches and sink variables, as set.
 * @param store - The owner's destinations.
 * @param defaultOverride - Whether `DORKOS_TELEMETRY_DEFAULT=off` is in force.
 */
export async function telemetrySinkView(
  env: TelemetryDispatchEnv,
  store: TelemetryDestinationStore,
  defaultOverride: boolean
): Promise<TelemetrySinkView> {
  const sink = env.DORKOS_TELEMETRY_SINK?.trim().toLowerCase() ?? '';
  const fromEnv = isEnvSinkSet(env);
  const value = !fromEnv
    ? store.alsoSendToDorkos()
      ? 'dorkos'
      : 'none'
    : sink === 'dorkos' || sink === 'posthog'
      ? sink
      : 'none';
  return {
    builtIn: fromEnv
      ? { value, source: 'env', envVar: 'DORKOS_TELEMETRY_SINK' }
      : { value, source: 'config' },
    defaultOverride,
    killSwitch: isTelemetryDisabledByEnv(env),
    envPosthog:
      fromEnv && sink === 'posthog'
        ? {
            host: env.DORKOS_POSTHOG_HOST ? parsePosthogHost(env.DORKOS_POSTHOG_HOST) : null,
            keySet: (env.DORKOS_POSTHOG_KEY?.trim() ?? '') !== '',
          }
        : null,
    destinations: await store.views(),
  };
}
