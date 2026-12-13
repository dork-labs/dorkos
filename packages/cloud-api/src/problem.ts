import { z } from 'zod';

import { HttpsUrlSchema, IdSchema, TimestampSchema } from './primitives.js';
import { PublishProblemFieldsSchema } from './publish.js';

/**
 * Every machine-readable failure code this contract can return.
 *
 * These are mechanism, not catalog: they name what went wrong with a request,
 * which is a property of the protocol and is published on purpose. Nothing here
 * names a plan, a model, a supplier or an amount.
 *
 * Two request-shape codes answer two different facts, so a client can tell
 * whether the thing a request was about exists without parsing the path:
 *
 *   - `malformed_identifier`: **the address named nothing.** An identifier in
 *     the path is not one the service could ever have issued
 *     (`GET /v1/seats/not-an-id`). There is no such thing to talk about, so the
 *     honest sentence is that it does not exist.
 *   - `malformed_request`: **the address resolves, and the request to it could
 *     not be read.** A bad cursor, limit, window, period or body, including an
 *     identifier carried in the query or the body (`GET /v1/usage?from=nonsense`,
 *     `GET /v1/seats/{seatId}/inbox?cursor=stale`). A corrected request can
 *     succeed.
 *
 * `not_found` is the third answer beside them: a well-formed identifier that
 * names nothing the caller can see.
 *
 * `malformed_identifier` arrived after `malformed_request`. A service that
 * predates it sends `malformed_request` for both facts, so a client that meets
 * `malformed_request` from an older service cannot rule out the first fact.
 *
 * Three codes are the front door's answers for a person's DorkOS in the cloud
 * (a hub), sent on the hub's own address rather than under `/v1`:
 *
 *   - `sign_in_required` (`401`): the request needs the owner's sign-in and
 *     carries none the front door accepts. `actionUrl` says where to go to
 *     sign in. The web app, meeting it, sends the whole page (a top-level
 *     navigation) through sign-in again; it never signs in inside a frame or a
 *     background request. Following `actionUrl` needs an app that reads it.
 *   - `hub_starting_failed` (`503`): the front door woke the hub for this
 *     request and it did not start. Sent with a `Retry-After` header and
 *     `retryAfterMs`.
 *   - `hub_unavailable` (`503`): the hub cannot take this request now, and the
 *     front door will not wake it for this caller now: it is asleep and the
 *     request is not one that wakes it, or the request's reason has met its
 *     start cap (`hub-wake.ts`), or it cannot be reached. Sent with a
 *     `Retry-After` header and `retryAfterMs`.
 *
 * Six codes are DorkOS Publish's (`publish.ts`, which lists each one's
 * status and the fields it adds): `page_changed`, `source_changed`,
 * `not_publishable`, `publish_limit`, `approval_unavailable` and
 * `sharing_off`. `sharing_off` (`501`, "Sharing pages is off.") answers only
 * a call that widens who may open a page (turning the password or the link
 * on, a new password, adding to the list), a commit, pin or unpin that
 * changes what a page with a way in shows, or, once approvals exist, a
 * person approving one of those. Asking for an approval never answers it.
 * Unsharing and taking a page down never answer it.
 *
 * One more is DorkOS Cloud's answer to a machine asking for its Publish key
 * (`publish-credential.ts`): `publish_not_enabled` (`403`), DorkOS Publish is
 * not open to this account. It is one answer whatever the reason, and says
 * nothing about whether the account has published before.
 *
 * And one is both's: `plan_required` (`403`), publishing needs an active plan
 * this account does not have now. DorkOS Cloud answers it when a machine asks
 * for its Publish key, and DorkOS Publish answers it to a write (an upload, a
 * commit, a change that shows a page to more people or shows them something
 * new) once the account's plan has lapsed. Pages already published stay up,
 * and reading them, or narrowing who may open them, is never refused with it.
 * It names no plan and adds no field.
 *
 * A reader that parses with this package from before these codes (its
 * client included) does not read them as a `Problem`, because the code is not
 * one it knows, and sees a plain error for the status. The web app on a
 * hub's address reads any code, so an older app shows the refusal's own
 * `title` and `detail`.
 */
