/**
 * The agent instructions views, for a person, as the capabilities the mount serves (spec
 * `context-viewer` phase 3, DOR-4978):
 *
 * | Capability                   | Path                                      |
 * | ---------------------------- | ----------------------------------------- |
 * | `instructions.view_template` | `GET /api/agent-instructions`             |
 * | `instructions.view_agent`    | `GET /api/agents/{agentId}/instructions`  |
 *
 * **Both are the person's** (`http.callerBar: 'decision-authority'`, subject `agent instructions`,
 * `lib/http/decision-subject-bar.ts`): an agent caller and an approval token are refused, and with
 * login on only a browser session counts, never an API key. The person's template carries
 * per-block override counts, which no agent reads, nor any other agent's preview (Security ruling
 * 8). An agent reads the template, without values, through its own observe tool
 * (`instructions.read`).
 *
 * Read only. An error's own words can hold the instructions it was reading, so they never reach
 * the log (`lib/http/quiet-failure.ts`). The views are built on the computer side
 * (`services/runtimes/context-preview/person-views.ts`) and wired in by the composition layer.
 *
 * @module services/core/runtime-doors/settings/instructions-view-capabilities
 */
import { z } from 'zod';
import {
  InstructionsQuerySchema,
  InstructionsViewSchema,
  type InstructionsQuery,
  type InstructionsView,
} from '@dorkos/shared/agent-instructions-schemas';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { QUIET_FAILURE_ERRORS, quietly } from '../../../../lib/http/quiet-failure.js';

/** What the two views read. */
interface InstructionsViewDeps {
  /** What every agent is told, as a template. */
  readonly template: (query: InstructionsQuery) => Promise<InstructionsView>;
  /** What one agent will be told, or `undefined` when there is no such agent. */
  readonly agent: (
    agentId: string,
    query: InstructionsQuery
  ) => Promise<InstructionsView | undefined>;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The person's instructions views, on `/api/agent-instructions` (DOR-4978). */
    instructionsViewDeps?: InstructionsViewDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
function instructionsViewDepsOf(deps: CapabilityDeps): InstructionsViewDeps {
  if (!deps.instructionsViewDeps) throw new Error('The instructions views are unavailable.');
  return deps.instructionsViewDeps;
}

/** The person bar both views stand behind. */
const PERSON_ONLY = {
  audience: 'person',
  callerBar: 'decision-authority',
  decisionSubject: 'agent instructions',
} as const satisfies Partial<HttpSurface>;

const ONLY_A_PERSON =
  'Only a person can read this view. An agent, an approval token, or with login on anything ' +
  'but a signed-in browser, is refused. ';
const AREA_NOTE = 'the person’s own view; no agent can call it';

/** The refusals both views document. */
const REFUSALS = {
  ...QUIET_FAILURE_ERRORS,
  400: { description: '`invalid_request`: `runtime`, `place` or `level` is not one listed.' },
  401: { description: '`unauthenticated`: login is on and no one is signed in.' },
  403: { description: '`person_only`: the caller is not a person in a browser.' },
} as const;

/** `instructions.view_template`: what every agent is told. */
const viewTemplateCapability = defineCapability({
  id: 'instructions.view_template',
  title: 'Read what every agent is told',
  description:
    ONLY_A_PERSON +
    'The blocks the prompt builders write, in model order, as a template with `{{variable}}` ' +
    'tokens, for one runtime, place and level. `runtime` defaults to Claude Code. Each block ' +
    'says how many agents override it. Agents read the template through their own tool, ' +
    'without those counts.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: InstructionsQuerySchema,
  output: InstructionsViewSchema,
  surfaces: { http: { method: 'get', path: '/api/agent-instructions', ...PERSON_ONLY } },
  httpErrors: REFUSALS,
  invoke: async (deps, query) =>
    quietly('instructions.view_template', () => instructionsViewDepsOf(deps).template(query)),
});

/** `instructions.view_agent`: what one agent will be told. */
const viewAgentCapability = defineCapability({
  id: 'instructions.view_agent',
  title: 'Read what one agent will be told',
  description:
    ONLY_A_PERSON +
    'The same blocks as the template, filled in for this agent where they can be. ' +
    '`runtime` defaults to the agent’s own, or Claude Code when the view cannot show it.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: InstructionsQuerySchema.extend({ agentId: z.string().describe('The agent’s id.') }),
  output: InstructionsViewSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/agents/{agentId}/instructions',
      stability: 'stable',
      ...PERSON_ONLY,
    },
  },
  httpErrors: { ...REFUSALS, 404: { description: '`not_found`: no agent with that id.' } },
  invoke: async (deps, { agentId, ...query }) =>
    quietly('instructions.view_agent', async () => {
      const view = await instructionsViewDepsOf(deps).agent(agentId, query);
      if (view) return view;
      throw new CapabilityToolError({
        code: 'INSTRUCTIONS_AGENT_NOT_FOUND',
        error: 'No agent with that id.',
      });
    }),
});

/** The person's instructions views, served by the mount. */
export const instructionsViewDomain: CapabilityDomain = {
  name: 'instructions',
  assertDeps: instructionsViewDepsOf,
  capabilities: [viewTemplateCapability, viewAgentCapability],
};
