/**
 * The environment variables that choose where telemetry goes, and the
 * operator's override of the per-build default (DOR-5000).
 *
 * A fragment of the server's env schema, spread into `serverEnvSchema` in
 * `env.ts`. Every value stays a raw string on purpose: a typo here must never
 * stop the server from starting. The readers fail closed instead. An unknown
 * sink sends nowhere (`services/telemetry/sink/destinations.ts`), and an
 * unknown default is ignored with a warning (`lib/distribution/channel-default.ts`).
 *
 * @module services/telemetry/sink/sink-env
 */
import { z } from 'zod';

/** The values `DORKOS_TELEMETRY_SINK` accepts. */
export const TELEMETRY_SINK_VALUES = ['dorkos', 'posthog', 'none'] as const;

/** One of {@link TELEMETRY_SINK_VALUES}. */
export type TelemetrySinkValue = (typeof TELEMETRY_SINK_VALUES)[number];

/** The variables, as `serverEnvSchema` declares them. */
export const telemetrySinkEnvShape = {
  // Where consented telemetry goes. `dorkos` (the default) sends it to
  // dorkos.ai; `posthog` sends it straight to the operator's own PostHog
  // (DORKOS_POSTHOG_HOST + DORKOS_POSTHOG_KEY, both required, or nothing is
  // sent); `none` sends it nowhere. DO_NOT_TRACK still stops everything.
  DORKOS_TELEMETRY_SINK: z.string().optional(),
  DORKOS_POSTHOG_HOST: z.string().optional(),
  DORKOS_POSTHOG_KEY: z.string().optional(),
  // `off` turns this build's per-build telemetry default off, so every channel
  // waits for a person's own yes. Any other value is ignored with a warning.
  DORKOS_TELEMETRY_DEFAULT: z.string().optional(),
};

/** The parsed values of {@link telemetrySinkEnvShape}. */
export type TelemetrySinkEnv = Readonly<
  Partial<Record<keyof typeof telemetrySinkEnvShape, string | undefined>>
>;
