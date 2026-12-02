/**
 * The caller's room author on the capability mount (ADR 261125-114705,
 * amendment 13): the pass the HTTP dispatcher mints for a capability's own REST
 * path, on the room routes' own ladder ({@link ladderAnswer}), and the room
 * routes' answer when it refuses.
 *
 * Its own module, beside `room-caller.ts` rather than in it, so the dispatcher
 * reaches the ladder only when a handler asks for the author.
 *
 * @module routes/room-author-pass
 */
import type { Context } from 'hono';
import { RoomError, type AuthorRecord } from '../services/rooms/index.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import type { RequestFacts } from '../http/request-facts.js';
import { APPROVAL_TOKEN_HEADER } from '../services/core/capabilities/approval-wording.js';
import { gateAccessFor, isAtThisComputer } from '../services/core/auth/gate-policy.js';
import {
  mintRoomAuthorPass,
  roomAuthorRefusalOf,
  type RoomAuthorAccess,
  type RoomAuthorPass,
} from '../services/core/capabilities/context/room-author.js';
import {
  callerContext,
  type CallerIdentity,
  type CallerPass,
} from '../services/core/capabilities/context/caller.js';
import { problemBody, sendProblem } from '@dorkos/http-kit';
import { logger } from '../lib/logger.js';
import { ladderAnswer } from './room-caller.js';
import { sendRoomError } from './room-error-response.js';

/**
 * The caller's room author for one capability call, as the HTTP dispatcher
 * hands it to a handler (`context.roomAuthor`, ADR 261125-114705, amendment
 * 13): the room routes' `resolveCaller` ladder itself, so one ladder decides, run only when the
 * handler first asks. It never names a party other than the one
 * `context.caller` names; when it would, it refuses rather than hand over a row
 * for somebody else.
 *
 * @param facts - The request's facts.
 * @param access - The capability's declared access (`roomAuthorAccess`), a
 *   write when it declares none.
 * @param callerPass - The caller the dispatcher minted for this call.
 */
export function roomAuthorPassFor(
  facts: RequestFacts,
  access: RoomAuthorAccess,
  callerPass: CallerPass | undefined
): RoomAuthorPass {
  const { caller } = callerContext({ callerPass });
  return mintRoomAuthorPass(() => {
    const { author, operatorRung } = ladderAnswer(facts, access, 'room-author');
    if (!namesTheSameParty(author, caller, facts, operatorRung))
      throw new RoomError('UNIDENTIFIED_CALLER', NOT_AGREED);
    return author;
  });
}

/** What a caller whose author and `context.caller` disagree is told. */
const NOT_AGREED = 'DorkOS couldn’t tell who is asking, so nothing ran.';

/**
 * Whether the author may stand beside the caller `context.caller` names
 * (ADR 261125-114705, amendment 13):
 *
 * - When `context.caller` names a party, the author is that party's: an
 *   agent's row for an agent, a person's row for the person or their own key.
 *   The kind is what is compared, not the ids: the author and the caller are
 *   worked out from the same request facts, so one kind names one party.
 * - "Under the ladder's last rung" is the ladder's own answer (it acted as the
 *   operator) on a request the session gate let in with no credential: its
 *   own answer for login off or no owner yet (`gateAccessFor`).
 * - When it names nobody, the author is only one of two: the verified agent's
 *   own row (its token verified; only the folder lookup failed), or the person
 *   at this computer under the ladder's last rung (a request from this
 *   computer, not the network, a tunnel or remote access, carrying no account, no
 *   agent token and no approval token, while login is off or no owner exists
 *   yet), at the declared access.
 * - So with nobody named, the author is never a signed-in account's, never
 *   another agent's, and a token that doesn't verify never gets one.
 *
 * @param author - The ladder's answer.
 * @param caller - The minted caller, if any.
 * @param facts - The request's facts, which the ladder read.
 * @param operatorRung - Whether the ladder answered with its last rung.
 */
function namesTheSameParty(
  author: AuthorRecord,
  caller: CallerIdentity | undefined,
  facts: RequestFacts,
  operatorRung: boolean
): boolean {
  if (caller !== undefined) {
    if (author.kind === 'agent') return caller.kind === 'agent';
    if (author.kind === 'human') return caller.kind === 'person' || caller.kind === 'program';
    return false;
  }
  if (author.kind === 'agent') {
    return facts.agentIdentity !== undefined && !facts.agentIdentity.inactive;
  }
  if (author.kind !== 'human' || facts.user || presentsAgentIdentity(facts)) return false;
  if (facts.headers[APPROVAL_TOKEN_HEADER] !== undefined) return false;
  // The ladder's local rung: a request that really came from this computer.
  // The gate opened this request with no credential: login off, or no owner yet.
  return operatorRung && isAtThisComputer(facts) && gateAccessFor(facts) === 'open';
}

/**
 * The room routes' own answer to a refusal the handler met reading its room
 * author, or `undefined` when it met none. A fault that is not a room refusal
 * answers `500 internal_error` and is logged. The dispatcher sends it whatever the
 * handler returned or threw after: code a handler runs after catching it still
 * runs, but the response is always the refusal.
 *
 * @param c - The request.
 * @param pass - The pass minted for this call.
 */
export function roomAuthorRefusal(c: Context, pass: RoomAuthorPass): Response | undefined {
  const refusal = roomAuthorRefusalOf(pass);
  if (refusal === undefined) return undefined;
  // A fault that is not a room refusal is DorkOS's own: logged, and answered as one,
  // never in a room refusal's words.
  if (!(refusal instanceof RoomError)) {
    logger.error('[capabilities] the room author could not be worked out', { err: refusal });
    return sendProblem(c, problemBody('internal_error'));
  }
  // No caller resolved, so nobody is the owner asking, as on the room routes.
  return sendRoomError(c, refusal, 'capability room author', () => false);
}
