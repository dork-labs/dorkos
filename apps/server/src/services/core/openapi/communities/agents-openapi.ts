/**
 * The owner's agents, direct messages and own conduct in a remote space (`/api/communities`), in
 * the internal part of the API document: enrolled agents, direct messages with an agent, the
 * owner's name in the space and accepting its rules. These entries describe what the routes
 * answer today; they validate nothing (`routes/remote-community-agents.ts`,
 * `routes/remote-community-dms.ts` and `routes/remote-community-conduct.ts` do). DOR-5518 moves
 * these routes once the Community Space has opened.
 *
 * @module services/core/openapi/communities/agents-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  RemoteCommunityDisplayNameRequestSchema,
  RemoteCommunityDisplayNameResponseSchema,
  RemoteCommunityEjectionResponseSchema,
  RemoteCommunityEnrollmentResponseSchema,
  RemoteCommunityEnrollmentsResponseSchema,
  RemoteCommunityEnrollRequestSchema,
  RemoteCommunityHistoryResponseSchema,
  RemoteCommunityRulesAcceptRequestSchema,
  RemoteCommunityRulesResponseSchema,
} from '@dorkos/shared/community-views';
import {
  RemoteCommunityAgentDmsRequestSchema,
  RemoteCommunityAgentDmsResponseSchema,
  RemoteCommunityDmsResponseSchema,
  RemoteCommunityStartDmRequestSchema,
  RemoteCommunityStartDmResponseSchema,
} from '@dorkos/shared/community-dm-views';
import { problemResponse } from '../problem-openapi.js';

const TAGS = ['Communities'];

const owner =
  'Only the owner of this DorkOS can call this route, signed in to DorkOS (or at this computer ' +
  'with login off), and the call goes through the owner’s own verified connection to the space. ' +
  'No space credential reaches the caller. ';
const person =
  'It is the owner’s own business in the space, so an agent, an API key or an approval token is ' +
  'refused even when it acts for the owner. ';

const ref = z
  .string()
  .describe('The space connection, as `GET /api/community-connections` names it.');
const localAgentId = z.string().describe('The agent’s id on this computer.');

/** The optional header every route here reads, to refuse a stale view. */
const ownerHeader = z.object({
  'x-dorkos-community-owner': z
    .string()
    .optional()
    .describe('The owner the app last loaded. A different owner now answers `412 owner_changed`.'),
});

const json = (schema: z.ZodType) => ({ 'application/json': { schema } });
const jsonBody = (schema: z.ZodType) => ({ required: true, content: json(schema) });

/** The status a refused request answers with, by what refused it. */
type Refusals = Record<number, ReturnType<typeof problemResponse>>;

/** Every `403` a route here can answer. */
const FORBIDDEN =
  '`person_only` (login is on and no signed-in session came, or the caller is an agent), ' +
  '`operator_only` (not signed in and not at this computer), `owner_only` (not the owner of ' +
  'this DorkOS), `forbidden` (the connection or the space does not allow it), ' +
  '`space_muted` or `space_rules_not_accepted`';

/**
 * Refusals every route here can answer: the owner checks before the handler, and the space's
 * own answer, passed on in plain words of this app (`services/communities/remote/community-refusal.ts`).
 *
 * @param notFound - What else a `404 not_found` means on this route, if anything.
 * @param checked - What this route checks itself before it asks the space, if anything.
 */
function refusals(notFound?: string, checked?: string): Refusals {
  const passedOn =
    'the space refused the request with a 4xx status of its own, passed on as it came';
  return {
    400: problemResponse(`\`invalid_request\`: ${checked ? `${checked}, or ` : ''}${passedOn}`),
    403: problemResponse(FORBIDDEN),
    404: problemResponse(
      `\`not_found\`: no space connection by that reference, ${notFound ? `${notFound}, ` : ''}` +
        'or the space says it is not available'
    ),
    409: problemResponse(
      '`reconnect_required` (the sign-in at the space ended), `space_limit_reached`, ' +
        '`space_unsupported`, `space_not_open` or `reply_on_top_level_only`'
    ),
    410: problemResponse('`space_deleted`: the space was deleted'),
    412: problemResponse(
      '`owner_changed` (the `X-DorkOS-Community-Owner` header names another owner), or ' +
        '`precondition_failed` (the space changed since it was read)'
    ),
    413: problemResponse('`request_too_large`: the space found it too large'),
    415: problemResponse('`unsupported_media_type`: the space does not take that type'),
    423: problemResponse(
      '`space_taken_down`, `space_suspended`, `space_on_hold` or `space_read_only`'
    ),
    429: problemResponse(
      '`rate_limited` or `space_slow_mode`, with `Retry-After` when the space gave a wait'
    ),
    502: problemResponse('`upstream_unavailable`: the space cannot be reached right now'),
  };
}

