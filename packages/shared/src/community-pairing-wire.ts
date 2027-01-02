/**
 * The pairing half of the space wire: how a DorkOS asks to connect to a space and how a person
 * approves it there. Re-exported whole by `community-wire.ts`, so callers import it from there
 * like the rest of the wire.
 *
 * A space whose features say `pairingCode: true` finishes with a short code: its approval page
 * shows one, and the person types it into the DorkOS that asked.
 *
 * @module shared/community-pairing-wire
 */
import { z } from 'zod';
import { CommunityWirePairingScopeSchema } from './community-features-wire.js';

const id = z.string().min(1);
const timestamp = z.iso.datetime();

/** How many characters a pairing code has, without the dash it is shown with. */
export const PAIRING_CODE_LENGTH = 8;

/**
 * A typed pairing code as the space compares it: upper case, without the spaces and dashes a
 * person may type or paste.
 *
 * @param typed - What the person typed.
 */
export function normalizePairingCode(typed: string): string {
  return typed.replace(/[\s-]/gu, '').toUpperCase();
}

/** A local install begins pairing with a verifier-derived challenge. */
export const CommunityWirePairingStartRequestSchema = z.strictObject({
  installName: z.string().min(1).max(120),
  challenge: id,
  scopes: z.array(CommunityWirePairingScopeSchema).min(1),
  /**
   * The app can take the code the approval page shows. Send it only to a space whose features
   * say `pairingCode: true`: an older space refuses a field it does not know.
   */
  codeEntry: z.literal(true).optional(),
});
/** Start receipt used to open the same-origin human approval page. */
export const CommunityWirePairingStartResponseSchema = z.strictObject({
  pairingId: id,
  approvalUrl: z.url(),
  expiresAt: timestamp,
});
// Human approval of a pending request lives beside the pairing scopes it can consent to.
/** Human approval receipt without a verifier, code or bearer. */
export const CommunityWirePairingApproveResponseSchema = z.strictObject({
  approved: z.literal(true),
});
/** An authenticated member may decline an approval request in the browser. */
export const CommunityWirePairingDeclineRequestSchema = z.strictObject({ pairingId: id });
/** Browser decline receipt; no verifier or one-time code is exposed. */
export const CommunityWirePairingDeclineResponseSchema = z.strictObject({
  cancelled: z.literal(true),
});
/** The requesting local server must prove its verifier to poll a pairing. */
export const CommunityWirePairingPollRequestSchema = z.strictObject({
  pairingId: id,
  verifier: id,
});
/** Cancellation proves the same verifier as polling. */
export const CommunityWirePairingCancelRequestSchema = z.strictObject({
  pairingId: id,
  verifier: id,
});
/** Browser-safe pairing status; neither code nor bearer appears here. */
export const CommunityWirePairingStatusResponseSchema = z.strictObject({
  pairingId: id,
  status: z.enum(['pending', 'approved', 'expired', 'cancelled', 'redeemed']),
  installName: z.string().min(1),
  /** What the request asks for; `administer` only when the person reading may grant it. */
  scopes: z.array(CommunityWirePairingScopeSchema),
  expiresAt: timestamp,
});
/** Private exchange request is verifier-bound and accepted server-to-server only. */
export const CommunityWirePairingExchangeRequestSchema = z.strictObject({
  pairingId: id,
  code: id,
  verifier: id,
});
