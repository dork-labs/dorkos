/** One agent a person lets change chosen things in one connected app without asking (DOR-5645). */
import { sql } from 'drizzle-orm';
import { check, index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { connections } from './connections.js';

/**
 * A person's yes, set once, for one agent on one connection: within `scope` (today only
 * `linear-issues`, issues and comments in the teams listed), the agent's writes skip the card a
 * person would otherwise answer. It is about asking only; it gives no access. The agent still
 * needs its own grant for each action.
 *
 * Only a person sets one, through the person-only doors
 * (`connectors/owner-access/agent-allowance-capabilities.ts`); a person lifts one there, and
 * DorkOS lifts the yes of an agent that is unregistered (`revoked_by` `dorkos:agent-removed`),
 * which only takes power away. Changing the teams lifts the live
 * row and adds a new one, so every version stays on record. Lifting one sets `revoked_at`; a live
 * row has none, and at most one live row exists per agent, connection and scope.
 */
export const connectionAgentAllowances = sqliteTable(
  'connection_agent_allowances',
  {
    /** ULID. */
    id: text('id').primaryKey(),
    /** The agent allowed. */
    agentId: text('agent_id').notNull(),
    /** The connection it is allowed on. */
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    /** What it may change unasked; one value today. */
    scope: text('scope', { enum: ['linear-issues'] }).notNull(),
    /** The app's team ids it may change things in, as a JSON array of at least one. */
    teamsJson: text('teams_json').notNull(),
    /** Who allowed it. */
    createdBy: text('created_by').notNull(),
    /** ISO time it was allowed. */
    createdAt: text('created_at').notNull(),
    /** Who lifted it, or null while live. */
    revokedBy: text('revoked_by'),
    /** ISO time it was lifted, or null while live. */
    revokedAt: text('revoked_at'),
  },
  (table) => [
    uniqueIndex('connection_agent_allowances_live_unique')
      .on(table.agentId, table.connectionId, table.scope)
      .where(sql`"revoked_at" is null`),
    index('connection_agent_allowances_connection_idx').on(table.connectionId),
    check(
      'connection_agent_allowances_revoked_pair',
      sql`(${table.revokedAt} IS NULL) = (${table.revokedBy} IS NULL)`
    ),
    check('connection_agent_allowances_agent_id', sql`${table.agentId} <> ''`),
  ]
);

/** A stored `connection_agent_allowances` row. */
export type ConnectionAgentAllowanceRow = typeof connectionAgentAllowances.$inferSelect;
