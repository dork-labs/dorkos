/**
 * What only the hub may do to an agent computer, in one table (DOR-2940,
 * `specs/archive/everything-is-a-space/design-agent-computers.md`).
 *
 * An agent computer runs a hub's agents. Who those agents are, what they may
 * do, what is installed and what is scheduled are the hub's to decide, so an
 * agent working there cannot change them for itself. Two lists say which:
 *
 * - {@link HUB_OWNED_ACTIONS} (with {@link HUB_ACCOUNT_READS}, in
 *   `@dorkos/shared/hub-owned-actions`, which the home's wire table reads
 *   too): capability ids and hand-registered MCP tool names. Every gate that runs an action asks
 *   {@link agentComputerActionRefusal} first: `registry.invoke` (every
 *   capability, every DorkOS tool among them since C9b, trusted callers included).
 *   Every `destructive` action is refused there too: it waits for a person's
 *   approval, and nobody on an agent computer can give one, so it answers at
 *   once instead of hanging.
 * - The writes an agent may make over HTTP are the other way round: every
 *   write is refused unless `./agent-writes.ts` lists it, so a route added
 *   later is the hub's until someone decides otherwise. That covers every
 *   route that writes settings, connections, schedules and sign-ins.
 *
 * The event streams are refused by a list of their paths in the agent gate
 * (`./agent-gate.ts`); they are reads, so a new stream is open to agents
 * until it is added there.
 *
 * Left alone on purpose: the terminal (its socket is authorized by an id a
 * gated route mints, and an agent already has a shell here) and A2A (its own
 * authorizer, `middleware/mcp-auth.ts`, decides it as it decides `/mcp`).
 *
 * @module services/core/agent-computer/hub-owned
 */
import {
  HUB_ACCOUNT_READS,
  HUB_OWNED_ACTIONS,
  type SealableAction,
} from '@dorkos/shared/hub-owned-actions';
import type { TierDeniedPayload } from '../capabilities/tier-enforcement.js';
import { isAgentComputer } from '../server-role/role-checks.js';

export { HUB_OWNED_ACTIONS, type SealableAction };

/** The refusal code of every write or action an agent computer refuses. */
export const HUB_OWNED_CODE = 'AGENT_COMPUTER_HUB_OWNED';

/** The sentence a refused account read carries. */
const HUB_ACCOUNT_READ_MESSAGE =
  'This is an agent computer. Its DorkOS account belongs to its hub.';

/** The sentence a refused hub-owned action carries. */
function hubOwnedMessage(what: string): string {
  return `This is an agent computer. Only its hub changes its ${what}.`;
}

/**
 * Whether the member gate runs on this server (spec `member-checks` §5.3): on
 * `computer` and `hub`, never on an agent computer, where the hub-owned refusal
 * above already answers for the space and no space data lives. Read per call,
 * beside {@link agentComputerActionRefusal}, by every caller of the gate.
 */
export function memberGateRuns(): boolean {
  return !isAgentComputer();
}

/**
 * The refusal for an action on an agent computer, or `null` when it may go
 * on. Refused: every hub-owned action, and every `destructive` one, since
 * nobody there can approve it. Never approvable, so an agent does not ask
 * again.
 *
 * Carried as a `permission_blocked` denial, the shape every surface already
 * renders (a `403` over HTTP, an error result over MCP).
 *
 * @param action - The action about to run.
 */
export function agentComputerActionRefusal(action: SealableAction): TierDeniedPayload | null {
  if (!isAgentComputer()) return null;
  const what = HUB_OWNED_ACTIONS.get(action.id);
  const accountRead = HUB_ACCOUNT_READS.has(action.id);
  if (what === undefined && !accountRead && action.tier !== 'destructive') return null;
  return {
    status: 'denied',
    capabilityId: action.id,
    capabilityTitle: action.title,
    tier: action.tier,
    reason: 'permission_blocked',
    approvable: false,
    message: accountRead
      ? HUB_ACCOUNT_READ_MESSAGE
      : what === undefined
        ? 'This is an agent computer. Nobody here can approve this, so it does not run.'
        : hubOwnedMessage(what),
  };
}
