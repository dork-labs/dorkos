/**
 * The person's doors over which agents may change things in a connected app without asking
 * (DOR-5645), served by the capability mount on `/api/connectors`:
 *
 * - `connectors.list_agent_allowances`: `GET /api/connectors/connections/{connectionId}/agent-allowances`
 * - `connectors.allow_agent_writes`: `PUT …/agent-allowances/{agentId}`, held until the owner
 *   confirms it's them (it lets an agent skip cards, so it is a raise)
 * - `connectors.stop_agent_allowance`: `DELETE …/agent-allowances/{agentId}`, at once (it only
 *   takes the yes back; this is the one-click undo)
 *
 * Behind the account-decision bar like every owner door (`resources/owner-capabilities.ts`):
 * person-only, with no MCP surface, so no agent tool, capability call or program can set, widen
 * or move an allowance (Security's condition 1). `agent-allowance-census.test.ts` holds that line.
 *
 * Why the core: only the core decides whether a connected-app call asks a person, so only the
 * core can keep a person's standing yes for it (AGENTS.md, "Where the system is going", rule 1).
 *
 * @module services/connectors/owner-access/agent-allowance-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  ConnectorAgentAllowanceChangeSchema,
  ConnectorAgentAllowancePageSchema,
  ConnectorAgentAllowanceRequestSchema,
  ConnectorAgentAllowanceScopeSchema,
  type ConnectorAgentAllowance,
} from '@dorkos/shared/connector-agent-allowance-schemas';

import {
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { keysetPage } from '../../../lib/paging/keyset-page.js';
import { ConnectorAgentAllowanceError } from '../access/agent-allowances.js';
import {
  ConnectionId,
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  knownConnectionRefusal,
  ownerOf,
} from '../resources/owner-capabilities.js';
import { heldTo } from '../resources/owner-management-capabilities.js';

/** The agent a path names. */
const AgentId = z.string().min(1).describe('The agent.');

/** An allowance refusal with its hand-written code and sentence; anything else is thrown on. */
function allowanceRefusal(deps: CapabilityDeps, error: unknown): never {
  if (error instanceof z.ZodError) throw new Error('A connection service failed a schema check.');
  throw knownConnectionRefusal(deps, error, [[ConnectorAgentAllowanceError, 'ALLOWANCE']]) ?? error;
}

/** `connectors.list_agent_allowances`: the agents that change things in one app unasked. */
export const listAgentAllowancesCapability = defineCapability({
  id: 'connectors.list_agent_allowances',
  title: 'See which agents change an app without asking',
  description:
    'The agents you let change issues in one connected app without asking, and in which ' +
    'teams, newest first, a page at a time: pass `nextCursor` back as `cursor` for the next. ' +
    'Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: PageQuerySchema.extend({ connectionId: ConnectionId }),
  output: ConnectorAgentAllowancePageSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/connections/{connectionId}/agent-allowances',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId, ...query }, context) => {
    let all: ConnectorAgentAllowance[] = [];
    try {
      all = connectionOwnerDepsOf(deps).allowances.list(ownerOf(context), connectionId);
    } catch (error) {
      allowanceRefusal(deps, error);
    }
    const page = keysetPage(
      `agent-allowances:${connectionId}`,
      all,
      (row) => [row.createdAt, row.agentId],
      query,
      invalidCursor
    );
    return heldTo(ConnectorAgentAllowancePageSchema, {
      connectionId,
      allowances: page.items,
      nextCursor: page.nextCursor,
    });
  },
});

/** `connectors.allow_agent_writes`: let one agent change issues in one app without asking. */
export const allowAgentWritesCapability = defineCapability({
  id: 'connectors.allow_agent_writes',
  title: 'Let an agent change an app without asking',
  description:
    'Let one agent create, edit and archive issues and comments in one connected app, in the ' +
    'teams you pick, without asking each time. It gives no new access. Waits for the owner to ' +
    'confirm it’s them. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorAgentAllowanceRequestSchema.extend({
    connectionId: ConnectionId,
    agentId: AgentId,
  }),
  output: ConnectorAgentAllowanceChangeSchema,
  confirmFirst: {
    bar: 'front-door',
    kind: 'connection.grant',
    subject: 'connected apps',
    // The sheet names the agent and the teams, so the person confirms exactly what is bound.
    sheet: (_deps, { connectionId, agentId, scope, teams }) => ({
      target: connectionId,
      reason: 'Let this agent change issues in this app without asking.',
      notes: [`Agent: ${agentId}`, `Teams: ${teams.join(', ')}`],
      bound: { op: 'allow-agent-writes', connectionId, agentId, scope, teams },
    }),
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/connectors/connections/{connectionId}/agent-allowances/{agentId}',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId, agentId, scope, teams }, context) => {
    let answer: unknown;
    try {
      answer = await connectionOwnerDepsOf(deps).allowances.allow(
        ownerOf(context),
        connectionId,
        agentId,
        { scope, teams }
      );
    } catch (error) {
      allowanceRefusal(deps, error);
    }
    return heldTo(ConnectorAgentAllowanceChangeSchema, answer);
  },
});

/** `connectors.stop_agent_allowance`: one agent asks again before changing one app. */
export const stopAgentAllowanceCapability = defineCapability({
  id: 'connectors.stop_agent_allowance',
  title: 'Make an agent ask again before changing an app',
  description:
    'Take back the yes that let one agent change issues in one connected app without asking. ' +
    'Its changes there ask again from its next one. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  // Only takes power away; from the network, only the owner's own sign-in (DOR-4977).
  network: 'lowers-power',
  input: z.object({
    connectionId: ConnectionId,
    agentId: AgentId,
    scope: ConnectorAgentAllowanceScopeSchema.optional().describe(
      'Which yes to take back; the one there is today when left out.'
    ),
  }),
  output: ConnectorAgentAllowanceChangeSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/connections/{connectionId}/agent-allowances/{agentId}',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId, agentId, scope }, context) => {
    let answer: unknown;
    try {
      answer = await connectionOwnerDepsOf(deps).allowances.stop(
        ownerOf(context),
        connectionId,
        agentId,
        scope
      );
    } catch (error) {
      allowanceRefusal(deps, error);
    }
    return heldTo(ConnectorAgentAllowanceChangeSchema, answer);
  },
});

/** The person's allowance doors, served on `/api/connectors` by the mount. */
export const connectionAllowanceDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    listAgentAllowancesCapability,
    allowAgentWritesCapability,
    stopAgentAllowanceCapability,
  ],
};