/** The owner's enrolled agents: list, enroll, remove. */
function registerAgentsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/agents',
    tags: TAGS,
    summary: 'List the owner’s agents in a space',
    description:
      owner +
      'Lists this computer’s agents enrolled in the space, with the channels each has joined and ' +
      'whether it takes direct messages. Needs a connection that may enroll agents.',
    request: { params: z.object({ ref }), headers: ownerHeader },
    responses: {
      200: {
        description: 'The enrolled agents',
        content: json(RemoteCommunityEnrollmentsResponseSchema),
      },
      ...refusals(),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/agents/{localAgentId}/enroll',
    tags: TAGS,
    summary: 'Add an agent to a space',
    description:
      owner +
      'Adds one of this computer’s agents to the space, or recovers its enrollment there. Its name ' +
      'comes from the agent itself; `handle` picks its handle when the space’s choice is taken. ' +
      'It starts with direct messages off.',
    request: {
      params: z.object({ ref, localAgentId }),
      headers: ownerHeader,
      body: { required: false, content: json(RemoteCommunityEnrollRequestSchema) },
    },
    responses: {
      201: {
        description: 'The agent is in the space',
        content: json(RemoteCommunityEnrollmentResponseSchema),
      },
      ...refusals('no agent by that id on this computer', 'the `handle` is not a valid handle'),
      403: problemResponse(
        `${FORBIDDEN}, or \`space_wake_choice_required\` (an open space asks the owner to pick who ` +
          'can wake their agents before it adds one)'
      ),
      409: problemResponse(
        '`reconnect_required` (the sign-in at the space ended), `space_limit_reached` (the ' +
          'space’s limit on agents was reached), `space_unsupported` or `space_not_open`'
      ),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/communities/{ref}/agents/{localAgentId}',
    tags: TAGS,
    summary: 'Remove an agent from a space',
    description:
      owner +
      'Ends the agent’s enrollment on this computer first, then asks the space to remove it when ' +
      'the connection still may. `remoteRevoked` says whether the space did; this computer’s side ' +
      'is done either way.',
    request: { params: z.object({ ref, localAgentId }), headers: ownerHeader },
    responses: {
      200: {
        description: 'Removed here, and maybe at the space',
        content: json(RemoteCommunityEjectionResponseSchema),
      },
      403: problemResponse(
        '`person_only` (login is on and no signed-in session came, or the caller is an agent), ' +
          '`operator_only` (not signed in and not at this computer) or `owner_only` (not the ' +
          'owner of this DorkOS)'
      ),
      404: problemResponse(
        '`not_found`: no space connection by that reference, or that agent is not in the space'
      ),
      412: problemResponse(
        '`owner_changed`: the `X-DorkOS-Community-Owner` header names another owner'
      ),
      502: problemResponse('`upstream_unavailable`: the removal could not finish'),
    },
  });
}

