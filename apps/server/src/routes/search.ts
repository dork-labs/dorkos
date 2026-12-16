/**
 * `GET /api/search` — one request answers "where did we talk about X", and
 * answers it only for whoever may see it (message-search spec §6.1, §7).
 *
 * One route, one envelope, no writes. It is thin by the route rule: it resolves
 * WHO is asking, asks the rooms domain what that caller may see, and hands both
 * to {@link answerSearch}. Every access rule it enforces is one that already
 * exists somewhere else — this router owns none of them, which is what keeps the
 * answer here and the answer in a room identical.
 *
 * **What is left here is the caller, and only the caller.** Everything that
 * happens once WHO is known — the schema refusal, the unknown-source refusal,
 * the default limit, the ranked read — moved to {@link answerSearch} when the
 * search service grew a second, HTTP-less caller (DOR-691). Two surfaces, one
 * decision.
 *
 * **Identity is resolved BEFORE the query is read, and the order is deliberate.**
 * It used to be the other way round, so a caller presenting an agent token this
 * machine could not verify was told their query was malformed: a 400 describing
 * the request of somebody who was never going to be answered either way. Now they
 * get the 401, and nothing about what they asked for is echoed back. A caller
 * this machine CAN identify still gets the 400 their query earned.
 *
 * ## Who gets what
 *
 * | Caller | Rooms | Sessions |
 * | --- | --- | --- |
 * | The operator, in the cockpit | all | all |
 * | An agent | the rooms it is in, above its `joinedSeq` | agent work sessions only |
 *
 * **A caller that presented an agent identity reaches agent work sessions and
 * never a person's own chat** — resolved or not, since a revoked token still says
 * a machine is calling (spec `audit-trail` §3.4). Every session at all needs two
 * independent conditions, and either one failing is enough to close the door:
 * the caller may do the named action `search.all_sessions` (the owner, as a
 * member of the space), and no agent header was presented.
 * Spec §7 records why one is not enough — the external MCP surface collapses
 * every caller onto a single Relay sender, and a caller that simply omits the
 * header resolves to the owner. Absence is never consent.
 *
 * ## Why this route refuses a short query
 *
 * Ranking is `ORDER BY bm25()`, whose cost is a function of how many rows MATCH
 * rather than how many come back (spec Amendment 1). So `t` is the most
 * expensive search there is and the least useful one, and a box that fires on
 * every keystroke pays for the two searches nobody wanted before the one they
 * did. The minimum length is enforced here; the debounce that goes with it
 * cannot be — this surface sees requests, not keystrokes — so it ships as
 * `SEARCH_DEBOUNCE_MS` for every caller to hold to.
 *
 * @module routes/search
 */
import { Hono } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { memberGateForRoute, memberMayAtRoute } from '../http/member-gate.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { namedRouteAction, type GateMember } from '../services/core/member-checks/member-gate.js';
import { getRoomService } from '../services/rooms/index.js';
import type { SearchAnswerer, SearchScope } from '../services/search/index.js';
import { readableSessionIds } from '../services/record/audit/session-visibility.js';
import { readerOfRequest } from './audit-reader.js';
import { resolveCallerViewer } from './room-caller.js';
import { sendRoomError } from './room-error-response.js';

/** What the search router reads. It writes nothing and holds no state. */
export interface SearchRouterDeps {
  /** Answers one search over the message index for an already-resolved caller. */
  answer: SearchAnswerer;
}

/**
 * The `/api/search` routes.
 *
 * @param deps - The index to read.
 * @returns The routes, for `app.route('/api/search', …)`.
 */
export function createSearchRoutes(deps: SearchRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.get('/', (c) => {
    const facts = honoRequestFacts(c);
    // Held for a refusal's wording, which differs for the owner (DOR-2457).
    let member: GateMember | undefined;
    try {
      const rooms = getRoomService();
      const caller = resolveCallerViewer(facts, 'read', 'search');
      const gate = memberGateForRoute(
        c,
        'GET /api/search',
        namedRouteAction('search.all_sessions')
      );
      if (gate instanceof Response) return gate;
      member = gate.member;
      // Every session is the named action `search.all_sessions`, which an agent member
      // and a caller the ladder made no member of are refused, and a caller whose token
      // did not verify never gets this far (`resolveCaller` throws a 401 first).
      //
      // **`presentsAgentIdentity` is deliberately redundant, and stays.** It is
      // the WIDER question — "is a machine calling at all" — and it is a second
      // lock on one specific regression: an unverifiable agent token used to fall
      // through to the install owner, and DOR-1361 is the fix that stopped it. If
      // that branch order is ever loosened again, this line is what keeps a
      // person's own chats closed while the room routes are being argued about.
      //
      // A machine gets agent work sessions only, through the same rule every
      // transcript read uses (spec `audit-trail` §3.4): `readableSessionIds`,
      // which is `canRead` with a session standing in for a row. That is the
      // agent's scope, not a member decision.
      const agent = presentsAgentIdentity(facts);
      const sessions: SearchScope['sessions'] = agent
        ? {
            readable: (ids) => readableSessionIds(readerOfRequest(facts), ids),
          }
        : memberMayAtRoute(c, member, 'search.all_sessions');

      const answer = deps.answer(
        { rooms: rooms.searchScope(caller.viewer()), sessions },
        readQuery(c)
      );
      if (!answer.ok) return problem(c, 'invalid_request', { detail: answer.detail });
      return c.json(answer.response);
    } catch (err) {
      return sendRoomError(c, err, 'GET /api/search', () =>
        memberMayAtRoute(c, member, 'rooms.see_error_detail')
      );
    }
  });

  return router;
}
