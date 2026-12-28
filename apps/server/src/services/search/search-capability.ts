/**
 * `GET /api/search` on the capability mount (`search.list`, DOR-4978): one request answers "where
 * did we talk about X", and answers it only for whoever may see it (message-search spec §6.1, §7).
 *
 * It resolves WHO is asking, asks the rooms domain what that caller may see, and hands both to
 * {@link answerSearch}. Every access rule it applies already exists somewhere else, which is what
 * keeps the answer here and the answer in a room identical.
 *
 * **Identity is resolved BEFORE the query is read, and the order is deliberate.** The mount asks
 * the hand route's own caller first (`roomCaller`, under the name `search`), so a caller presenting
 * an agent token this machine cannot verify gets the 401, and nothing about what they asked for is
 * echoed back. A caller it CAN identify still gets the 400 their query earned, in the service's own
 * sentence for the field that was wrong: so the declared input takes any query, and
 * {@link answerSearch} reads it.
 *
 * ## Who gets what
 *
 * | Caller | Rooms | Sessions |
 * | --- | --- | --- |
 * | The operator, in the app | all | all |
 * | An agent | the rooms it is in, above its `joinedSeq` | agent work sessions only |
 *
 * **A caller that presented an agent identity reaches agent work sessions and never a person's own
 * chat**, resolved or not, since a revoked token still says a machine is calling (spec
 * `audit-trail` §3.4). Every session at all needs two independent conditions, and either one
 * failing closes the door: the caller may do the named action `search.all_sessions` (the owner, as
 * a member of the space), and no agent identity was presented. Absence is never consent.
 *
 * ## Why it refuses a short query
 *
 * Ranking is `ORDER BY bm25()`, whose cost grows with how many rows MATCH, not with how many come
 * back (spec Amendment 1), so `t` is the most expensive search there is and the least useful one.
 * The minimum length is enforced here; the debounce that goes with it ships as
 * `SEARCH_DEBOUNCE_MS` for every caller to hold to.
 *
 * @module services/search/search-capability
 */
import { z } from 'zod';
import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_MAX_LIMIT,
  SEARCH_MIN_QUERY_LENGTH,
  SearchQuerySchema,
  SearchResponseSchema,
} from '@dorkos/shared/search-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/index.js';
import type { RebuiltRefusal } from '../core/capabilities/declarations/refusal-sentences.js';
import { memberMay, type RoomViewer } from '../core/member-checks/member-gate.js';
import type { SearchAnswerer } from './answer-search.js';
import type { SearchScope } from './search-service.js';

/** What a search reads. It writes nothing and holds no state. */
export interface SearchDoorDeps {
  /** Answers one search over the message index for an already-resolved caller. */
  readonly answer: SearchAnswerer;
  /** Which rooms this caller may search, and from where in each. */
  readonly roomScope: (viewer: RoomViewer) => SearchScope['rooms'];
  /** Which of these sessions the caller may read, by the rule every transcript read uses. */
  readonly readableSessions: (
    context: CapabilityHandlerContext,
    sessionIds: readonly string[]
  ) => ReadonlySet<string>;
}

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Message search, on `GET /api/search` (DOR-4978). */
    searchDoorDeps?: SearchDoorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function searchDoorDepsOf(deps: CapabilityDeps): SearchDoorDeps {
  if (!deps.searchDoorDeps) throw new Error('Message search is unavailable.');
  return deps.searchDoorDeps;
}

/** The tool code a query the search can't read is refused with. */
const SEARCH_UNREADABLE = 'SEARCH_UNREADABLE';

/** Above any address a server takes (16 KB of headers): a refusal may name the source asked for. */
const RefusalSchema = z.object({ error: z.string().min(1).max(20_000) });

/** Read the service's own sentence back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  return read.success
    ? { status: 400, code: 'invalid_request', detail: read.data.error }
    : undefined;
}

/** One query field as documented, but taken whatever it holds: {@link answerSearch} judges it. */
const asSent = (field: z.ZodType) => z.union([field, z.unknown()]).optional();

/** `search.list`: find messages by what was said in them. */
const searchCapability = defineCapability({
  id: 'search.list',
  title: 'Find messages by what was said in them',
  description:
    'One ranked read over the derived message index: rooms, Claude Code transcripts, Codex ' +
    'rollouts and OpenCode chats alike, in a single relevance order. A hit is a ' +
    'coordinate plus a marked excerpt (source, container, ordinal, role, timestamp), never the ' +
    'message itself. Matching is by word stem, not substring: `dogs` finds "dog", "dogs" and ' +
    '"DOGGED", and `ogs` finds nothing. The index is as fresh as the last five-minute sweep. ' +
    '**Who sees what**: the operator gets every room and every chat. An agent gets only the ' +
    'rooms it is in, each above the point it joined, and only agent work chats, never a ' +
    'person’s own chat. A search scoped to something the caller may not see returns exactly what ' +
    'a search for words nobody ever said returns. **The calling contract**: at least one word of ' +
    `${SEARCH_MIN_QUERY_LENGTH} characters, and wait ${SEARCH_DEBOUNCE_MS} ms after the last ` +
    `keystroke. \`limit\` is clamped to ${SEARCH_MAX_LIMIT} rather than refused. A source that ` +
    'could not be fully indexed adds one `warnings[]` entry naming it, never a failed request.',
  tier: 'observe',
  area: null,
  areaNote: 'reading; the rooms and chats searched are only those the caller may read',
  input: z
    .object({
      q: asSent(z.string()).describe(
        `Required. What to look for: at least one word of ${SEARCH_MIN_QUERY_LENGTH} characters.`
      ),
      limit: asSent(z.number().int().positive()).describe(
        `How many hits to return, at most ${SEARCH_MAX_LIMIT}.`
      ),
      source: asSent(SearchQuerySchema.shape.source).describe(
        'Narrow to one source. Without it, every source the caller may read is searched.'
      ),
    })
    .catchall(z.unknown()),
  output: SearchResponseSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/search',
      stability: 'stable',
      roomCaller: true,
      roomCallerDoor: 'search',
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the query could not be read, or it named a source that does not ' +
        'exist. The sentence says which field was wrong.',
      rebuilds: { [SEARCH_UNREADABLE]: rebuilt },
    },
  },
  invoke: async (deps, query, context) => {
    const caller = context.roomCaller;
    if (!caller) {
      throw new CapabilityToolError({
        code: 'SEARCH_NEEDS_REQUEST',
        error: 'Search answers on its own route.',
      });
    }
    const { answer, roomScope, readableSessions } = searchDoorDepsOf(deps);
    // **The agent check is deliberately redundant, and stays.** It is the WIDER question, "is a
    // machine calling at all", and a second lock on one regression: an unverifiable agent token
    // used to fall through to the install owner (DOR-1361). If the ladder's order is ever loosened
    // again, this line is what keeps a person's own chats closed.
    const agent = context.identity !== undefined || context.agentIdentityPresented === true;
    const sessions: SearchScope['sessions'] = agent
      ? { readable: (ids) => readableSessions(context, ids) }
      : memberMay(context, 'search.all_sessions');
    const found = answer({ rooms: roomScope(caller.viewer()), sessions }, query);
    if (!found.ok) throw new CapabilityToolError({ code: SEARCH_UNREADABLE, error: found.detail });
    return found.response;
  },
});

/** Message search, on `GET /api/search` on every server. */
export const searchDomain: CapabilityDomain = {
  name: 'search',
  assertDeps: searchDoorDepsOf,
  capabilities: [searchCapability],
};
