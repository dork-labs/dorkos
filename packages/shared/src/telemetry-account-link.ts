/**
 * The owner's door for the account link (DOR-5723): whether linking this
 * computer to a DorkOS account also ties its usage data to that account.
 *
 * `GET /api/telemetry-account-link` reads it, and `PUT` is the one place a stored "no"
 * (`telemetry.linkAnalyticsToAccount: false`) turns back into a yes. Every
 * general config door refuses any value but `false`, so a yes takes the
 * owner, at this computer. Writing it only records the choice: the tie
 * happens at the next account link, never at the write.
 *
 * @module shared/telemetry-account-link
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** What the owner asks for: link usage data on the next account link, or not. */
export const TelemetryAccountLinkInputSchema = z
  .strictObject({
    on: z.boolean(),
  })
  .openapi('TelemetryAccountLinkInput');

/** The owner's account-link choice. */
export type TelemetryAccountLinkInput = z.infer<typeof TelemetryAccountLinkInputSchema>;

/** The stored choice, and whether a yes still waits for the next link. */
export const TelemetryAccountLinkSchema = z
  .object({
    /** The stored `telemetry.linkAnalyticsToAccount`, or `null` when none is stored. */
    linkAnalyticsToAccount: z.boolean().nullable(),
    /**
     * True when this computer is linked now and the tie waits for its next link, after a yes
     * given in Settings or after "Forget this install": until then its usage data is not tied
     * to the account.
     */
    waitingForLink: z.boolean(),
  })
  .openapi('TelemetryAccountLink');

/** What the door answers. */
export type TelemetryAccountLink = z.infer<typeof TelemetryAccountLinkSchema>;
