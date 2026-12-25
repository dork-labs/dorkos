/**
 * `agent.get_send_policy` and `agent.set_send_policy` (spec `send-to-an-agent`
 * §10.1, DOR-5314): the owner reads and sets who may send to one of their
 * agents directly, on `/api/agents/{agentId}/send-policy`.
 *
 * **A person's** (`audience: 'person'`, the person bar), with no MCP surface:
 * a program or a peer cannot read an agent's policy, and an agent cannot
 * widen who reaches it or another agent. They ride in the `agent` domain
 * (`services/mesh/pause/pause-capabilities.ts`), as the persona move does.
 *
 * @module services/mesh/send-policy/send-policy-capabilities
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import {
  AgentSendPolicyTargetSchema,
  AgentSendPolicyViewSchema,
  SetAgentSendPolicyInputSchema,
} from '@dorkos/shared/send-policy-schemas';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { recordAudit } from '../../record/audit/audit-trail.js';
import { readSendPolicy, writeSendPolicy } from './send-policy-store.js';

/** What the send-policy doors read. */
export interface AgentSendPolicyDeps {
  /** The machine store that holds `agent_send_policies`. */
  readonly db: Db;
  /** Whether the space's record of agents has this id. */
  readonly agentExists: (agentId: string) => boolean;
  /**
   * Write one audit row. Handed in by the boot (`recordAudit`), so this domain
   * needs no new import of the record domain (the services import boundary).
   */
  readonly recordAudit: typeof recordAudit;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Who may send to an agent directly (DOR-5314). */
    agentSendPolicyDeps?: AgentSendPolicyDeps;
  }
}

/**
 * The send-policy deps over the boot's database and the agent registry.
 *
 * @param db - The machine store.
 * @param mesh - The agent registry, once it has started.
 * @param audit - The audit trail's writer, `recordAudit`.
 */
export function agentSendPolicyDepsFor(
  db: Db,
  mesh: () => Pick<MeshCore, 'get'> | undefined,
  audit: typeof recordAudit
): AgentSendPolicyDeps {
  return { db, agentExists: (agentId) => mesh()?.get(agentId) !== undefined, recordAudit: audit };
}

/** The tool code an unknown agent answers with: `404 not_found`. */
const NO_SUCH_AGENT = 'SEND_POLICY_AGENT_NOT_FOUND';

/** The person-only door both take. */
function door(method: HttpSurface['method']): HttpSurface {
  return {
    method,
    path: '/api/agents/{agentId}/send-policy',
    stability: 'preview',
    audience: 'person',
    callerBar: 'person',
    personCopy: {
      code: 'person_only',
      subject: 'send policies',
      agent: 'Agents can’t change who may message an agent. Its owner sets that in the app.',
    },
  };
}

/**
 * The deps for an agent that exists, or the refusal. The person bar admits a
 * program's key too, so the person is checked here: a program never reads or
 * widens who reaches an agent.
 */
function forAgent(
  deps: CapabilityDeps,
  agentId: string,
  context: CapabilityHandlerContext
): AgentSendPolicyDeps {
  if (context.personBar?.caller !== 'person') {
    throw new CapabilityToolError({
      code: 'SEND_POLICY_PERSON_ONLY',
      error: 'Only the owner sets who may message an agent, in the app.',
    });
  }
  const policyDeps = deps.agentSendPolicyDeps;
  if (!policyDeps) throw new Error('The send policy is not wired on this server.');
  if (!policyDeps.agentExists(agentId)) {
    throw new CapabilityToolError({ code: NO_SUCH_AGENT, error: 'No agent has that id.' });
  }
  return policyDeps;
}

/** `agent.get_send_policy`: who may send to an agent directly. */
export const getSendPolicyCapability = defineCapability({
  id: 'agent.get_send_policy',
  title: 'Read who may message an agent directly',
  description:
    'Read an agent’s send policy: which of the owner’s programs, which other agents, and ' +
    'whether outside peers may send to it directly. The owner always may.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s door; an agent’s policy is its owner’s to read',
  input: AgentSendPolicyTargetSchema,
  output: AgentSendPolicyViewSchema,
  surfaces: { http: door('get') },
  invoke: async (deps, { agentId }, context) =>
    readSendPolicy(forAgent(deps, agentId, context).db, agentId),
});

/** `agent.set_send_policy`: replace who may send to an agent directly. */
export const setSendPolicyCapability = defineCapability({
  id: 'agent.set_send_policy',
  title: 'Set who may message an agent directly',
  description:
    'Replace an agent’s send policy whole: which of the owner’s programs, which other ' +
    'agents, and whether outside peers may send to it directly.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s door; only the owner widens who reaches an agent',
  input: SetAgentSendPolicyInputSchema,
  output: AgentSendPolicyViewSchema,
  surfaces: { http: door('put') },
  invoke: async (deps, { agentId, policy }, context) => {
    const { db, recordAudit } = forAgent(deps, agentId, context);
    const before = readSendPolicy(db, agentId).policy;
    const view = writeSendPolicy(db, agentId, policy, context.userId ?? 'owner');
    // Security's condition: who may reach an agent is a trust decision, so its
    // row carries the whole policy before and after. The actor is the request's.
    recordAudit({
      action: 'agent.send_policy_changed',
      operation: 'modify',
      target: { type: 'agent', id: agentId },
      outcome: 'ok',
      change: [{ field: 'sendPolicy', before, after: policy }],
      summary: 'Changed who may message an agent directly',
    });
    return view;
  },
});
