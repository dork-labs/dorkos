/**
 * Answering one link request, for every home: the hub's `POST /api/hub/link`
 * (`routes/hub-link.ts`) and a Mac home's `POST /relay/link` on a pipe
 * listener (`services/core/mac-home/`, which startup hands this function to;
 * spec `space-computer-contract` §4.6, step W6). Both run the same refusals in the same order; what differs is
 * handed in as {@link LinkAnswerDeps}: whether this home links at all, the
 * origin the computer signed, the key, which codes count (a hub's, or the
 * ones bound to this pipe) and what the answer names as the pipe and the path
 * to dial.
 *
 * The order, each checked before the code is spent unless it says otherwise:
 *
 * - a home that links nothing here: not found;
 * - anything a browser sent (an `Origin` or `Sec-Fetch-Site` header): 403;
 * - a body that is not a link request: 400;
 * - no address or key to answer with, or a linked computers' file that does
 *   not parse: 503;
 * - too many wrong codes lately: 429;
 * - a wrong, expired or used code (on a Mac, any code not minted for this
 *   pipe), and a signature that does not verify: the same 401 and sentence.
 *   A code is spent the moment it matches, so a bad signature costs it too;
 * - on a pipe, a request whose computer key is not the one handed over with
 *   the code (spent, the same 401): over plain `http`, the key is what proves
 *   the far computer, so the code alone never links one;
 * - a v1 request redeeming an agent-computer code (426, spent);
 * - a relink under another key, as another role or another kind (409).
 *
 * @module routes/link-answer
 */
import { normalizeRelayLinkCode } from '@dorkos/shared/session-relay-link';
import {
  AnyRelayLinkRequestSchema,
  RELAY_HUB_DIAL_PATH,
  RELAY_LINK_NOT_A_REQUEST,
  type AnyRelayLinkResponse,
  type LinkedVia,
} from '@dorkos/shared/wire/link';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { ProblemCode } from '@dorkos/shared/problem';
import { problemBody, type ProblemStatus } from '@dorkos/http-kit';
import { logger } from '../lib/logger.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';
import {
  type LinkAnswer,
  type LinkAnswerDeps,
  LinkCodeVoidedError,
  LinkedComputerKeyMismatchError,
  LinkedComputerRefusedError,
  LinkedComputerRoleMismatchError,
  LinkedComputersUnreadableError,
  PipeTakenError,
  type RedeemedLinkCode,
} from '../services/core/hub-relay/index.js';
import {
  relayLinkAnswerBytes,
  relayLinkCodeHash,
  verifyRelayLinkRequest,
  type RelayLinkAnswerFields,
} from '../services/core/session-relay/link-signature.js';

export type { LinkAnswer, LinkAnswerDeps };

/** Thrown when an agent computer's link finds no computer records yet (the server is starting). */
export class ComputerRecordsNotReadyError extends Error {
  constructor() {
    super('The computer records are not installed yet');
    this.name = 'ComputerRecordsNotReadyError';
  }
}

/** Thrown when a record refused the link for a reason the route maps; the reason names it. */
export interface LinkRefusalLike {
  readonly reason: string;
}

/** The one answer for a wrong, expired or used code and a bad signature. */
export const LINK_REFUSED = 'That link code didn’t work. Make a new one.';

/** A link through a pipe another linked computer is bound to. */
const PIPE_TAKEN = 'That pipe already links another computer. Remove it first.';

/** A relink that would change what the computer is, or under another key. */
const ALREADY_LINKED = 'That computer is already linked. Remove it first.';

/** The home has no address or key to answer a link with yet. */
const NOT_READY = 'This hub can’t link computers yet.';

/** The linked computers' file does not parse, found before the code was spent. */
const UNREADABLE = 'This hub can’t read its linked computers right now. Your code still works.';

/** The same, found only after the code was spent. */
const UNREADABLE_SPENT =
  'This hub can’t read its linked computers. That code is used; make a new one.';

/** A hub's pipe and path: the only ones a hub answers with. */
const HUB_PIPE = { linkedVia: 'https', dialPath: RELAY_HUB_DIAL_PATH } as const;

