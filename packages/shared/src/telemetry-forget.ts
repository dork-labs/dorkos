/**
 * "Forget this install" (DOR-5010): give this install a new anonymous
 * usage-data id and ask dorkos.ai to delete what was sent under the old one.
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
 * Whether this build offers "Forget this install". On for installs that are not
 * linked to an account; a linked one is refused as `linked` (its data goes with
 * the account). When dorkos.ai cannot delete yet (no key there), it answers
 * `unavailable` and nothing changes. Set it `false` to hide the row; a forget
 * is then refused as `unavailable`.
 */
export const FORGET_INSTALL_AVAILABLE = true;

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

/** What the Privacy & data row needs to draw itself. */
export const TelemetryForgetStatusSchema = z
  .object({
    /** Whether this build offers the action at all ({@link FORGET_INSTALL_AVAILABLE}). */
    available: z.boolean(),
    /** Whether this computer is linked to a DorkOS account, which turns the action off. */
    linked: z.boolean(),
    /** When this install was last forgotten, or `null` if never. */
    forgottenAt: z.string().datetime().nullable(),
  })
  .openapi('TelemetryForgetStatus');

/** The Privacy & data row's view of "Forget this install". */
export type TelemetryForgetStatus = z.infer<typeof TelemetryForgetStatusSchema>;

/** Why a forget changed nothing. */
export const TELEMETRY_FORGET_REFUSALS = ['unreachable', 'unavailable', 'linked'] as const;

/** What a forget answers: done with its date, or refused with nothing changed. */
export const TelemetryForgetResultSchema = z
  .discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), forgottenAt: z.string().datetime() }),
    z.object({ ok: z.literal(false), reason: z.enum(TELEMETRY_FORGET_REFUSALS) }),
  ])
  .openapi('TelemetryForgetResult');

/** The answer to a forget. */
export type TelemetryForgetResult = z.infer<typeof TelemetryForgetResultSchema>;
