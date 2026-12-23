/**
 * Who a room capability is acting for, as a room author (moved out of
 * `room-capabilities.ts`, which re-exports it).
 *
 * @module services/rooms/service/room-caller-author
 */
import { logger } from '../../../lib/logger.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import type { AuthorRecord, AuthorRegistry } from '../author-registry.js';
import {
  memberDirectory,
  type MemberCaller,
  type RefusalReason,
  type Resolution,
} from '../../core/member-checks/member-directory.js';
import {
  capabilityCaller,
  roomViewerFor,
  type RoomViewer,
} from '../../core/member-checks/member-gate.js';
import { resolveOperatorAuthor } from '../operator-author.js';
import { RoomError, type RoomErrorCode } from '../room-errors.js';
import type { RoomService } from '../room-service.js';
import { armOwnRoomReply } from '../limits/own-room-reply.js';

/**
 * Read the working directory from the verified invocation, never a tool argument.
 *
 * @param context - The capability invocation context.
 * @returns The session's working directory.
 * @throws {RoomError} `ATTACHMENT_PATH_REFUSED` when this surface has no working directory.
 */
export function requireAgentCwd(context: CapabilityHandlerContext): string {
  if (!context.cwd) {
    throw new RoomError(
      'ATTACHMENT_PATH_REFUSED',
      'Attaching a file needs a working directory to read it from, and this surface has none. ' +
        'Post the message without attachments.'
    );
  }
  return context.cwd;
}

/**
 * Who is calling, as a room author — the same answers `resolveCaller`
 * (`routes/room-caller.ts`) gives the HTTP room routes, asked in the same order.
 *
 * 1. **An agent that presented a VALID identity token** acts as itself. This is
 *    the case every one of these tools is for, and the id is resolved from the
 *    token's `agentPath`, never from a tool argument: an author a caller could
 *    name is an author a caller could impersonate, and every room read is scoped
 *    to the caller's membership, so naming a member would also be a way to read
 *    their rooms.
 * 2. **A caller whose agent token did NOT verify is refused.** A revoked or
 *    expired agent is still an agent, so it must never fall through into the
 *    branches below.
 * 3. **A signed-in person** acts as THEMSELVES — the owner when it is the owner,
 *    and their own author when it is anybody else.
 * 4. **A chat with no agent identity is refused** (DOR-2863). The in-session
 *    server names the calling chat, and a chat speaks for its agent, never for
 *    the person, so the rung below is not open to it.
 * 5. **Nobody the surface could name** is the person at the keyboard, and ONLY
 *    when login is off. With login off there is genuinely nothing left to tell a
 *    local program from the operator (the documented DOR-505 residual, which this
 *    domain cannot close). With login ON, an unattributable caller is refused.
 *
 * **Branch 5's guard is the reason this function exists at all.** It used to
 * resolve every non-agent caller to the install owner unconditionally, which with
 * login on made "authenticated as somebody" mean "acting as the owner": an
 * invited person's API key would read the owner's direct messages and post under
 * the owner's name. The fix is not a narrower fallback but a REFUSAL — falling
 * back to the owner because we could not name the caller is precisely the
 * inference that was wrong, and a login-on install has no honest default.
 *
 * **Branch 2 is the same lesson, learned again on the other axis (DOR-1361).**
 * `context.identity` answers "WHICH agent", and an unverifiable token used to
 * leave it empty — so a revoked agent reached branch 5 and, on the login-OFF
 * default, acted as the operator: `post_to_room` wrote under the person's name
 * and `read_room_history` handed back their rooms. `agentIdentityPresented` is
 * the wider fact the two HTTP surfaces now state, and it is what makes this
 * function agree with `resolveCaller` rather than merely resemble it.
 *
 * **Branch 2 now has TWO ways in, and the second is newer than this text
 * (DOR-486).** A revoked or expired token no longer leaves `context.identity`
 * empty — it fills it with an identity marked `inactive`, because the capability
 * gate has to tell a shut-off agent from a stranger (an unidentified caller gets
 * the widest tier ceiling, so erasing a revoked agent WIDENED it). Presence
 * therefore stopped meaning "verified", and this branch tests the mark as well
 * as the wider fact. Measured with real tokens before the test landed: a revoked
 * token read room history `200`, and an expired one posted `200`.
 *
 * Callers outside this file go through {@link callerViewer}, which asks this
 * ladder once; a second copy of it is the copy that gets it wrong (DOR-2055).
 *
 * @internal Exported for testing.
 * @param rooms - The rooms service, for its author registry.
 * @param context - What the registry resolved about this call.
 * @returns The author these verbs act as.
 * @throws {RoomError} `AGENT_IDENTITY_UNVERIFIED` when the caller presented an
 *   agent token this machine could not verify, and `UNIDENTIFIED_CALLER` when
 *   login is on and the surface named neither an agent nor a person.
 */
