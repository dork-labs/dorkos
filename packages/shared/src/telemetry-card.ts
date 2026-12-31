/**
 * The wire shapes of `POST /api/sharing-card/shown` (ADR 261122-133041): the
 * first-run sharing card says it rendered, with the viewing browser's region
 * signals, and the server answers with whether it recorded that and the record
 * it now holds.
 *
 * @module telemetry-card
 */
import { z } from 'zod';

/**
 * The header the desktop app's own window sends its per-launch sharing-card
 * key in. The key lives only in the desktop shell's memory and its server's,
 * handed over the process channel (never an environment variable), so a
 * program on this computer has none to send.
 */
export const SHARING_CARD_KEY_HEADER = 'x-dorkos-card-key';

/** The viewing browser's locale and time zone, as the card sends them. */
export const CardShownBodySchema = z
  .object({
    timeZone: z.string().max(100).nullable().optional(),
    locale: z.string().max(100).nullable().optional(),
  })
  .strict();

/** The body of `POST /api/sharing-card/shown`. */
export type CardShownBody = z.infer<typeof CardShownBodySchema>;

/**
 * Why a card render was not recorded:
 *
 * - `not_proved_here`: the request carried neither a signed-in person's
 *   sign-in nor the desktop app's key, so it could be any program.
 * - `nothing_to_record`: the per-build default is off, a kill switch is on,
 *   the settings file turns all three channels off, or the person already answered.
 */
export const CardShownUnrecordedReasonSchema = z.enum(['not_proved_here', 'nothing_to_record']);

/** One of {@link CardShownUnrecordedReasonSchema}. */
export type CardShownUnrecordedReason = z.infer<typeof CardShownUnrecordedReasonSchema>;

/** The answer: whether the render counts, why not, and the record now held. */
export const CardShownResultSchema = z.object({
  recorded: z.boolean(),
  reason: CardShownUnrecordedReasonSchema.optional(),
  channelNotice: z
    .object({
      version: z.string(),
      informed: z.boolean(),
      cardShown: z.boolean(),
      valuesStored: z.literal(true).optional(),
    })
    .nullable(),
});

/** The answer to `POST /api/sharing-card/shown`. */
export type CardShownResult = z.infer<typeof CardShownResultSchema>;
