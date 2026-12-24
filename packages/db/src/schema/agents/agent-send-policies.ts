/**
 * Each agent's send policy: who may send to it directly (spec
 * `send-to-an-agent` §10.1, DOR-5314).
 *
 * Space data, kept in the machine store until the space store holds it (item
 * 16, ADR `261122-173853`). Not in `.dork/agent.json`, because an agent can
 * write its own folder and must not widen who reaches it. One writer, the
 * owner's `agent.set_send_policy`. An agent with no row has the default
 * policy: only its owner and the owner's programs.
 *
 * @module db/schema/agents/agent-send-policies
 */
import { sql } from 'drizzle-orm';
import { check, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** One agent's send policy, as the owner last set it. */
export const agentSendPolicies = sqliteTable(
  'agent_send_policies',
  {
    /** The agent's mesh id. */
    agentId: text('agent_id').primaryKey(),
    /** The policy as JSON, `AgentSendPolicy` in `@dorkos/shared/send-policy-schemas`. */
    policyJson: text('policy_json').notNull(),
    /** The owner account that last set it. */
    setBy: text('set_by').notNull(),
    /** When it was last set. ISO 8601 UTC. */
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [check('agent_send_policies_policy_json', sql`json_valid(${table.policyJson})`)]
);