export function callerAuthor(rooms: RoomService, context: CapabilityHandlerContext): AuthorRecord {
  // The ladder lives in the member directory (member-checks §6.3); this builds its caller
  // from what the registry resolved and maps the answer back to an author and today's words.
  // `!context.identity.inactive` keeps a revoked or expired token out of the agent rung (DOR-486):
  // it is a token that cannot be verified, and must never fall through.
  const live = context.identity && !context.identity.inactive ? context.identity : undefined;
  const verified = live ? agentCaller(rooms.authorRegistry, live) : undefined;
  // The capability door's one caller builder, with the agent the rooms verified in place of
  // the gate's (whose id it leaves `null`).
  const { agent: _gateAgent, ...caller } = capabilityCaller(context);
  const answer = memberDirectory().resolveMember(
    { ...caller, named: 'room-capability', ...(verified ? { agent: verified.agent } : {}) },
    'write'
  );
  return authorOf(rooms.authorRegistry, answer, verified?.author);
}

/**
 * {@link callerAuthor}, with the caller's room viewer (spec `member-checks` §8.4): the
 * capability door's maker over the member the gate handed on. The author is resolved once.
 *
 * @param rooms - The rooms service, for its author registry.
 * @param context - What the registry resolved about this call.
 * @param access - What the verb is about to do: `'write'` for a verb that changes a room. The
 *   capability door reads the member its gate already asked at the verb's tier, so no answer
 *   turns on it today; it is said here so the door is told, as the route door is.
 * @throws {RoomError} As {@link callerAuthor} does.
 */
export function callerViewer(
  rooms: RoomService,
  context: CapabilityHandlerContext,
  access: 'read' | 'write'
): { author: AuthorRecord; viewer: RoomViewer } {
  const author = callerAuthor(rooms, context);
  const viewer = roomViewerFor({ door: 'capability', context }, access, { authorId: author.id });
  return { author, viewer };
}

/**
 * A live verified agent, for the member directory: its author, resolved once (today's
 * first rung, the same single `resolveAgent` call), and the agent the directory is told
 * about. Its id is the manifest id that author row was minted for, or `null` (an old
 * row, or none minted); it never decides membership.
 *
 * @param registry - The rooms' author registry.
 * @param identity - A live, verified agent identity.
 */
export function agentCaller(
  registry: AuthorRegistry,
  identity: { agentPath: string; displayName: string }
): { author: AuthorRecord; agent: NonNullable<MemberCaller['agent']> } {
  const author = registry.resolveAgent(identity.agentPath, identity.displayName);
  return {
    author,
    agent: {
      agentId: author.mintedForManifestId ?? null,
      roomsHandle: { agentPath: identity.agentPath, displayName: identity.displayName },
    },
  };
}

/** The words for a caller the rooms refuse without saying which credential it was. */
const CANNOT_USE_ROOMS = 'This call can’t use rooms. Sign in, or use an API key from Settings.';

/** The refusals whose reason the server log keeps, since the caller's words leave it out. */
const LOGGED_REASONS: ReadonlySet<RefusalReason> = new Set(['legacy-key', 'approval-retry']);

/**
 * The code and words for each refusal, the same at both doors. The code is the one the
 * member directory carries; a test holds the two equal.
 *
 * @internal Exported for testing.
 */