function refused(code: ProblemCode, detail: string, status?: ProblemStatus): LinkAnswer {
  return {
    kind: 'problem',
    problem: problemBody(code, { detail, ...(status === undefined ? {} : { status }) }),
  };
}

/** Record a link, or a link refused after its code matched. */
function auditLink(
  mintedBy: AuditActor | undefined,
  computer: { computerId: string; computerName: string },
  outcome: 'ok' | 'refused' | 'failed',
  error?: string
): void {
  recordAudit({
    action: 'hub.relay.computer.link',
    operation: 'create',
    outcome,
    ...(error ? { error } : {}),
    target: { type: 'computer', id: computer.computerId, name: computer.computerName },
    summary: outcome === 'ok' ? 'Linked a computer' : 'A computer could not be linked',
    ...(mintedBy
      ? {
          actor: mintedBy,
          visibility: 'participants' as const,
          participants: [mintedBy.accountId],
        }
      : {}),
    source: { surface: 'relay' },
  });
}

/**
 * Answer one link request. Never throws.
 *
 * @param input - The parsed body and whether a browser sent it.
 * @param deps - What this home reads and writes.
 * @param isRecordRefusal - Whether an error is a computer record's refusal, and its reason.
 */
export async function answerLinkRequest(
  input: { body: unknown; fromBrowser: boolean },
  deps: LinkAnswerDeps,
  isRecordRefusal: (error: unknown) => LinkRefusalLike | null
): Promise<LinkAnswer> {
  if (!deps.isHub()) return { kind: 'not-found' };
  if (input.fromBrowser) {
    return refused('forbidden', 'Link from the DorkOS app on your computer.');
  }
  const parsed = AnyRelayLinkRequestSchema.safeParse(input.body);
  if (!parsed.success) return refused('invalid_request', RELAY_LINK_NOT_A_REQUEST);
  const request = parsed.data;
  // Before the code: a link that cannot be answered must not spend one.
  const origin = deps.servingOrigin();
  const signer = origin ? deps.signer() : null;
  if (!origin || !signer) return refused('temporarily_unavailable', NOT_READY);
  // A file that does not parse would be written over: refuse while the code still works.
  if (!deps.readable()) {
    logger.warn('[HubRelay] Refused a link while the linked computers could not be read');
    return refused('temporarily_unavailable', UNREADABLE);
  }
  const code = normalizeRelayLinkCode(request.code);
  const redeemed = deps.consume(request.code);
  if (!redeemed.ok) {
    if (redeemed.reason === 'throttled') {
      return refused('rate_limited', 'Too many tries. Wait a few minutes.');
    }
    logger.warn('[HubRelay] Refused a link request with a wrong or used code');
    return refused('link_code_refused', LINK_REFUSED);
  }
  const codeHash = relayLinkCodeHash(code ?? '');
  if (!verifyRelayLinkRequest(request, origin, codeHash)) {
    auditLink(redeemed.mintedBy, request, 'refused', 'bad_signature');
    return refused('link_code_refused', LINK_REFUSED);
  }
  // Every Mac pipe link checks the far key: a code with no key never links through a pipe.
  if ((deps.pipe || redeemed.pipe) && redeemed.pipe?.farKey !== request.computerKey) {
    // Whoever answered on the pipe is not the computer the code was handed to.
    auditLink(redeemed.mintedBy, request, 'refused', 'unexpected_key');
    return refused('link_code_refused', LINK_REFUSED);
  }
  if (request.v === 1 && redeemed.role !== 'computer') {
    // The code is spent: the computer that asked for v1 cannot pin its role.
    auditLink(redeemed.mintedBy, request, 'refused', 'computer_needs_update');
    return refused('needs_update', 'That computer needs a newer DorkOS to link.', 426);
  }
  const pipe = deps.pipe?.() ?? HUB_PIPE;
  const owner = deps.owner();
  const answer: RelayLinkAnswerFields =
    request.v === 1
      ? { v: 1, hubKey: signer.publicKey, ...(owner ?? {}) }
      : {
          v: 2,
          hubKey: signer.publicKey,
          ...(owner ?? {}),
          role: redeemed.role,
          // The pipe and path are this home's, never the request's.
          linkedVia: pipe.linkedVia,
          dialPath: pipe.dialPath,
        };
  // Signed before the computer is stored, so a home that stopped serving in
  // between stores nothing it cannot vouch for.
  let signature: string;
  try {
    signature = Buffer.from(
      signer.sign(relayLinkAnswerBytes(request, origin, codeHash, answer))
    ).toString('base64url');
  } catch (error) {
    logger.warn('[HubRelay] The hub could not sign a link answer', {
      error: (error as Error).name,
    });
    auditLink(redeemed.mintedBy, request, 'failed', 'hub_cannot_sign');
    return refused('temporarily_unavailable', NOT_READY);
  }
  const stored = await storeLink(request, redeemed, pipe.linkedVia, deps, isRecordRefusal);
  if (stored) return stored;
  auditLink(redeemed.mintedBy, request, 'ok');
  return { kind: 'ok', body: { ...answer, signature } satisfies AnyRelayLinkResponse };
}

