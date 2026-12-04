/**
 * The agent routes still served by hand (`routes/agents.ts`,
 * `routes/agent-instructions.ts`), described in the API document as they
 * answer today. These entries describe; they validate nothing: each route
 * checks its own input.
 *
 * @module services/core/openapi/agents-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  InstructionsQuerySchema,
  InstructionsViewSchema,
} from '@dorkos/shared/agent-instructions-schemas';
import {
  AgentManifestSchema,
  ResolveAgentsRequestSchema,
  ResolveAgentsResponseSchema,
  UpdateAgentRequestSchema,
} from '@dorkos/shared/mesh-schemas';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from './problem-openapi.js';

const TAGS = ['Agents'];

/** One view of what agents are told, as both instructions routes answer it. */
const InstructionsViewComponent = InstructionsViewSchema.openapi('AgentInstructionsView');

/** Who may read what agents are told: a person, and with login on only a browser session. */
const PERSON_ONLY =
  'Only a person can read this view. An agent, an approval token, or with login on anything ' +
  'but a signed-in browser, is refused. ';

/** The refusals both instructions views answer before they read anything. */
const instructionsRefusals = {
  400: problemResponse('`invalid_request`: `runtime`, `place` or `level` is not one listed'),
  401: problemResponse('`unauthenticated`: login is on and no one is signed in'),
  403: problemResponse('`person_only`: the caller is not a person in a browser'),
};

/** `PATCH /api/agents/current` and `POST /api/agents/lookups`. */
function registerAgentByFolderOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'patch',
    path: '/api/agents/current',
    tags: TAGS,
    summary: 'Change the agent a folder belongs to',
    description:
      'Changes the agent whose folder `path` names, and answers the agent as written. A ' +
      'checkout of its repo changes the agent itself, never the branch’s copy. An agent may ' +
      'not change its runtime, model or effort here; it asks a person instead. From a network ' +
      'sign-in, the agent’s instructions, persona and conventions stay as they are.',
    request: {
      query: z.object({
        path: z
          .string()
          .min(1)
          .describe('A folder of the agent: its home, or a checkout of its repo.'),
      }),
      body: { content: { 'application/json': { schema: UpdateAgentRequestSchema } } },
    },
    responses: {
      200: {
        description: 'The agent as written',
        content: { 'application/json': { schema: AgentManifestSchema } },
      },
      400: problemResponse(
        '`invalid_request`: no `path`, a path with a character paths can’t hold, a body that ' +
          'fails its checks (`issues` lists each field), or a model the runtime does not offer; ' +
          '`reports_to_cycle`: someone would report to themselves'
      ),
      403: problemResponse(
        '`outside_boundary`: the folder is outside the ones DorkOS may use; `forbidden`: DorkOS ' +
          'may not read the folder, or the change names a system agent’s `displayName`, `description` or `isSystem`; ' +
          '`operator_only`: a field only a person may change; `needs_approval`: an agent named ' +
          '`runtime`, `model` or `effort`; `not_from_network`: a network sign-in changed what the ' +
          'agent is told'
      ),
      404: problemResponse('`not_found`: no agent is registered in that folder'),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/agents/lookups',
    tags: TAGS,
    summary: 'Look up the agents in several folders',
    description:
      'Answers, for each folder sent, the agent registered there, or `null` when there is ' +
      'none or DorkOS may not read it. One call for many folders, so a folder picker does not ' +
      'ask once per row. It reads only; it changes nothing.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: ResolveAgentsRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'Each folder sent, with its agent or `null`',
        content: { 'application/json': { schema: ResolveAgentsResponseSchema } },
      },
      400: problemResponse('`invalid_request`: no folders, more than 100, or an empty one'),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
}

/** `GET /api/agent-instructions` and `GET /api/agents/{agentId}/instructions`. */
function registerAgentInstructionsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/agent-instructions',
    tags: TAGS,
    summary: 'Read what every agent is told',
    description:
      PERSON_ONLY +
      'The blocks the prompt builders write, in model order, as a template with `{{variable}}` ' +
      'tokens, for one runtime, place and level. `runtime` defaults to Claude Code. Each block ' +
      'says how many agents override it. Agents read the template through their own tool, ' +
      'without those counts.',
    request: { query: InstructionsQuerySchema },
    responses: {
      200: {
        description: 'The template',
        content: { 'application/json': { schema: InstructionsViewComponent } },
      },
      ...instructionsRefusals,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/agents/{agentId}/instructions',
    tags: TAGS,
    summary: 'Read what one agent will be told',
    description:
      PERSON_ONLY +
      'The same blocks as the template, filled in for this agent where they can be. ' +
      '`runtime` defaults to the agent’s own, or Claude Code when the view cannot show it.',
    request: {
      params: z.object({ agentId: z.string().describe('The agent’s id.') }),
      query: InstructionsQuerySchema,
    },
    responses: {
      200: {
        description: 'What this agent will be told',
        content: { 'application/json': { schema: InstructionsViewComponent } },
      },
      ...instructionsRefusals,
      404: problemResponse('`not_found`: no agent with that id'),
    },
  });
}

/**
 * Register the agent routes served by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerAgentsOpenApi(registry: OpenAPIRegistry): void {
  registerAgentByFolderOpenApi(registry);
  registerAgentInstructionsOpenApi(registry);
}
