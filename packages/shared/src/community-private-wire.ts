/**
 * One-time credential delivery schemas for server-to-server calls. Do not
 * import this subpath into the community browser, local client or Transport.
 * Responses must use `Cache-Control: no-store` and never enter logs or errors.
 *
 * @module shared/community-private-wire
 */
import { z } from 'zod';
import { CommunityWireAgentSchema, CommunityWireGrantSchema } from './community-wire.js';

/** A verifier-bound poll result consumed only by the requesting local server. */
export const CommunityPairingPollPrivateResponseSchema = z.strictObject({
  status: z.enum(['pending', 'approved', 'expired', 'cancelled', 'redeemed']),
  code: z.string().min(1).optional(),
  /** Approved, and waiting for the code the approval page shows. Comes without `code`. */
  codeRequired: z.literal(true).optional(),
  /** How many more times a code may be tried. */
  codeTriesLeft: z.number().int().nonnegative().optional(),
});
/**
 * One-time personal bearer delivered directly to the local credential store. `administerToken`
 * comes only when the request asked for `administer` and an owner or admin consented (DOR-3005):
 * a second, separate credential that manages the space, which the app stores apart from `token`.
 */
export const CommunityPairingExchangeSecretResponseSchema = z.strictObject({
  token: z.string().min(1),
  grant: CommunityWireGrantSchema,
  administerToken: z.string().min(1).optional(),
});
/** One-time agent bearer delivered directly to the local credential store. */
export const CommunityAgentEnrollmentSecretResponseSchema = z.strictObject({
  token: z.string().min(1),
  agent: CommunityWireAgentSchema,
});