export const ProblemCodeSchema = z
  .enum([
    // Authentication and authorization.
    'unauthenticated',
    'invalid_token',
    'expired_token',
    'forbidden',
    'scope_required',
    // Request shape. `malformed_request`: the request about a real thing could
    // not be read. `malformed_identifier`: the address named nothing at all.
    'malformed_request',
    'malformed_identifier',
    'unsupported_wire_version',
    'not_found',
    'conflict',
    'precondition_failed',
    'rate_limited',
    // Seats, orgs and identity.
    'person_seat_required',
    'seat_unavailable',
    'handle_taken',
    'handle_reserved',
    'handle_tombstoned',
    'claim_not_approved',
    'inbox_full',
    // Entitlement and balance refusals.
    'entitlement_required',
    'balance_exhausted',
    'quota_exceeded',
    'topup_below_minimum',
    'first_purchase_cap',
    // No longer sent: it belonged to the withdrawn refunds route. Kept because
    // removing a member narrows a published type, which is a `/v2` change.
    'refund_window_closed',
    // Remote access.
    'enrolment_required',
    'remote_disabled',
    'address_unavailable',
    // Hosted communities.
    'community_name_taken',
    'community_name_reserved',
    'import_too_large',
    // The front door of a person's DorkOS in the cloud (`front-door.ts`).
    'sign_in_required',
    'hub_starting_failed',
    'hub_unavailable',
    // DorkOS Publish (`publish.ts`).
    'page_changed',
    'source_changed',
    'not_publishable',
    'publish_limit',
    'approval_unavailable',
    'sharing_off',
    // A machine asking DorkOS Cloud for its Publish key (`publish-credential.ts`).
    'publish_not_enabled',
    // Publishing needs an active plan: both of the above.
    'plan_required',
    // The server's own faults.
    'internal_error',
    'temporarily_unavailable',
  ])
  .describe(
    'The machine-readable failure code. Codes describe the mechanism of a refusal and never identify a plan, a model or a supplier. `malformed_identifier` means the address named nothing: an identifier in the path is not one the service could have issued. `malformed_request` means the address resolves and the request to it (a cursor, limit, window, period or body, including an identifier in the query or body) could not be read. A service older than `malformed_identifier` sends `malformed_request` for both.'
  );

/** A machine-readable failure code from {@link ProblemCodeSchema}. */
export type ProblemCode = z.infer<typeof ProblemCodeSchema>;

/**
 * The single error envelope every endpoint in this contract returns.
 *
 * A response is either the route's success schema or this. There is no third
 * shape and no per-route error type, so a client writes one failure path.
 *
 * `requiredPlanId` is present only on a refusal a subscription would lift. It
 * is an opaque identifier paired with a server-supplied display string: the
 * client renders what it is given and never switches on the value, and no
 * amount ever appears here.
 *
 * `actionUrl` is the other half of a refusal a person can do something about:
 * the page, supplied by the service, where they can do it (raise an allowance,
 * add credit, contact the host). The client opens it as given, beside `title`
 * and `detail`, and never builds one itself. It is `https:` only, and both it and
 * `actionLabel` are dropped rather than failing the parse when malformed: a bad
 * link must never cost a person the refusal's own words.
 */
export const ProblemSchema = z
  .object({
    code: ProblemCodeSchema,
    status: z
      .number()
      .int()
      .min(400)
      .max(599)
      .describe('The HTTP status that accompanied this problem.'),
    title: z.string().describe('A short, human-readable summary, safe to show a person.'),
    detail: z
      .string()
      .optional()
      .describe('A longer explanation of this specific occurrence, safe to show a person.'),
    instance: IdSchema.optional().describe(
      'An opaque request identifier to quote when reporting the failure.'
    ),
    retryAfterMs: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('How long to wait before retrying, when the failure is transient.'),
    requiredPlanId: IdSchema.optional().describe(
      'An opaque identifier for the subscription that would lift this refusal. Render the accompanying display string; never branch on this value.'
    ),
    requiredPlanDisplayName: z
      .string()
      .optional()
      .describe('The server-supplied display string for `requiredPlanId`.'),
    freesAt: TimestampSchema.optional().describe(
      'When the blocking condition clears, where the server can say so.'
    ),
    actionUrl: HttpsUrlSchema.optional()
      .catch(undefined)
      .describe(
        'A page, supplied by the service, where a person can act on this refusal. An https: link; open it as given. A malformed value is dropped rather than failing the whole envelope.'
      ),
    actionLabel: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .catch(undefined)
      .describe(
        'The server-supplied text for a link or button that opens `actionUrl`. A malformed value is dropped.'
      ),
    ...PublishProblemFieldsSchema.shape,
  })
  .describe(
    'The error envelope every endpoint in this contract returns in place of its success body.'
  );

/** The error envelope every endpoint returns in place of its success body. */
export type Problem = z.infer<typeof ProblemSchema>;

/**
 * Narrows an unknown value to a {@link Problem}.
 *
 * @param value - A parsed response body of unknown shape.
 */
export function isProblem(value: unknown): value is Problem {
  return ProblemSchema.safeParse(value).success;
}