export const ROOM_REFUSALS: Readonly<
  Record<RefusalReason, { code: RoomErrorCode; words: string }>
> = {
  'agent-unverified': {
    code: 'AGENT_IDENTITY_UNVERIFIED',
    words:
      'That agent identity could not be verified. Its token may have been revoked, or it may have expired.',
  },
  'chat-without-agent': {
    code: 'UNIDENTIFIED_CALLER',
    words: 'This chat has no agent of its own, so it cannot act in rooms. Start it from an agent.',
  },
  'named-nobody': {
    code: 'UNIDENTIFIED_CALLER',
    words:
      'This DorkOS requires a login, and this call named nobody. Present an agent token or sign in.',
  },
  'key-writes': { code: 'PERSON_SESSION_REQUIRED', words: 'Post as yourself from the DorkOS app.' },
  'no-session-write': {
    code: 'PERSON_SESSION_REQUIRED',
    words: 'Confirm it’s you with your password to do this.',
  },
  'legacy-key': { code: 'UNIDENTIFIED_CALLER', words: CANNOT_USE_ROOMS },
  'approval-retry': { code: 'UNIDENTIFIED_CALLER', words: CANNOT_USE_ROOMS },
  'directory-unwired': {
    code: 'UNIDENTIFIED_CALLER',
    words: 'DorkOS is still starting, so it can’t tell who is calling yet.',
  },
};

/**
 * The author a resolved caller acts as, or today's refusal, thrown. The owner reaches
 * their author through `bindOwner`, which rebinds the unbound `'local'` sentinel onto
 * their account the first time they ask for anything; anybody else gets their own.
 *
 * @param registry - The rooms' author registry.
 * @param answer - What the member directory resolved.
 * @param agentAuthor - The verified agent's author, already resolved, handed back for the agent answer.
 * @throws {RoomError} The refusal's code, with today's sentence.
 */
export function authorOf(
  registry: AuthorRegistry,
  answer: Resolution,
  agentAuthor?: AuthorRecord
): AuthorRecord {
  if ('reason' in answer) {
    if (LOGGED_REASONS.has(answer.reason)) {
      logger.info('[rooms] a caller was refused', { reason: answer.reason });
    }
    const { code, words } = ROOM_REFUSALS[answer.reason];
    throw new RoomError(code, words);
  }
  const { actsAs } = answer;
  if ('agent' in actsAs) {
    return agentAuthor ?? registry.resolveAgent(actsAs.agent.agentPath, actsAs.agent.displayName);
  }
  if ('owner' in actsAs) return registry.bindOwner(actsAs.owner);
  if ('human' in actsAs) return registry.human(actsAs.human);
  return resolveOperatorAuthor(registry);
}

/**
 * Who made a room tool call, as the server verified it (DOR-3107): the session
 * the in-session server vouched for, never an argument, which decides the
 * level the post's turns are held to; and whether a verified agent token stood
 * behind the call (Codex and OpenCode over the external server have one but no
 * session), so its post reads as an own agent's rather than a stranger's.
 *
 * @param context - The capability call's verified context.
 */
export function toolCallerOf(context: { sessionId?: string; identity?: unknown }): {
  callerSessionId?: string;
  callerAgentVerified?: boolean;
} {
  return {
    ...(context.sessionId !== undefined ? { callerSessionId: context.sessionId } : {}),
    ...(context.identity !== undefined ? { callerAgentVerified: true } : {}),
  };
}

/**
 * {@link toolCallerOf} for the `rooms.post` handler's own write, built as the post's arguments
 * are, right before it is written synchronously. It also hands the yes the same-room reply rule
 * gave this exact call (spec `fewer-asks` §8.2.1) to that write, so the record names this post
 * and no other (`../limits/own-room-reply.ts`).
 *
 * @param context - The capability call's verified context.
 * @param call - The call's parsed input, as the gate saw it.
 */
export function toolPostCallerOf(
  context: { sessionId?: string; identity?: unknown },
  call: object
): ReturnType<typeof toolCallerOf> {
  armOwnRoomReply(call);
  return toolCallerOf(context);
}