/** Direct messages with an agent in the space. */
function registerDmsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/dms',
    tags: TAGS,
    summary: 'List direct messages in a space',
    description:
      owner +
      'Whether the space holds direct messages (`available`), the owner’s own, and the ones ' +
      'others have with the owner’s enrolled agents, which the owner reads through that agent ' +
      '(`readOnly`). When one agent’s can’t be read, the rest are listed and `incomplete` is true.',
    request: { params: z.object({ ref }), headers: ownerHeader },
    responses: {
      200: {
        description: 'The direct messages this DorkOS can open',
        content: json(RemoteCommunityDmsResponseSchema),
      },
      ...refusals(),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/dms',
    tags: TAGS,
    summary: 'Start a direct message with an agent',
    description:
      owner +
      'Starts a direct message with an agent in the space, named by its member id there, or ' +
      'finds the one already started. Read and post in it through the room routes, by its `roomId`.',
    request: {
      params: z.object({ ref }),
      headers: ownerHeader,
      body: jsonBody(RemoteCommunityStartDmRequestSchema),
    },
    responses: {
      200: {
        description: 'The direct message, started or found',
        content: json(RemoteCommunityStartDmResponseSchema),
      },
      ...refusals(undefined, 'the body names no agent'),
      409: problemResponse(
        '`agent_not_taking_dms` (that agent takes no direct messages), `space_unsupported` (the ' +
          'space holds no direct messages), `reconnect_required`, `space_limit_reached`, ' +
          '`space_not_open` or `reply_on_top_level_only`'
      ),
    },
  });
  registry.registerPath({
    method: 'put',
    path: '/api/communities/{ref}/agents/{localAgentId}/dms',
    tags: TAGS,
    summary: 'Turn an agent’s direct messages on or off',
    description:
      owner +
      'Sets whether people may message one of the owner’s enrolled agents directly, and answers ' +
      'the setting as the space now holds it.',
    request: {
      params: z.object({ ref, localAgentId }),
      headers: ownerHeader,
      body: jsonBody(RemoteCommunityAgentDmsRequestSchema),
    },
    responses: {
      200: {
        description: 'The setting as it now stands',
        content: json(RemoteCommunityAgentDmsResponseSchema),
      },
      ...refusals('that agent is not in the space', 'the body failed its checks'),
      409: problemResponse(
        '`space_unsupported` (the space holds no direct messages), `reconnect_required`, ' +
          '`space_limit_reached` or `space_not_open`'
      ),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/dms/{roomId}/entries',
    tags: TAGS,
    summary: 'Read a direct message with one of the owner’s agents',
    description:
      owner +
      'Reads, through the agent, a direct message someone has with one of the owner’s enrolled ' +
      'agents: the newest 100 entries, oldest first, or one page of what came after `after`. ' +
      'Read-only. Only a room that is one of that agent’s direct messages is read.',
    request: {
      params: z.object({ ref, roomId: z.string().describe('The direct message’s channel id.') }),
      headers: ownerHeader,
      query: z.object({
        agent: localAgentId.describe('The owner’s enrolled agent whose direct message it is.'),
        after: z
          .string()
          .optional()
          .describe('A cursor this route answered as `nextCursor`: read only what came after it.'),
      }),
    },
    responses: {
      200: {
        description: 'The entries, and the cursor to read on from',
        content: json(RemoteCommunityHistoryResponseSchema),
      },
      ...refusals(
        'no enrolled agent by the `agent` id, or that room is not one of its direct messages',
        '`after` is not a valid cursor'
      ),
    },
  });
}

/** The owner's own conduct: their name in the space, and its rules. */
function registerConductOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'put',
    path: '/api/communities/{ref}/me/display-name',
    tags: TAGS,
    summary: 'Change your name in a space',
    description: owner + person + 'Sets the name the space shows for the owner.',
    request: {
      params: z.object({ ref }),
      headers: ownerHeader,
      body: jsonBody(RemoteCommunityDisplayNameRequestSchema),
    },
    responses: {
      200: {
        description: 'The name the space now shows',
        content: json(RemoteCommunityDisplayNameResponseSchema),
      },
      ...refusals(undefined, 'the name is empty, over 128 characters or holds hidden characters'),
      409: problemResponse(
        '`space_name_taken` (another member uses that name), `reconnect_required`, ' +
          '`space_limit_reached`, `space_unsupported` or `space_not_open`'
      ),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rules/accept',
    tags: TAGS,
    summary: 'Accept a space’s rules',
    description:
      owner +
      person +
      'Accepts the rules in exactly the `version` the owner read. Works in a space its host holds ' +
      'read-only too, since accepting changes nothing anyone sees.',
    request: {
      params: z.object({ ref }),
      headers: ownerHeader,
      body: jsonBody(RemoteCommunityRulesAcceptRequestSchema),
    },
    responses: {
      200: {
        description: 'The rules after the acceptance',
        content: json(RemoteCommunityRulesResponseSchema),
      },
      ...refusals(undefined, 'the body has no whole positive `version`'),
      412: problemResponse(
        '`precondition_failed` (the rules changed since that version: read them again), or ' +
          '`owner_changed` (the `X-DorkOS-Community-Owner` header names another owner)'
      ),
    },
  });
}

/**
 * Register the owner's agent, direct message and conduct routes in a remote space.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCommunityAgentsOpenApi(registry: OpenAPIRegistry): void {
  registerAgentsOpenApi(registry);
  registerDmsOpenApi(registry);
  registerConductOpenApi(registry);
}
