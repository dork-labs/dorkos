/**
 * Read state HTTP API (team-room-home spec §D4) — where a person left off in
 * every kind of thread they read. Moving a cursor is the capability
 * `read-cursors.advance` on the mount
 * (`services/identity/doors/read-state-capability.ts`, DOR-4978), on the same
 * caller's room author; reading one back stays here.
 *
 * Its own router rather than more surface on `rooms.ts`, because a read cursor
 * is not a room concept: the same table answers for rooms, agent sessions and
 * the inbox, and only one of those three is a room. Hanging it off `/api/rooms`
 * would have made a session's cursor a room endpoint forever.
 *
 * **The cursor written is always the caller's.** `resolveCaller` decides who
 * that is — the same resolution the room routes use, and for the same reason:
 * identity read from a path or a body would let any client move (and therefore
 * read back) anyone else's read state. There is deliberately no way to name a
 * user in this request.
 *
 * **And only people have read state here.** `read_cursors` is the user-side
 * store by contract (ADR 260808-140956); what an AGENT has been shown is
 * `room_members.last_read_seq`, which survives and is written by the ambient
 * participation loop, never by this route. So a caller the server resolves as
 * an agent is refused rather than quietly given a row of its own — the same
 * boundary reacting draws, with the same `PEOPLE_ONLY` code.
 *
 * @module routes/read-cursors
 */
import { Hono, type Context } from 'hono';
import {
  ReadCursorParamsSchema,
  type ReadCursorResponse,
} from '@dorkos/shared/read-cursor-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { getReadCursorService } from '../services/core/read-cursor-service.js';
import {
  getRoomService,
  getWelcomeBackGreeter,
  type AuthorRecord,
} from '../services/rooms/index.js';
import type { ReadStateDoorDeps } from '../services/identity/doors/read-state-capability.js';
import { resolveCaller } from './room-caller.js';
import { sendRoomError } from './room-error-response.js';

const router = new Hono<ApiEnv>();

/**
 * What `read-cursors.advance` writes through, as this router reached it: the
 * read-cursor store, the room service's own cursor write, and the welcome-back
 * greeter, each read at call time. Boot hands it to the mount
 * (`startup/steps/capabilities.ts`), and so does a route test.
 */
export const readStateDoorDeps: ReadStateDoorDeps = {
  cursors: {
    get: (userId, kind, threadId) => getReadCursorService().get(userId, kind, threadId),
    advance: (userId, kind, threadId, seq) =>
      getReadCursorService().advance(userId, kind, threadId, seq),
  },
  setRoomCursor: (roomId, viewer, seq) => {
    getRoomService().setReadCursor(roomId, viewer, seq);
  },
  personSeen: (authorId) => getWelcomeBackGreeter()?.personSeen(authorId),
};

/**
 * GET /:kind/:id — where the caller left off in one thread.
 *
 * The read half of `read-cursors.advance`, and it answers `{ cursor: null }` rather than
 * a 404 for a thread this person has never read: never-read is the state every
 * thread starts in, and a client that has to treat the ordinary case as an error
 * ends up treating a real failure as ordinary too.
 *
 * Same caller resolution, same refusal for agents, and the same absence of any
 * way to name a user — a cursor is only ever read back by whoever wrote it.
 */
router.get('/:kind/:id', (c) => {
  const parsedParams = ReadCursorParamsSchema.safeParse(c.req.param());
  if (!parsedParams.success) return validationProblem(c, parsedParams.error);
  const params = parsedParams.data;

  const caller = personOrRefuse(c);
  if (caller instanceof Response) return caller;

  const cursor = getReadCursorService().get(caller.id, params.kind, params.id);
  const body: ReadCursorResponse = { cursor };
  return c.json(body);
});

/**
 * The person this request is, or the refusal it earns.
 *
 * Two refusals, and they are different facts about the caller:
 *
 * - **401 `agent_identity_unverified`**, thrown by `resolveCaller` when the
 *   caller presented an agent token this machine could not verify. Answered
 *   through `sendRoomError` so it reads identically here and on the room routes
 *   — a caller that cannot be named is not a caller with no read state, it is a
 *   caller with a credential problem (DOR-1361).
 * - **403 `person_only`** for an agent that IS named. A 403 rather than a 404:
 *   there is nothing to hide here, and telling an agent "this is not yours to
 *   write" is more useful than pretending the route does not exist.
 *
 * @param c - The request, for the raw agent header and the resolved identity.
 */
function personOrRefuse(c: Context<ApiEnv>): AuthorRecord | Response {
  let caller: AuthorRecord;
  try {
    // A read position is the reader's own bookkeeping, never a word in the room.
    caller = resolveCaller(honoRequestFacts(c), 'read', 'read-cursors');
  } catch (err) {
    // No caller resolved, so nobody is the owner here.
    return sendRoomError(c, err, 'read-cursors', () => false);
  }
  if (caller.kind !== 'human') {
    return problem(c, 'person_only', { detail: 'Only people have read state.' });
  }
  return caller;
}

export default router;
