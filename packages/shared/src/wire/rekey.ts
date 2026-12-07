/**
 * The wire for a linked computer re-keying with its hub after the hub signed
 * everyone out (`apps/server` `hub-relay/computer-rekey.ts` answers it): the
 * two paths, the four bodies, and the bytes the computer signs with the key
 * the hub pinned when it linked.
 *
 * The computer picks its new relay secret itself and sends only its hash,
 * inside what it signs. So the hub's answer carries no secret, and the same
 * re-key can be sent again: a hub that already holds that hash says yes
 * again. A lost answer costs a retry, never the link.
 *
 * @module shared/wire/rekey
 */
import { z } from 'zod';
import { RelayLinkComputerIdSchema } from '../session-relay-link.js';

/** Where a linked computer asks for a re-key challenge, on the hub's origin. */
export const RELAY_REKEY_CHALLENGE_PATH = '/api/hub/relay-challenges';

/** Where a linked computer sends its signed re-key, on the hub's origin. */
export const RELAY_REKEY_PATH = '/api/hub/relay-secrets';

/** What the transcript starts with, so the signature means nothing anywhere else. */
const TRANSCRIPT_LABEL = 'dorkos-relay-rekey-v1';

/** Base64url of exactly 32 bytes, unpadded. */
const Base64url32Schema = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]+$/);

/** A computer asking for a challenge. */
export const RekeyChallengeRequestSchema = z.strictObject({
  v: z.literal(1),
  computerId: RelayLinkComputerIdSchema,
});

/** The challenge, and when it stops working (ISO 8601). */
export const RekeyChallengeSchema = z.strictObject({
  v: z.literal(1),
  challenge: Base64url32Schema,
  expiresAt: z.string().datetime(),
});

/** A computer's signed re-key. */
export const RekeyRequestSchema = z.strictObject({
  v: z.literal(1),
  computerId: RelayLinkComputerIdSchema,
  challenge: Base64url32Schema,
  /** SHA-256 of the new relay secret the computer picked, base64url. Never the secret. */
  secretHash: Base64url32Schema,
  /** Ed25519 over {@link rekeyTranscript}, base64url. */
  signature: z.string().max(128),
});

/** See {@link RekeyRequestSchema}. */
export type RekeyRequest = z.infer<typeof RekeyRequestSchema>;

/** The hub took the new secret's hash: the computer dials with that secret from now on. */
export const RekeyAnswerSchema = z.strictObject({
  v: z.literal(1),
  rekeyed: z.literal(true),
});

/**
 * The bytes a re-key is signed over: the label, the challenge, the hub's
 * origin, the computer id and the new secret's hash, one per line. Every
 * field is from a fixed alphabet with no newline, so no two inputs make the
 * same bytes.
 *
 * @param input - The challenge, the hub's origin, the computer id and the new secret's hash.
 */
export function rekeyTranscript(input: {
  challenge: string;
  hubOrigin: string;
  computerId: string;
  secretHash: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [TRANSCRIPT_LABEL, input.challenge, input.hubOrigin, input.computerId, input.secretHash].join(
      '\n'
    )
  );
}
