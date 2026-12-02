/**
 * The owner's reads of agents' requests for a connected app
 * (`routes/connector-management.ts`), described as they answer today. These
 * entries describe; they validate nothing.
 *
 * The answer is a union by `status`. The connector contract's own item
 * (`ConnectorAgentRequestItemSchema`) joins that union to the owner's fields
 * with an intersection of two closed objects, which no answer could satisfy as
 * JSON Schema, and it leaves out `approvedBy`, which this app adds. So each
 * status here is the contract's variant with the owner's fields added.
 *
 * @module services/core/openapi/connector-agent-requests-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { ConnectorAgentRequestStatusSchema } from '@dorkos/shared/connector-schemas';
import { ConnectorAgentApprovalSchema } from '@dorkos/shared/connector-exclusion-schemas';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import { problemResponse } from './problem-openapi.js';

const TAGS = ['Connectors'];

/** What the owner reads beside the agent's own view of a request. */
const OWNER_FIELDS = {
  agent: z.object({ id: z.string().min(1), displayName: z.string().min(1) }).strict(),
  sessionId: z.string().min(1).describe('The chat whose turn asked.'),
  roomId: z
    .string()
    .min(1)
    .optional()
    .describe('The room whose turn asked, when a room’s agent asked.'),
  approvedBy: ConnectorAgentApprovalSchema.optional().describe(
    'Another agent that approved it for reading, when one did.'
  ),
};

const [first, ...rest] = ConnectorAgentRequestStatusSchema.options.map((variant) =>
  variant.extend(OWNER_FIELDS)
);

/** One agent's request, as its owner reads it: one shape per `status`. */
const AgentRequestOwnerItemSchema = z
  .discriminatedUnion('status', [first!, ...rest])
  .openapi('ConnectorAgentRequestOwnerItem');

/** Who may read agents' requests: the owner, in the app. */
const OWNER_ONLY =
  'Only the owner of this DorkOS, in the app. An agent, an approval token or a program is ' +
  'refused, and so, with login on, is anyone signed in who is not the owner. ';

/** The refusals both reads answer before they read anything. */
const ownerRefusals = {
  401: problemResponse('`unauthenticated`: DorkOS couldn’t confirm who owns this account'),
  403: problemResponse(
    '`origin_not_allowed`: a page DorkOS does not serve; `person_only`: an agent, an approval ' +
      'token or a program, or with login on no one signed in; `owner_only`: signed in, but not ' +
      'the owner'
  ),
  503: problemResponse(
    '`temporarily_unavailable`: agent identity is off, or connected apps didn’t start'
  ),
};

/**
 * Register the owner's agent-request reads.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerConnectorAgentRequestsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/connectors/agent-requests',
    tags: TAGS,
    summary: 'List agents’ requests for an app',
    description:
      OWNER_ONLY +
      'Newest first, a page at a time: pass `nextCursor` back as `cursor` until it is null. ' +
      '`state` keeps the requests still waiting on someone (`pending`) or the ones settled ' +
      '(`resolved`); `sessionId` keeps one chat’s. A request answered while paging with ' +
      '`state` can repeat or be missed.',
    request: {
      query: PageQuerySchema.extend({
        state: z.enum(['pending', 'resolved']).optional(),
        sessionId: z.string().min(1).optional(),
      }).strict(),
    },
    responses: {
      200: {
        description: 'One page of requests',
        content: {
          'application/json': {
            schema: z.object({
              requests: z.array(AgentRequestOwnerItemSchema),
              nextCursor: nextCursorOutput,
            }),
          },
        },
      },
      400: problemResponse(
        '`invalid_request`: a query field not listed or out of range, or a cursor this list did ' +
          'not give'
      ),
      ...ownerRefusals,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/connectors/agent-requests/{requestId}',
    tags: TAGS,
    summary: 'Read one agent’s request for an app',
    description:
      OWNER_ONLY +
      'One request and where it stands. Its shape depends on `status`: a `granted` request ' +
      'also names the account and what access it got. A request that has run out is ' +
      'marked `expired` as it is read.',
    request: { params: z.object({ requestId: z.string().min(1) }) },
    responses: {
      200: {
        description: 'The request',
        content: { 'application/json': { schema: AgentRequestOwnerItemSchema } },
      },
      ...ownerRefusals,
      404: problemResponse('`not_found`: no such request, or it is not yours'),
    },
  });
}
