/**
 * "Forget this install" (DOR-5010): give this install a new anonymous
 * usage-data id and ask for what was sent under the old one to be deleted. A
 * computer linked to a DorkOS account is refused as `linked` until
 * {@link LINKED_FORGET_ENABLED} is on; then it asks with its link key instead,
 * over `@dork-labs/cloud-api`'s `instancesAnalyticsForget` (DOR-5797).
 *
 * Two kinds of shape live here:
 *
 * - **The app's own doors** (`/api/telemetry-forget`): what Settings › Privacy &
 *   data reads to draw the row, and what a forget answers.
 * - **The dorkos.ai wire** (`POST /api/telemetry/forget`): one anonymous id in,
 *   one answer out. The answer is the same for every id, so it never says
 *   whether an id was known (no oracle).
 *
 * @module shared/telemetry-forget
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * Whether this build offers "Forget this install". When the other side cannot
 * delete yet, it answers `unavailable` and nothing changes. Set it `false` to hide the row; a forget
 * is then refused as `unavailable`.
 */
export const FORGET_INSTALL_AVAILABLE = true;

/**
 * Whether a computer linked to a DorkOS account can be forgotten (DOR-5797). Off because the
 * account side isn't ready. Turn it on only once the account side can delete, and a live test has
 * passed. While it is off, a computer that is linked, was linked, or has a link waiting for
 * approval is refused as `linked`: its id stays and nothing is sent.
 */
export const LINKED_FORGET_ENABLED = false;

/** The dorkos.ai path a forget goes to. */
export const TELEMETRY_FORGET_PATH = '/api/telemetry/forget';

/** The largest body dorkos.ai reads on {@link TELEMETRY_FORGET_PATH}, in bytes. */
export const TELEMETRY_FORGET_BODY_MAX = 256;

/** What the app sends to dorkos.ai: the old id, and nothing else. */
export const TelemetryForgetRequestSchema = z.strictObject({
  distinctId: z.string().uuid(),
});

/** The forget request dorkos.ai takes. */
export type TelemetryForgetRequest = z.infer<typeof TelemetryForgetRequestSchema>;

/** dorkos.ai's answer: accepted (`202`), or not available yet (`503`), the same for every id. */
export const TelemetryForgetAnswerSchema = z.discriminatedUnion('accepted', [
  z.object({ accepted: z.literal(true) }),
  z.object({ accepted: z.literal(false), reason: z.literal('unavailable') }),
]);

/** dorkos.ai's answer to a forget. */
export type TelemetryForgetAnswer = z.infer<typeof TelemetryForgetAnswerSchema>;

/**
 * How this computer stands with a DorkOS account, for a forget. Every state but
 * `none` turns the action off while {@link LINKED_FORGET_ENABLED} is off.
 *
 * - `none`: the id in use never joined an account; dorkos.ai deletes its data.
 * - `linked`: linked now; its usage events are removed from the account.
 * - `linking`: a link waits for approval, which turns the action off.
 * - `was_linked`: the id in use joined an account, and this computer holds no
 *   link to ask with now, which turns the action off.
 */
export const TELEMETRY_FORGET_ACCOUNT_STATES = ['none', 'linked', 'linking', 'was_linked'] as const;

/** How this computer stands with a DorkOS account, for a forget. */
export type TelemetryForgetAccountState = (typeof TELEMETRY_FORGET_ACCOUNT_STATES)[number];

/** What the Privacy & data row needs to draw itself. */
export const TelemetryForgetStatusSchema = z
  .object({
    /** Whether this build offers the action at all ({@link FORGET_INSTALL_AVAILABLE}). */
    available: z.boolean(),
    /** Whether that covers a computer with a DorkOS account link ({@link LINKED_FORGET_ENABLED}). */
    linkedAvailable: z.boolean(),
    /** How this computer stands with a DorkOS account ({@link TELEMETRY_FORGET_ACCOUNT_STATES}). */
    account: z.enum(TELEMETRY_FORGET_ACCOUNT_STATES),
    /** When this install was last forgotten, or `null` if never. */
    forgottenAt: z.string().datetime().nullable(),
  })
  .openapi('TelemetryForgetStatus');

/** The Privacy & data row's view of "Forget this install". */
export type TelemetryForgetStatus = z.infer<typeof TelemetryForgetStatusSchema>;

/**
 * Why a forget isn't done. The old id is kept in every case.
 *
 * - `unreachable`: no usable answer came back. A linked computer's account may
 *   still have taken the request; asking again is safe.
 * - `unavailable`: the other side can't delete yet.
 * - `linked`: this computer is linked to an account, was, or has a link waiting
 *   for approval, and {@link LINKED_FORGET_ENABLED} is off. Nobody was asked.
 * - `rate_limited`: this computer asked too often.
 * - `linking`, `was_linked`: see {@link TELEMETRY_FORGET_ACCOUNT_STATES}.
 * - `not_linked`: the account has no record of this computer's id. Linking
 *   again records it.
 * - `not_linked_sharing_off`: the same, but linking again would send no id
 *   until feature-usage events and "Link usage data to your account" are on.
 * - `key_refused`: the account didn't accept this computer's key. Linking again
 *   gets a new one.
 * - `not_tied`: linked now, but the id in use joined no account, as after a
 *   forget until the next link. The account holds nothing under it to remove.
 */
export const TELEMETRY_FORGET_REFUSALS = [
  'unreachable',
  'unavailable',
  'linked',
  'rate_limited',
  'linking',
  'was_linked',
  'not_linked',
  'not_linked_sharing_off',
  'key_refused',
  'not_tied',
] as const;

/** What a forget answers: done with its date, or refused with the old id kept. */
export const TelemetryForgetResultSchema = z
  .discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), forgottenAt: z.string().datetime() }),
    z.object({ ok: z.literal(false), reason: z.enum(TELEMETRY_FORGET_REFUSALS) }),
  ])
  .openapi('TelemetryForgetResult');

/** The answer to a forget. */
export type TelemetryForgetResult = z.infer<typeof TelemetryForgetResultSchema>;
