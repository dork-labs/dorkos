import { z } from 'zod';

import { TimestampSchema } from './primitives.js';

/**
 * `POST /v1/instances/analytics/forget`: a linked computer asks DorkOS Cloud
 * to forget its own install's usage data.
 *
 * **Who may ask.** A linked machine, with its own instance API key, and
 * nothing else: a machine forgets only itself. A person's session is not an
 * instance key and is answered `401` `unauthenticated`.
 *
 * **The id must be the caller's own.** The service acts only when
 * `telemetryInstanceId` matches the id recorded for this instance key when it
 * was linked. Any other id, including another install's on the same account,
 * forgets nothing and is answered `not_linked`, so the answer never says
 * whether that id belongs to anyone.
 *
 * **What is forgotten.** That one install's analytics, and nothing more. The
 * account's person, and every other install merged onto that person, stay.
 * The merged person is never deleted.
 *
 * **Answered `202`** with {@link InstanceAnalyticsForgetResponseSchema}.
 * `requested` means the service has durably taken the request and retries
 * until the data is gone. `not_linked` means nothing is recorded for this id
 * against this instance key, and the app falls back to the forget path it
 * uses when it is not linked.
 *
 * **Refusals.** `400` `malformed_request` when the body does not match this
 * schema; `401` `unauthenticated` without a usable instance key; `429`
 * `rate_limited` with `retryAfterMs` when the machine asks too often. Each is
 * the standard problem shape (`ProblemSchema`).
 */
export const InstanceAnalyticsForgetRequestSchema = z
  .object({
    telemetryInstanceId: z
      .string()
      .min(1)
      .max(200)
      .describe(
        'This install`s anonymous per-install telemetry id, the same one the device-link descriptor carries. Acted on only when it matches the id recorded for the calling instance key.'
      ),
  })
  .describe(
    'A linked machine asking to forget its own install`s analytics. Instance API key only; answered 202.'
  );

/** A linked machine asking to forget its own install's analytics. */
export type InstanceAnalyticsForgetRequest = z.infer<typeof InstanceAnalyticsForgetRequestSchema>;

/**
 * The answer to `POST /v1/instances/analytics/forget`, sent with `202`.
 *
 * - `requested`: the service durably removes that one install's analytics and
 *   retries until done. The account's person and its other installs stay.
 * - `not_linked`: nothing is recorded for this id against the calling
 *   instance key, so the app falls back to its unlinked forget path.
 *
 * Neither answer deletes the merged person.
 */
export const InstanceAnalyticsForgetResponseSchema = z
  .object({
    status: z
      .enum(['requested', 'not_linked'])
      .describe(
        '`requested`: the service removes this install`s analytics and retries until done. `not_linked`: the app falls back to its unlinked forget path.'
      ),
    requestedAt: TimestampSchema.describe('When the service took the request.'),
  })
  .describe(
    'Whether the service took the request to forget this install`s analytics. Never deletes the merged person.'
  );

/** Whether the service took the request to forget this install's analytics. */
export type InstanceAnalyticsForgetResponse = z.infer<typeof InstanceAnalyticsForgetResponseSchema>;
