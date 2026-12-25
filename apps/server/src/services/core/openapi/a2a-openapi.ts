/**
 * The A2A routes (`routes/a2a.ts`, spec `send-to-an-agent` §11.1) in the API
 * document: the fleet card, one agent's card, and the two JSON-RPC endpoints.
 *
 * Bodies are typed loosely on purpose: the A2A protocol owns them, and a peer's
 * A2A SDK builds and reads them. Errors are A2A's own shapes, never a problem
 * document, because a standard A2A client parses them: a JSON-RPC 2.0 error
 * object, or `{ error }` for a card. They share one component, `A2aError`.
 *
 * @module services/core/openapi/a2a-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

/** An A2A Agent Card: who an agent is, what it does, and where to call it. */
const A2aAgentCardSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    version: z.string().optional(),
  })
  .passthrough()
  .openapi('A2aAgentCard', {
    description:
      'An A2A Agent Card, as the A2A protocol defines it. Its `supportedInterfaces` name the ' +
      'JSON-RPC endpoint to send to.',
  });

/** A JSON-RPC 2.0 request id. */
const JsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]);

/** A JSON-RPC 2.0 request carrying one A2A method. */
const A2aJsonRpcRequestSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: JsonRpcIdSchema,
    method: z.string().openapi({
      description:
        '`message/send`, `message/stream`, `tasks/get`, `tasks/cancel` or `tasks/resubscribe`.',
    }),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('A2aJsonRpcRequest');

/** A JSON-RPC 2.0 error object. */
const JsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});

/** A JSON-RPC 2.0 answer: a result, or an error. */
const A2aJsonRpcResponseSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: JsonRpcIdSchema,
    result: z.unknown().optional(),
    error: JsonRpcErrorSchema.optional(),
  })
  .openapi('A2aJsonRpcResponse');

/** A2A's own error answers, shared by every A2A route. */
const A2aErrorSchema = z
  .union([
    z.object({ jsonrpc: z.literal('2.0'), id: JsonRpcIdSchema, error: JsonRpcErrorSchema }),
    z.object({ error: z.string() }),
  ])
  .openapi('A2aError', {
    description: 'A JSON-RPC 2.0 error object, or `{ error }` for a card.',
  });

/** An A2A error answer with its description. */
function a2aError(description: string) {
  return { description, content: { 'application/json': { schema: A2aErrorSchema } } };
}

/** The agent id path parameter both per-agent routes take. */
const AgentIdParams = z.object({
  id: z.string().openapi({ description: 'The agent id.' }),
});

/**
 * A bearer key: the session gate lets these paths through to their own
 * credential check (`honoMcpAuth('a2a')`), which takes no sign-in cookie from
 * another device.
 */
const OWN_CHECK = [{ apiKey: [] }];

/** What every A2A route shares about who may call it. */
const WHO =
  'A2A is off until its owner turns it on. Give each peer its own program key, made in ' +
  'Settings: by default a program key may send to every agent, and each agent’s owner can ' +
  'limit that. A caller with the shared override key or the local token is answered as if the ' +
  'agent did not exist, until the owner turns on Who can message this agent directly → ' +
  'Outside peers for it. With login off, a card read at this computer needs no credential; a ' +
  'JSON-RPC call always needs one.';

/** The JSON-RPC body and answers both JSON-RPC routes share. */
const RPC = {
  request: {
    body: { content: { 'application/json': { schema: A2aJsonRpcRequestSchema } } },
  },
  answers: {
    200: {
      description:
        'The JSON-RPC answer; for `message/stream` and `tasks/resubscribe`, an SSE stream ' +
        'of JSON-RPC answers.',
      content: {
        'application/json': { schema: A2aJsonRpcResponseSchema },
        'text/event-stream': { schema: A2aJsonRpcResponseSchema },
      },
    },
    400: a2aError('The body is not a JSON-RPC request this endpoint can route.'),
    401: a2aError('No credential, or one that is not valid.'),
    429: a2aError('Too many requests from this caller; wait and try again.'),
  },
} as const;

/**
 * Register the four A2A routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerA2aOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/.well-known/agent-card.json',
    operationId: 'a2a.getFleetCard',
    tags: ['A2A'],
    'x-stability': 'preview',
    security: OWN_CHECK,
    summary: 'The fleet’s A2A Agent Card',
    description: `The card for the agents this caller may send to. ${WHO}`,
    responses: {
      200: {
        description: 'The fleet card.',
        content: { 'application/json': { schema: A2aAgentCardSchema } },
      },
      401: a2aError('No credential, with login on or from another device.'),
      429: a2aError('Too many card requests from this caller.'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/a2a/agents/{id}/card',
    operationId: 'a2a.getAgentCard',
    tags: ['A2A'],
    'x-stability': 'preview',
    security: OWN_CHECK,
    summary: 'One agent’s A2A Agent Card',
    description: `One agent's card. ${WHO}`,
    request: { params: AgentIdParams },
    responses: {
      200: {
        description: 'The agent’s card.',
        content: { 'application/json': { schema: A2aAgentCardSchema } },
      },
      401: a2aError('No credential, with login on or from another device.'),
      404: a2aError('No agent this caller may send to has that id.'),
      429: a2aError('Too many card requests from this caller.'),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/a2a/agents/{id}',
    operationId: 'a2a.rpc',
    tags: ['A2A'],
    'x-stability': 'preview',
    security: OWN_CHECK,
    summary: 'Send an A2A JSON-RPC request to one agent',
    description:
      'One agent’s A2A endpoint, the address on its card. A message runs as a direct send: ' +
      '`messageId` is its idempotency key, `contextId` names its chat, and the task id is ' +
      `the run id. There is no time limit on the work. ${WHO}`,
    request: { params: AgentIdParams, ...RPC.request },
    responses: {
      ...RPC.answers,
      404: a2aError('No agent this caller may send to has that id.'),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/a2a',
    operationId: 'a2a.rpcFleet',
    tags: ['A2A'],
    'x-stability': 'preview',
    security: OWN_CHECK,
    summary: 'Send an A2A JSON-RPC request through the fleet endpoint',
    description:
      'The fleet’s A2A endpoint. A message names its agent in `metadata.agentId`; otherwise ' +
      `it works as the one-agent endpoint does. ${WHO}`,
    request: RPC.request,
    responses: RPC.answers,
  });
}
