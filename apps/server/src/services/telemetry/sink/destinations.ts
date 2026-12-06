/**
 * Where consented telemetry goes (DOR-5000).
 *
 * Today that is the built-in destination alone, chosen by the operator's
 * `DORKOS_TELEMETRY_SINK`:
 *
 * - unset or `dorkos`: DorkOS's own ingest at dorkos.ai, as before;
 * - `posthog`: the operator's own PostHog, straight from this server, using
 *   `DORKOS_POSTHOG_HOST` and `DORKOS_POSTHOG_KEY`;
 * - `none`: nowhere.
 *
 * Every doubtful case fails closed to no destination, never back to dorkos.ai:
 * `posthog` without a usable host or key, and a value this list does not know.
 * Each of those comes back with a warning for the operator.
 *
 * The kill switches (`DO_NOT_TRACK`, `DORKOS_TELEMETRY_DISABLED`) are not read
 * here: the dispatcher checks them before it asks where to send.
 *
 * @module services/telemetry/sink/destinations
 */
import { TELEMETRY_SINK_VALUES, type TelemetrySinkEnv } from './sink-env.js';

/** DorkOS's own ingest at dorkos.ai. */
export interface DorkosDestination {
  readonly id: 'dorkos';
  readonly format: 'dorkos';
}

/** An operator's own PostHog project, reached through its `/batch/` API. */
export interface PosthogDestination {
  readonly id: string;
  readonly format: 'posthog';
  /** The PostHog origin (no trailing slash), e.g. `https://eu.i.posthog.com`. */
  readonly host: string;
  /** The project API key. Sent in the request body only, never printed. */
  readonly key: string;
}

/** One place telemetry can go. */
export type TelemetryDestination = DorkosDestination | PosthogDestination;

/** The destinations in force, and a warning for the operator when a setting was refused. */
export interface ResolvedDestinations {
  readonly destinations: readonly TelemetryDestination[];
  readonly warning?: string;
}

/**
 * The origin of a PostHog host the operator set, or `null` when it is not a
 * plain `http(s)` origin: a path, a query, a fragment or embedded credentials
 * are refused, so a key never lands somewhere the operator did not mean.
 *
 * @param raw - `DORKOS_POSTHOG_HOST` as set.
 */
export function parsePosthogHost(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return url.origin;
}

/**
 * The built-in destination the environment asks for.
 *
 * @param env - The sink variables, as set.
 */
export function resolveBuiltInDestinations(env: TelemetrySinkEnv): ResolvedDestinations {
  const sink = env.DORKOS_TELEMETRY_SINK?.trim().toLowerCase() || 'dorkos';
  if (!(TELEMETRY_SINK_VALUES as readonly string[]).includes(sink)) {
    return {
      destinations: [],
      warning: `DORKOS_TELEMETRY_SINK must be one of ${TELEMETRY_SINK_VALUES.join(', ')}. Telemetry is not sent anywhere until it is.`,
    };
  }
  if (sink === 'none') return { destinations: [] };
  if (sink === 'dorkos') return { destinations: [{ id: 'dorkos', format: 'dorkos' }] };

  const host = env.DORKOS_POSTHOG_HOST ? parsePosthogHost(env.DORKOS_POSTHOG_HOST) : null;
  const key = env.DORKOS_POSTHOG_KEY?.trim();
  if (!host || !key) {
    return {
      destinations: [],
      warning:
        'DORKOS_TELEMETRY_SINK=posthog needs DORKOS_POSTHOG_HOST (an http or https address with no path) and DORKOS_POSTHOG_KEY. Telemetry is not sent anywhere until both are set.',
    };
  }
  const destinations = [{ id: 'env-posthog', format: 'posthog', host, key } as const];
  if (new URL(host).protocol === 'http:' && !isLoopbackHost(host)) {
    return {
      destinations,
      warning: `DORKOS_POSTHOG_HOST is a plain http address on another machine (${host}). Telemetry and the project key cross the network unencrypted.`,
    };
  }
  return { destinations };
}

/** Whether an origin names this computer: `localhost`, `127.x.x.x` or `::1`. */
function isLoopbackHost(origin: string): boolean {
  const { hostname } = new URL(origin);
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}
