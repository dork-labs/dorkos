/**
 * What a link makes a computer, and how both ends sign it (spec
 * `space-computer-contract` §4.2 and §4.7, step W2, DOR-5286).
 *
 * **The role comes from the link code, never from the computer.** The home
 * binds a role to each code when it mints it, keeps that role on its record of
 * the computer, and names it in its signed answer, from which the computer's
 * pin takes it. A computer never sends a role. So each end reads the role from
 * its own record (the home's row, the computer's pin), and neither end can
 * raise or lower the other's.
 *
 * **Version 2 of the link messages** carries what a link makes the computer:
 * its {@link ComputerRoleSchema role}, the pipe it was linked over
 * ({@link LinkedViaSchema}) and the path it dials ({@link RelayDialPathSchema}).
 * A computer that sends a v2 request reads only a v2 answer, and pins only what
 * that answer's signature covers. Both v2 transcripts have kind lines of their
 * own (`link-request.2`, `link-response.2`), so no v1 signature stands in for a
 * v2 one, nor either for a handshake.
 *
 * **Older peers.** A hub from before v2 refuses a v2 request before it spends
 * the code (its request schema is strict), with one of the two exact answers
 * {@link isOlderHubVersionRefusal} recognises: the problem document hubs send
 * from v0.143.0, or the `{ error, code }` body of v0.141.0 and earlier. Each
 * hub sends that same answer for any request it cannot read, so the answer
 * says "this hub could not read it", never "this hub is old". A computer linking as a
 * `computer` then sends the same request once as v1 and pins `computer`; one
 * linking as an agent computer never does, since an older hub cannot mark one.
 * A hub answers a v1 request with a v1 answer, and refuses one that redeems an
 * agent-computer code, because that computer could not pin the role.
 *
 * Pure: schemas and bytes only. Hashing and signing live with the two ends.
 *
 * @module shared/wire/link
 */
import { z } from 'zod';
import { SESSION_RELAY_TRANSCRIPT_LABEL } from '../session-relay.js';
import {
  RelayLinkRequestSchema,
  RelayLinkResponseSchema,
  type RelayLinkTranscriptInput,
} from '../session-relay-link.js';

/** What a home's record says a linked computer is. */
export const ComputerRoleSchema = z.enum(['computer', 'agent-computer']);

/**
 * What a home's record says a linked computer is: a `computer` (a Mac linked
 * to a hub for the chat operations) or an `agent-computer` (one that runs its
 * home's agents' turns).
 */
export type ComputerRole = z.infer<typeof ComputerRoleSchema>;

/**
 * The pipe a computer was linked over, set on the home from the link code and
 * never from what the computer sends. Only `https` is written before step W6.
 */
export const LinkedViaSchema = z.enum(['https', 'ssh-forward', 'local-vm']);

/** See {@link LinkedViaSchema}. */
export type LinkedVia = z.infer<typeof LinkedViaSchema>;

/** Where a computer dials a hub's relay endpoint, on the hub's origin. */
export const RELAY_HUB_DIAL_PATH = '/api/relay/computer';

/** Where a computer dials a Mac home's relay endpoint (step W6), outside `/api`. */
export const RELAY_MAC_DIAL_PATH = '/relay/computer';

/** The only paths a computer dials; the home names one in its signed answer. */
export const RelayDialPathSchema = z.enum([RELAY_HUB_DIAL_PATH, RELAY_MAC_DIAL_PATH]);

/** See {@link RelayDialPathSchema}. */
export type RelayDialPath = z.infer<typeof RelayDialPathSchema>;

/** A link request that asks for a v2 answer. Its fields are v1's. */
export const RelayLinkRequestV2Schema = RelayLinkRequestSchema.extend({ v: z.literal(2) });

/** See {@link RelayLinkRequestV2Schema}. */
export type RelayLinkRequestV2 = z.infer<typeof RelayLinkRequestV2Schema>;

