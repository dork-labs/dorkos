/**
 * Signing and checking the two link messages (step B3, DOR-2946), over the
 * transcripts `@dorkos/shared/session-relay-link` fixes. A computer signs its
 * request with its own long-lived key ({@link signRelayLinkRequest}) and checks
 * the hub's answer ({@link verifyRelayLinkResponse}); a hub checks the request
 * ({@link verifyRelayLinkRequest}) and signs its answer with its injected key.
 *
 * Both versions of the link messages are handled here: v1, and v2, whose answer
 * also signs what the link made the computer (`@dorkos/shared/wire/link`). A
 * message is always signed and checked over its own version's transcript.
 *
 * Every check fails closed and never throws on what the other end sent.
 *
 * @module services/core/session-relay/link-signature
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import {
  relayLinkRequestTranscript,
  relayLinkResponseTranscript,
  type RelayLinkRequest,
  type RelayLinkTranscriptInput,
} from '@dorkos/shared/session-relay-link';
import {
  relayLinkRequestTranscriptV2,
  relayLinkResponseTranscriptV2,
  type AnyRelayLinkRequest,
  type AnyRelayLinkResponse,
  type RelayLinkResponseV2,
} from '@dorkos/shared/wire/link';
import { pinnableKey } from './channel.js';
import { signAsComputer } from './link/computer-signing.js';

/** The DER prefix of an Ed25519 SubjectPublicKeyInfo, before the raw 32 bytes. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * The hash both transcripts carry of a link code: SHA-256 of the canonical
 * code, base64url.
 *
 * @param code - The canonical code (`normalizeRelayLinkCode`).
 */
export function relayLinkCodeHash(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('base64url');
}

/**
 * An Ed25519 public key from its raw 32 bytes in canonical base64url, or
 * `null` when it is not one.
 */
function ed25519FromRaw(rawBase64url: string): KeyObject | null {
  const raw = Buffer.from(rawBase64url, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== rawBase64url) return null;
  try {
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: 'der',
      type: 'spki',
    });
  } catch {
    return null;
  }
}

/**
 * Verify an Ed25519 signature by a raw public key (32 bytes, canonical
 * base64url), as `false` on anything malformed.
 *
 * @param data - The signed bytes, built only once the key and signature parse.
 * @param rawKey - The public key, as a computer's record pins it.
 * @param signature - The signature, base64url.
 */
export function verifyByRawKey(data: () => Uint8Array, rawKey: string, signature: string): boolean {
  const key = ed25519FromRaw(rawKey);
  const bytes = Buffer.from(signature, 'base64url');
  if (!key || bytes.length !== 64) return false;
  try {
    return verify(null, data(), key, bytes);
  } catch {
    return false;
  }
}

/** The fields of a request that both transcripts cover. */
function transcriptInput(
  request: Pick<RelayLinkRequest, 'computerId' | 'computerKey' | 'secretHash'>,
  hubOrigin: string,
  codeHash: string
): RelayLinkTranscriptInput {
  return {
    hubOrigin,
    codeHash,
    computerId: request.computerId,
    computerKey: request.computerKey,
    secretHash: request.secretHash,
  };
}

/** The bytes a request of either version is signed over. */
function requestBytes(
  request: Pick<AnyRelayLinkRequest, 'v' | 'computerName'>,
  input: RelayLinkTranscriptInput
): Uint8Array {
  return request.v === 2
    ? relayLinkRequestTranscriptV2(input, request.computerName)
    : relayLinkRequestTranscript(input, request.computerName);
}

/**
 * Sign a link request as the computer: fills in `computerKey` from the key
 * and the signature over its version's request transcript.
 *
 * @param fields - Everything the request carries but its key and signature.
 * @param hubOrigin - The hub's origin, as the link code named it.
 * @param signingKey - The computer's long-lived Ed25519 private key.
 */
export function signRelayLinkRequest<R extends AnyRelayLinkRequest>(
  fields: Omit<R, 'computerKey' | 'signature'>,
  hubOrigin: string,
  signingKey: KeyObject
): R {
  const computerKey = pinnableKey(signingKey);
  const input = transcriptInput(
    { ...fields, computerKey },
    hubOrigin,
    relayLinkCodeHash(fields.code)
  );
  const signature = signAsComputer(requestBytes(fields, input), signingKey);
  return { ...fields, computerKey, signature: signature.toString('base64url') } as R;
}

/**
 * Whether a link request is signed by the key it carries, over this hub's
 * origin and this code.
 *
 * @param request - The parsed request.
 * @param hubOrigin - The origin this hub serves.
 * @param codeHash - {@link relayLinkCodeHash} of the canonical code.
 */
export function verifyRelayLinkRequest(
  request: AnyRelayLinkRequest,
  hubOrigin: string,
  codeHash: string
): boolean {
  return verifyByRawKey(
    () => requestBytes(request, transcriptInput(request, hubOrigin, codeHash)),
    request.computerKey,
    request.signature
  );
}

/** What a hub's answer of either version signs, but its signature. */
export type RelayLinkAnswerFields =
  | ({ v: 1 } & Pick<RelayLinkResponseV2, 'hubKey' | 'ownerAccountId' | 'issuer'>)
  | Omit<RelayLinkResponseV2, 'signature'>;

/**
 * The bytes a hub signs to answer a request, over the answer's own version.
 *
 * @param request - The request it accepted.
 * @param hubOrigin - The origin this hub serves.
 * @param codeHash - {@link relayLinkCodeHash} of the canonical code.
 * @param answer - The hub's key and owner, and for v2 what the link made the computer.
 */
export function relayLinkAnswerBytes(
  request: Pick<RelayLinkRequest, 'computerId' | 'computerKey' | 'secretHash'>,
  hubOrigin: string,
  codeHash: string,
  answer: RelayLinkAnswerFields
): Uint8Array {
  const input = transcriptInput(request, hubOrigin, codeHash);
  return answer.v === 2
    ? relayLinkResponseTranscriptV2(input, answer)
    : relayLinkResponseTranscript(input, answer);
}

/**
 * Whether a hub's answer is signed by the key it hands over, over exactly the
 * request this computer sent, and in that request's version: a v2 request
 * takes only a v2 answer, and a v1 request only a v1 one.
 *
 * @param response - The parsed answer.
 * @param request - The request this computer sent.
 * @param hubOrigin - The origin it sent it to.
 */
export function verifyRelayLinkResponse(
  response: AnyRelayLinkResponse,
  request: AnyRelayLinkRequest,
  hubOrigin: string
): boolean {
  if (response.v !== request.v) return false;
  return verifyByRawKey(
    () => relayLinkAnswerBytes(request, hubOrigin, relayLinkCodeHash(request.code), response),
    response.hubKey,
    response.signature
  );
}
