/**
 * Resolves who a room request is, for both the REST routes and the SSE handler.
 *
 * It lives in its own module rather than in `rooms.ts` because `rooms.ts`
 * imports the SSE handler, so the handler cannot import back from it without a
 * cycle — and the handler needs the caller for exactly the same reason the REST
 * routes do: a room is membership-scoped, and the stream is a read.
 *
 * @module routes/room-caller
 */
import {
  agentCaller,
  authorOf,
  getRoomService,
  resolveOperatorAuthor,
  RoomError,
  type AuthorRecord,
} from '../services/rooms/index.js';
import { memberDirectory } from '../services/core/member-checks/member-directory.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import type { RequestFacts } from '../http/request-facts.js';
import type { CallerAccess } from './caller-access.js';
import { notePersonSessionMissing } from '../lib/person-without-session.js';
import { APPROVAL_TOKEN_HEADER } from '../services/core/capabilities/approval-wording.js';
import { gateAccessFor, isAtThisComputer } from '../services/core/auth/gate-policy.js';
import type { Context } from 'hono';
import {
  mintRoomAuthorPass,
  roomAuthorRefusalOf,
  type RoomAuthorAccess,
  type RoomAuthorPass,
} from '../services/core/capabilities/context/room-author.js';
import { sendRoomError } from './room-error-response.js';
import {
  callerContext,
  type CallerIdentity,
  type CallerPass,
} from '../services/core/capabilities/context/caller.js';

/** What {@link resolveCaller} reads: the raw agent header and what the chain resolved. */
type CallerFacts = Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'>;

/**
 * Who this request is.
 *
 * A refusal, then three branches, in this order:
 *
 * 0. **A caller presenting an agent token this machine cannot verify is
 *    refused**, 401 `AGENT_IDENTITY_UNVERIFIED`. See below — it is the one
 *    branch that answers nobody.
 * 1. **An agent presenting a valid identity token** acts as itself, minted on
 *    its `agentPath`. First on purpose: an agent running under the owner's
 *    session still posts as itself, not as the owner.
 * 2. **A signed-in account** acts as the human author bound to it. The caller's
 *    `user` is only ever set by the session gate. A write needs a browser
 *    session: an API key reads as its account but never writes as it
 *    (DOR-3330), 401 `PERSON_SESSION_REQUIRED`.
 * 3. **Anything else** is the person at the keyboard when it only reads, or
 *    when nobody owns this install yet: whoever owns it, or the unbound
 *    `'local'` author when nobody does. **A write needs the owner's session
 *    once an owner exists** (DOR-3330): without it a write is refused, 401
 *    `PERSON_SESSION_REQUIRED`, and the person's one step-up at this computer
 *    is what answers it. Reads stay free, but only for a request the session
 *    gate classifies as this computer with login off (DOR-5534): the gate
 *    refuses a request from Wi-Fi or a tunnel with no sign-in, branch 0 refuses
 *    an agent header that does not verify, and a valid one reads as its agent
 *    (`__tests__/room-entries-read-this-computer-only.test.ts`; the agent
 *    rows: V7 in `room-caller-person-session.test.ts`).
 *
 * ## Why an unverifiable token is refused rather than ignored (DOR-1361)
 *
 * It used to fall through to branch 3, because branch 1 asks
 * {@link getRequestAgentIdentity} — "WHICH agent is this" — and a revoked or
 * expired token left that empty. **It no longer does** (DOR-486): resolution now
 * NAMES a shut-off agent, so that the capability gate can tell one from a
 * stranger, and branch 1 tests `!identity.inactive` to keep answering exactly as
 * described here. So an agent that kept following the protocol
 * after its token died resolved to the INSTALL OWNER, and passed every
 * `caller.kind !== 'human'` gate the room routes hang off it.
 *
 * That is not privilege escalation on a single-identity install: dropping the
 * header entirely reaches branch 3 too, which is the documented DOR-505
 * residual. It is **attribution laundering**, and it is worse than a lenient
 * read looks. A dead agent's uploads, renames and halts were recorded as the
 * person's own, and the routes that state "only a person may do this" — the
 * attachment upload, the handle rename whose TSDoc rests the absence of a rate
 * limit on it, `POST /:id/halt` — were not enforcing the invariant they claim.
 *
 * So the question the refusal asks is the WIDER one,
 * {@link presentsAgentIdentity}: is a machine calling at all? A token that did
 * not resolve still says yes, and a person in the cockpit never sends the header
 * (the cockpit has no code that does). `GET /:id/sessions` refused on exactly
 * this predicate from DOR-1357, one route at a time; putting it here makes it
 * one answer for every room route, including the ones added after this line.
 *
 * **Throwing, rather than returning a refusal.** Every room route already funnels
 * a {@link RoomError} through `roomRoute` (`routes/room-route.ts`), so a new
 * route inherits this without doing anything, and one that forgets a `try` fails loudly rather than
 * quietly acting as the owner.
 *
 * **It comes before visibility, and that is a narrower disclosure than the check
 * it generalizes.** DOR-1357 deliberately ran `GET /:id/sessions`'s visibility
 * check first, so an agent probing room ids could not tell 403 from 404. Here
 * nothing is looked up at all: a caller whose token does not verify gets the
 * same 401 for a room that exists and one that does not.
 *
 * The owner reaches this through {@link AuthorRegistry.bindOwner} in branches 2
 * and 3 alike, which is what rebinds the `'local'` sentinel onto their account
 * the first time they ask for anything.
 *
 * **Branch 3 is why turning login off again is not a data loss.** It resolves to
 * the same author id the signed-in owner uses, so their rooms, memberships and
 * read cursors are exactly where they left them. Minting a second `'local'`
 * author there would have stranded every one of them.
 *
 * **Branch 2 checks that the session IS the owner rather than assuming it.**
 * ADR 260727-184933 D6 keeps this install single-user for good, so a session
 * that is not the owner's cannot occur — and that is exactly why the check is
 * cheap and worth keeping. If the invariant ever broke, assuming would hand the
 * sentinel, and with it every room on the machine, to whoever asked first.
 *
 * Author identity is never read from the request body. A client that could name
 * its own author could post as anyone in the room — and, since every room read
 * is scoped to the caller's membership, could read any room by naming a member
 * of it.
 *
 * Takes a request's facts (`http/request-facts.ts`). A route builds them with
 * `honoRequestFacts`; a WebSocket upgrade runs no chain, so it builds them from
 * its headers and the identity it resolved for itself
 * (`upgradeCaller` in `services/core/streams/stream-upgrade-auth.ts`).
 * Only the raw `X-DorkOS-Agent` header decides the refusal above, so a surface
 * that somehow skips identity resolution fails closed instead of open.
 *
 * @param facts - The raw headers, the resolved agent identity and, when the
 *   gate proved one, the resolved account.
 * @param access - What the caller is about to do; a write unless said
 *   otherwise, so a new call site fails closed (`callerAccessOf` in `caller-access.ts`).
 * @throws {RoomError} `AGENT_IDENTITY_UNVERIFIED` when the caller presented an
 *   agent token this machine could not verify.
 * @throws {RoomError} `PERSON_SESSION_REQUIRED` for a write with no session
 *   once an owner exists.
 */
