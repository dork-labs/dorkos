/**
 * The "agents you made" writes (spec `fewer-asks` §7.3, `routes/permissions.ts`): a person's mark
 * on one agent, the one-time question after the update, and the Inbox notice for marked agents
 * that moved. The list is `permissions.list_owner_made` on the capability mount; an Undo of a mark
 * goes through `POST /api/permissions/history/{eventId}/reversal`.
 *
 * @module services/core/openapi/owner-made-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  AnswerOwnerMadeMovedBodySchema,
  AnswerOwnerMadePromptBodySchema,
  OwnerMadeMovedResponseSchema,
  OwnerMadeWriteResponseSchema,
  SetOwnerMadeBodySchema,
} from '@dorkos/shared/permissions';
import { PERMISSION_WRITE_REFUSALS as refusals, problemResponse } from './problem-openapi.js';

/**
 * Register the owner-made writes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerOwnerMadeOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'put',
    path: '/api/agents/{agentId}/owner-made',
    operationId: 'agents.set_owner_made',
    tags: ['Permissions'],
    summary: 'Mark an agent as one you made, or not',
    description:
      '`made: true` marks the agent as one the owner made, tied to the folder it is in now: it ' +
      'takes the owner’s global Outside text choice and trusted sources until it moves. ' +
      '`made: false` stops it counting, and the agents it made with it. DorkBot can’t be ' +
      'unmarked. Records one `permission.changed` event with an Undo, and one audit row. Marking is ' +
      "refused from your network; elsewhere the owner confirms it's them first. Unmarking answers at " +
      'once. Person-only; there is no MCP tool for it.',
    request: {
      params: z.object({ agentId: z.string() }),
      body: { content: { 'application/json': { schema: SetOwnerMadeBodySchema } } },
    },
    responses: {
      200: {
        description: 'The change, and the agent after it',
        content: { 'application/json': { schema: OwnerMadeWriteResponseSchema } },
      },
      404: problemResponse('`agent_not_found`: no such agent'),
      409: problemResponse('`conflict`: DorkBot can’t be unmarked'),
      503: problemResponse('`temporarily_unavailable`: the record can’t be written now'),
      ...refusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/permissions/owner-made/answer',
    operationId: 'permissions.answer_owner_made',
    tags: ['Permissions'],
    summary: 'Answer which agents you made',
    description:
      'Answers the one-time question after the update. `confirmed` marks each agent in `agentIds` ' +
      'as one history line with one Undo, one audit row per agent, and one ' +
      '`agent.owner_made_confirmed` audit row. `dismissed` marks nothing. Either stops the question. ' +
      'A confirm that marks agents is refused from your network and confirmed first elsewhere. ' +
      'Person-only.',
    request: {
      body: { content: { 'application/json': { schema: AnswerOwnerMadePromptBodySchema } } },
    },
    responses: {
      200: {
        description: 'The changes, and the ticked agents after them',
        content: { 'application/json': { schema: OwnerMadeWriteResponseSchema } },
      },
      404: problemResponse('`agent_not_found`: a ticked agent isn’t registered'),
      503: problemResponse('`temporarily_unavailable`: the record can’t be written now'),
      ...refusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/permissions/owner-made/moved',
    operationId: 'permissions.answer_owner_made_moved',
    tags: ['Permissions'],
    summary: 'Mark moved agents again, or leave them',
    description:
      'Answers the Inbox notice for agents a person marked that have since moved, so their mark ' +
      'no longer counts. `marked` marks each again in the folder it is in now, as one history ' +
      'line with one Undo (`eventId`) and one audit row per agent. `left` changes no mark: its ' +
      'notice stays away until the agent moves again. Only an agent that is moved now is acted ' +
      'on. A write that marks is refused from your network and confirmed first elsewhere. ' +
      'Person-only.',
    request: {
      body: { content: { 'application/json': { schema: AnswerOwnerMadeMovedBodySchema } } },
    },
    responses: {
      200: {
        description: 'The changes, the agents after them, and the history line to Undo by',
        content: { 'application/json': { schema: OwnerMadeMovedResponseSchema } },
      },
      404: problemResponse('`agent_not_found`: an agent isn’t registered'),
      503: problemResponse('`temporarily_unavailable`: the record can’t be written now'),
      ...refusals,
    },
  });
}