/** Store the computer; a refusal to answer with, or `null` once it is stored. */
async function storeLink(
  request: { computerId: string; secretHash: string; computerKey: string; computerName: string },
  redeemed: RedeemedLinkCode,
  linkedVia: LinkedVia,
  deps: LinkAnswerDeps,
  isRecordRefusal: (error: unknown) => LinkRefusalLike | null
): Promise<LinkAnswer | null> {
  try {
    await deps.link(
      {
        computerId: request.computerId,
        secretHash: request.secretHash,
        computerKey: request.computerKey,
        computerName: request.computerName,
        role: redeemed.role,
        linkedVia,
      },
      redeemed
    );
    return null;
  } catch (error) {
    logger.warn('[HubRelay] A computer could not be linked', { error: (error as Error).name });
    const record = isRecordRefusal(error);
    if (error instanceof LinkCodeVoidedError) {
      // The hub signed everyone out while this link was in flight.
      auditLink(redeemed.mintedBy, request, 'refused', 'code_voided');
      return refused('link_code_refused', LINK_REFUSED);
    }
    if (error instanceof PipeTakenError) {
      // The pipe stays the first computer's: the owner removes it to link another.
      auditLink(redeemed.mintedBy, request, 'refused', 'pipe_taken');
      return refused('already_linked', PIPE_TAKEN);
    }
    if (error instanceof LinkedComputerKeyMismatchError) {
      // The code is spent; the computer already linked keeps its link.
      auditLink(redeemed.mintedBy, request, 'refused', 'already_linked');
      return refused('already_linked', ALREADY_LINKED);
    }
    if (error instanceof LinkedComputerRoleMismatchError) {
      // A role changes only by unlinking and linking again, never by a code.
      auditLink(redeemed.mintedBy, request, 'refused', 'role_changed');
      return refused('already_linked', ALREADY_LINKED);
    }
    if (record && record.reason !== 'unreadable') {
      // Another key, a Mac's id, or another kind: the computer keeps what it had.
      auditLink(redeemed.mintedBy, request, 'refused', record.reason);
      return refused('already_linked', ALREADY_LINKED);
    }
    if (error instanceof LinkedComputersUnreadableError || record) {
      // The file stopped parsing after the check above: nothing was written, the code is spent.
      auditLink(redeemed.mintedBy, request, 'refused', 'unreadable');
      return refused('temporarily_unavailable', UNREADABLE_SPENT);
    }
    if (error instanceof ComputerRecordsNotReadyError) {
      auditLink(redeemed.mintedBy, request, 'failed', 'records_not_ready');
      return refused('temporarily_unavailable', NOT_READY);
    }
    if (error instanceof LinkedComputerRefusedError) {
      auditLink(redeemed.mintedBy, request, 'refused', 'store_refused');
      return refused('computer_limit_reached', 'This hub can’t link another computer.');
    }
    auditLink(redeemed.mintedBy, request, 'failed', 'store_failed');
    return refused('internal_error', 'The computer couldn’t be linked. Try again.');
  }
}