/** A link request of either version, as a home reads it. */
export const AnyRelayLinkRequestSchema = z.discriminatedUnion('v', [
  RelayLinkRequestSchema,
  RelayLinkRequestV2Schema,
]);

/** See {@link AnyRelayLinkRequestSchema}. */
export type AnyRelayLinkRequest = z.infer<typeof AnyRelayLinkRequestSchema>;

/**
 * A home's answer to a v2 request: v1's fields, plus what the link made the
 * computer, all under the home's signature over
 * {@link relayLinkResponseTranscriptV2}.
 */
export const RelayLinkResponseV2Schema = RelayLinkResponseSchema.extend({
  v: z.literal(2),
  role: ComputerRoleSchema,
  linkedVia: LinkedViaSchema,
  dialPath: RelayDialPathSchema,
});

/** See {@link RelayLinkResponseV2Schema}. */
export type RelayLinkResponseV2 = z.infer<typeof RelayLinkResponseV2Schema>;

/** A home's answer of either version. */
export const AnyRelayLinkResponseSchema = z.discriminatedUnion('v', [
  RelayLinkResponseSchema,
  RelayLinkResponseV2Schema,
]);

/** See {@link AnyRelayLinkResponseSchema}. */
export type AnyRelayLinkResponse = z.infer<typeof AnyRelayLinkResponseSchema>;

/**
 * The exact bytes a computer signs in a v2 link request: as v1's, under the
 * kind line `link-request.2`.
 *
 * @param input - The fields both transcripts cover.
 * @param computerName - The name the request carries.
 * @throws When any field holds a line break.
 */
export function relayLinkRequestTranscriptV2(
  input: RelayLinkTranscriptInput,
  computerName: string
): Uint8Array {
  return linkTranscript('link-request.2', input, [computerName]);
}

/**
 * The exact bytes a home signs in a v2 answer: v1's fields under the kind line
 * `link-response.2`, then the role, the pipe and the dial path.
 *
 * @param input - The fields both transcripts cover.
 * @param answer - The home's key, owner and what the link made the computer.
 * @throws When any field holds a line break.
 */
export function relayLinkResponseTranscriptV2(
  input: RelayLinkTranscriptInput,
  answer: Pick<
    RelayLinkResponseV2,
    'hubKey' | 'ownerAccountId' | 'issuer' | 'role' | 'linkedVia' | 'dialPath'
  >
): Uint8Array {
  return linkTranscript('link-response.2', input, [
    answer.hubKey,
    answer.ownerAccountId ?? '',
    answer.issuer ?? '',
    answer.role,
    answer.linkedVia,
    answer.dialPath,
  ]);
}

function linkTranscript(kind: string, input: RelayLinkTranscriptInput, tail: string[]): Uint8Array {
  const fields = [
    input.hubOrigin,
    input.codeHash,
    input.computerId,
    input.computerKey,
    input.secretHash,
    ...tail,
  ];
  // One field per line: a line break in one could shift every field after it.
  if (fields.some((field) => /[\r\n]/.test(field))) {
    throw new Error('A link transcript field cannot contain a line break');
  }
  return new TextEncoder().encode([SESSION_RELAY_TRANSCRIPT_LABEL, kind, ...fields].join('\n'));
}

/**
 * The sentence a hub answers any link request it cannot read with, a v2
 * request on a hub from before v2 among them, before it spends the code
 * (`routes/hub-link.ts`; problem code `invalid_request`, from v0.143.0).
 */
export const RELAY_LINK_NOT_A_REQUEST = 'That isn’t a link request.';

/**
 * The body hubs of v0.141.0 and earlier answer any link request they cannot
 * read with, status 400, before they spend the code. Kept exactly: it is how
 * this build tells such a hub refused a v2 request it cannot read.
 */
export const RELAY_LINK_OLDER_NOT_A_REQUEST = {
  error: 'That request is not valid.',
  code: 'INVALID',
} as const;