export function resolveCaller(facts: CallerFacts, access: CallerAccess = 'write'): AuthorRecord {
  return ladderAnswer(facts, access).author;
}

/**
 * {@link resolveCaller}'s ladder, with whether its last rung answered: the
 * person at the keyboard (the operator).
 *
 * @param facts - As for {@link resolveCaller}.
 * @param access - As for {@link resolveCaller}.
 */
function ladderAnswer(
  facts: CallerFacts,
  access: CallerAccess
): { author: AuthorRecord; operatorRung: boolean } {
  // The ladder lives in the member directory (member-checks §6.3); this builds its caller
  // from the request's facts and maps the answer back to an author and today's words.
  // `!identity.inactive` keeps a revoked or expired token out of the agent rung (DOR-486):
  // only the raw header decides the refusal, so a surface that skips resolution fails closed.
  const identity =
    facts.agentIdentity && !facts.agentIdentity.inactive ? facts.agentIdentity : undefined;
  const session = facts.user;
  const registry = getRoomService().authorRegistry;
  const verified = identity ? agentCaller(registry, identity) : undefined;
  const answer = memberDirectory().resolveMember(
    {
      door: 'route',
      ...(verified ? { agent: verified.agent } : {}),
      agentTokenPresented: presentsAgentIdentity(facts),
      ...(session
        ? {
            account: {
              userId: session.userId,
              browserSession: session.credential === 'cookie',
              ...(session.credentialId !== undefined ? { keyId: session.credentialId } : {}),
            },
          }
        : {}),
    },
    access
  );
  // The directory only reads; the note for a write with no session is this door's.
  if ('reason' in answer && answer.reason === 'no-session-write') notePersonSessionMissing(facts);
  // The operator through the rooms barrel, as before, so this door reads the same seam.
  if ('actsAs' in answer && 'operator' in answer.actsAs) {
    return { author: resolveOperatorAuthor(registry), operatorRung: true };
  }
  return { author: authorOf(registry, answer, verified?.author), operatorRung: false };
}

/**
 * The caller's room author for one capability call, as the HTTP dispatcher
 * hands it to a handler (`context.roomAuthor`, ADR 261125-114705, amendment
 * 13): {@link resolveCaller} itself, so one ladder decides, run only when the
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
    const { author, operatorRung } = ladderAnswer(facts, access);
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
 *   The kind is what is compared: the author and the caller come from the same
 *   facts.
 * - "Under the ladder's last rung" is the ladder's own answer (it acted as the
 *   operator) on a request the session gate let in with no credential: its
 *   own answer for login off or no owner yet (`gateAccessFor`).
 * - When it names nobody, the author is only one of two: the verified agent's
 *   own row (its token verified; only the folder lookup failed), or the person
 *   at this computer under the ladder's last rung (a request from this
 *   computer, not Wi-Fi, a tunnel or remote access, carrying no account, no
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
 * author, or `undefined` when it met none. The dispatcher sends it whatever the
 * handler returned or threw after: code a handler runs after catching it still
 * runs, but the response is always the refusal.
 *
 * @param c - The request.
 * @param pass - The pass minted for this call.
 */
export function roomAuthorRefusal(c: Context, pass: RoomAuthorPass): Response | undefined {
  const refusal = roomAuthorRefusalOf(pass);
  // No caller resolved, so nobody is the owner asking, as on the room routes.
  return refusal === undefined
    ? undefined
    : sendRoomError(c, refusal, 'capability room author', () => false);
}
