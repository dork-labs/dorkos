/**
 * Each agent's send policy, stored (`agent_send_policies`, spec
 * `send-to-an-agent` §10.1, DOR-5314), and the one rule that reads it: whether
 * a caller may send to the agent directly.
 *
 * One writer, `agent.set_send_policy`, which replaces the policy whole. An
 * agent with no row has {@link DEFAULT_AGENT_SEND_POLICY}. `chat.send`
 * between agents in their chats is not a direct send and never reads this.
 *
 * @module services/mesh/send-policy/send-policy-store
 */
import { agentSendPolicies, eq, type Db } from '@dorkos/db';
import {
  AgentSendPolicySchema,
  DEFAULT_AGENT_SEND_POLICY,
  type AgentSendPolicy,
  type AgentSendPolicyView,
} from '@dorkos/shared/send-policy-schemas';

/**
 * What a stored policy that does not parse reads as: closed to everyone but the
 * owner. Only the capability writes a row, so this is a damaged row, and a
 * damaged row must never widen who reaches the agent.
 */
const CLOSED_POLICY: AgentSendPolicy = {
  programs: { mode: 'listed', ids: [] },
  agents: { mode: 'none' },
  outsidePeers: false,
};

/**
 * Who is sending directly, as far as a send policy tells them apart (§10.1).
 *
 * @internal Exported for testing; `agent.send` (D7) is its caller.
 */
export type DirectSender =
  | { readonly kind: 'owner' }
  | { readonly kind: 'program'; readonly keyId: string }
  | { readonly kind: 'agent'; readonly agentId: string }
  | { readonly kind: 'peer' };

/** A stored policy, or the closed one when it does not parse. */
function policyOf(json: string): AgentSendPolicy {
  try {
    const parsed = AgentSendPolicySchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : CLOSED_POLICY;
  } catch {
    return CLOSED_POLICY;
  }
}

/**
 * An agent's send policy, the default when nobody has set one.
 *
 * @param db - The machine store.
 * @param agentId - The agent's mesh id.
 */
export function readSendPolicy(db: Db, agentId: string): AgentSendPolicyView {
  const row = db
    .select()
    .from(agentSendPolicies)
    .where(eq(agentSendPolicies.agentId, agentId))
    .get();
  if (!row) {
    return { agentId, policy: DEFAULT_AGENT_SEND_POLICY, isDefault: true, updatedAt: null };
  }
  return { agentId, policy: policyOf(row.policyJson), isDefault: false, updatedAt: row.updatedAt };
}

/**
 * Replace an agent's send policy whole.
 *
 * @param db - The machine store.
 * @param agentId - The agent's mesh id.
 * @param policy - The whole new policy, already validated.
 * @param setBy - The owner account that set it.
 * @param now - When, for tests; the current time otherwise.
 */
export function writeSendPolicy(
  db: Db,
  agentId: string,
  policy: AgentSendPolicy,
  setBy: string,
  now: Date = new Date()
): AgentSendPolicyView {
  const row = {
    agentId,
    policyJson: JSON.stringify(policy),
    setBy,
    updatedAt: now.toISOString(),
  };
  db.insert(agentSendPolicies)
    .values(row)
    .onConflictDoUpdate({
      target: agentSendPolicies.agentId,
      set: { policyJson: row.policyJson, setBy, updatedAt: row.updatedAt },
    })
    .run();
  return { agentId, policy, isDefault: false, updatedAt: row.updatedAt };
}

/**
 * Whether a policy admits a direct sender (§10.1). The owner, as the person, is
 * always admitted. An agent never reaches itself through this: the caller of
 * `agent.send` checks that before asking.
 *
 * @param policy - The agent's policy.
 * @param sender - Who is sending.
 * @internal Exported for testing; `agent.send` (D7) is its caller.
 */
export function sendPolicyAdmits(policy: AgentSendPolicy, sender: DirectSender): boolean {
  switch (sender.kind) {
    case 'owner':
      return true;
    case 'program':
      return policy.programs.mode === 'all' || policy.programs.ids.includes(sender.keyId);
    case 'agent':
      if (policy.agents.mode === 'none') return false;
      return policy.agents.mode === 'all' || policy.agents.ids.includes(sender.agentId);
    case 'peer':
      return policy.outsidePeers;
  }
}
