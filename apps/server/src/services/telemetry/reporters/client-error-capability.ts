/**
 * The app's crash-report intake as the capability the mount serves on
 * `POST /api/errors` (DOR-318, ADR 260713-143958 Phase 6; DOR-4978).
 *
 * The app relays a caught top-level error, a `window` `error` or an
 * `unhandledrejection` here. The body is **never trusted**: only
 * `name`/`message`/`stack` strings within their bounds are read, and the report
 * is rebuilt and scrubbed on the server (`captureClientError`, wired in as
 * `clientErrorDeps`), so a hostile or
 * buggy client cannot smuggle paths, home folders or tokens into the outbound
 * event. The raw message is dropped entirely.
 *
 * **Always accept, never make the client retry.** It answers `202 { ok: true }`
 * for any object body: one the bounds refuse is dropped, not refused. So the
 * body is described as it arrives and read inside the handler. When error
 * reporting is off (no opt-in, or an environment switch) the report is
 * dropped too, behind the same consent gate as the server's own reports.
 *
 * Anyone the session gate let in may report, as on the hand route, a network
 * sign-in included (`handler-rules`, with no rule of its own,
 * `http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * @module services/telemetry/reporters/client-error-capability
 */
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';

/**
 * What the intake reads.
 *
 * @internal Exported for testing.
 */
export interface ClientErrorDeps {
  /** Scrub and send one report, or drop it when crash reports are off (`captureClientError`). */
  readonly capture: (report: { name?: string; message?: string; stack?: string }) => Promise<void>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The crash-report intake, on `/api/errors` (DOR-4978). */
    clientErrorDeps?: ClientErrorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function clientErrorDepsOf(deps: CapabilityDeps): ClientErrorDeps {
  if (!deps.clientErrorDeps) throw new Error('The crash-report intake is unavailable.');
  return deps.clientErrorDeps;
}

/**
 * The fields a report may carry, bounded so an adversarial body costs little.
 * Each is optional because a crash may carry only some; extra keys are dropped.
 */
const ClientErrorBodySchema = z.object({
  name: z.string().max(256).optional(),
  message: z.string().max(4096).optional(),
  stack: z.string().max(20_000).optional(),
});

/** The body as it arrives: read through {@link ClientErrorBodySchema} in the handler. */
const ClientErrorInputSchema = z
  .object({
    name: z.unknown().optional().describe('The error’s constructor name, up to 256 characters.'),
    message: z.unknown().optional().describe('Its message, up to 4,096 characters. Never sent on.'),
    stack: z
      .unknown()
      .optional()
      .describe('Its stack, up to 20,000 characters. Scrubbed before sending.'),
  })
  .catchall(z.unknown());

/** `errors.report`: relay one of the app's crashes for the opted-in crash reports. */
const reportClientErrorCapability = defineCapability({
  id: 'errors.report',
  title: 'Report an app crash',
  description:
    'Relay a crash the app caught (`name`, `message`, `stack`) to DorkOS’s crash reports, ' +
    'when the person turned them on. The server rebuilds and scrubs the report and never ' +
    'sends the message. Always answers 202 with `{ ok: true }`, sent or not: a body outside ' +
    'the bounds is dropped, never refused.',
  tier: 'act',
  area: null,
  areaNote: 'a scrubbed crash report, sent only when the person turned crash reports on',
  input: ClientErrorInputSchema,
  output: z.object({ ok: z.literal(true) }),
  surfaces: { http: { method: 'post', path: '/api/errors', success: 202 } },
  network: 'handler-rules',
  invoke: async (deps, input) => {
    const parsed = ClientErrorBodySchema.safeParse(input);
    // Fire-and-forget: scrubbing and sending must never block or fail the request.
    if (parsed.success) void clientErrorDepsOf(deps).capture(parsed.data);
    return { ok: true as const };
  },
});

/** The crash-report intake, on `/api/errors` on every server. */
export const clientErrorDomain: CapabilityDomain = {
  name: 'errors',
  assertDeps: clientErrorDepsOf,
  capabilities: [reportClientErrorCapability],
};