/**
 * Whether a refused link request was refused as one the hub cannot read, in
 * one of the two exact answers hubs from before v2 send before they spend the
 * code: status 400 with problem code `invalid_request` and
 * {@link RELAY_LINK_NOT_A_REQUEST} (v0.143.0), or status 400 with
 * {@link RELAY_LINK_OLDER_NOT_A_REQUEST} (v0.141.0 and earlier). Any other
 * refusal, a 400 among them, is not.
 *
 * @param status - The answer's HTTP status.
 * @param body - The answer's parsed body, or `null`.
 */
export function isOlderHubVersionRefusal(status: number, body: unknown): boolean {
  if (status !== 400 || typeof body !== 'object' || body === null) return false;
  const { code, detail, error } = body as { code?: unknown; detail?: unknown; error?: unknown };
  if (code === 'invalid_request') return detail === RELAY_LINK_NOT_A_REQUEST;
  return (
    code === RELAY_LINK_OLDER_NOT_A_REQUEST.code && error === RELAY_LINK_OLDER_NOT_A_REQUEST.error
  );
}

/** Where a computer redeems a link code at a Mac home (step W6), outside `/api`. */
export const RELAY_MAC_LINK_PATH = '/relay/link';

/**
 * The host's address as the local sealed computer's VM sees it: Lima's
 * user-mode network gateway (spec `space-computer-contract` §10). The only
 * host a `local-vm` pin may name; it is not loopback, and no other private
 * address stands in for it.
 */
export const LOCAL_VM_HOST_ADDRESS = '192.168.5.2';

/**
 * The hosts an `ssh-forward` pin may name: the far computer's own loopback, the
 * near end of the SSH forward, written as an address and never a name.
 */
export const SSH_FORWARD_HOSTS: readonly string[] = ['127.0.0.1', '[::1]'];

/** What a home origin is checked against: what the signed link answer named. */
export interface HomeOriginLink {
  /** What the link made this computer. */
  role: ComputerRole;
  /** The pipe it was linked over. */
  linkedVia: LinkedVia;
  /** The path it dials on the home. */
  dialPath: RelayDialPath;
}

/**
 * Whether a computer may pin, and dial, a home at this origin, given what the
 * signed link answer made it (spec `space-computer-contract` §4.7, step W6).
 *
 * - `https`: an https origin, as for every hub.
 * - `ssh-forward`: plain `http` to exactly `127.0.0.1` or `[::1]` with a port,
 *   for an agent computer dialling a Mac's `/relay/computer`.
 * - `local-vm`: plain `http` to exactly {@link LOCAL_VM_HOST_ADDRESS} with a
 *   port, for the same.
 *
 * Nothing else: no host name (so no DNS answer can move it), no other address,
 * no `http` for a `computer` or for the hub's path. The origin must be bare:
 * scheme, host and port, nothing more.
 *
 * @param origin - The origin the computer would pin.
 * @param link - What the signed answer named.
 */
export function homeOriginAllowed(origin: string, link: HomeOriginLink): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (link.linkedVia === 'https') return url.protocol === 'https:';
  if (link.role !== 'agent-computer' || link.dialPath !== RELAY_MAC_DIAL_PATH) return false;
  if (url.protocol !== 'http:' || url.port === '') return false;
  return link.linkedVia === 'ssh-forward'
    ? SSH_FORWARD_HOSTS.includes(url.hostname)
    : url.hostname === LOCAL_VM_HOST_ADDRESS;
}

/**
 * The WebSocket URL a computer dials for its pinned home: `wss:` for an https
 * origin, `ws:` only where {@link homeOriginAllowed} lets an `http` origin
 * through, and `null` for anything else, which is never dialled.
 *
 * @param pin - The pinned origin and what the signed answer named.
 */
export function relayDialUrl(pin: HomeOriginLink & { hubOrigin: string }): string | null {
  if (!homeOriginAllowed(pin.hubOrigin, pin)) return null;
  const scheme = pin.hubOrigin.startsWith('https:') ? 'wss:' : 'ws:';
  return `${scheme}${pin.hubOrigin.slice(pin.hubOrigin.indexOf(':') + 1)}${pin.dialPath}`;
}
