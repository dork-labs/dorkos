/**
 * The answers of the DorkOS account reads (`cloud-read-capabilities.ts`) as
 * schemas the API document can describe. Each is the public contract's own
 * shape (`@dork-labs/cloud-api`, `@dorkos/shared/cloud-schemas`). Where the
 * contract parses leniently (an offer's tolerant `interval`, usage's dropped
 * `otherCharges` block) the field is restated as what it reads as once
 * parsed, since a parse step cannot be described. The local summaries are
 * written from their shared types.
 *
 * @module services/core/cloud/cloud-read-schemas
 */
import { z } from 'zod';
import {
  OfferIntervalSchema,
  OfferSchema,
  OffersResponseSchema,
  OtherChargesSchema,
  UNRECOGNISED,
  UsageResponseSchema,
} from '@dork-labs/cloud-api';
import type { CloudLinkSummary } from '@dorkos/shared/cloud-schemas';

/** `GET /api/cloud/status`: the settled linked/unlinked summary. */
export const CloudLinkSummarySchema = z.object({
  linked: z.boolean(),
  accountLabel: z
    .string()
    .nullable()
    .describe('The linked account’s label, or null until the first heartbeat lands.'),
  lastHeartbeatAt: z
    .string()
    .nullable()
    .describe('When the account last answered (ISO 8601), or null if it has not yet.'),
}) satisfies z.ZodType<CloudLinkSummary>;

/** `GET /api/cloud/offers`: the offers as the service sent them, or nothing to show. */
export const CloudOffersSchema = z.union([
  z.object({ available: z.literal(false) }),
  z.object({
    available: z.literal(true),
    offers: OffersResponseSchema.extend({
      offers: z.array(
        OfferSchema.extend({
          interval: z
            .union([OfferIntervalSchema, z.literal(UNRECOGNISED)])
            .describe(
              'How often the offer recurs; `unrecognised` for one this release does not know.'
            ),
        })
      ),
    }),
  }),
]);

/** `GET /api/cloud/usage`'s `usage`: the window as parsed, `otherCharges` absent when dropped. */
export const CloudUsageSchema = UsageResponseSchema.extend({
  otherCharges: OtherChargesSchema.optional().describe(
    'Charges in the window that are not inference. Absent when the service sent none.'
  ),
});
