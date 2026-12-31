/** Issue and comment writes agents made in a team's own tracker with no approval card. */
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * One row per write the owner's team-writes switch let through with no card, saved before the write
 * is sent. It holds names only: never an argument's value, and nothing the agent wrote or read.
 *
 * `outcome` and `completed_at` are filled in once the app answered, or the call ended without an
 * answer. A row with neither means the outcome is unknown, never that the write didn't happen.
 *
 * Rows have no reference to their connection, so they outlive it: what was written stays in the app.
 */
export const connectorUnaskedWrites = sqliteTable(
  'connector_unasked_writes',
  {
    /** ULID. */
    id: text('id').primaryKey(),
    /** The app, lower-case, from the stored operation revision. */
    app: text('app').notNull(),
    /** The connection it went through. */
    connectionId: text('connection_id').notNull(),
    /** The agent that wrote. */
    agentId: text('agent_id').notNull(),
    /** The agent's home folder. */
    agentPath: text('agent_path'),
    /** The chat it wrote from. */
    sessionId: text('session_id').notNull(),
    /** The operation's name, from the stored revision. */
    operation: text('operation').notNull(),
    /** What the write changed: an issue or a comment. */
    targetKind: text('target_kind', { enum: ['issue', 'comment'] }).notNull(),
    /** The issue or comment, by its short name or id; null when it was not named or didn't look like one. */
    target: text('target'),
    /** The names of the call's arguments, as a JSON array. */
    argumentNamesJson: text('argument_names_json').notNull(),
    /** Who started the chain the turn belongs to. */
    chainOrigin: text('chain_origin', { enum: ['team', 'stranger', 'unknown'] }).notNull(),
    /** Whether that answer was worked out from a room's records, for a seat older than them. */
    originInferred: integer('origin_inferred', { mode: 'boolean' }).notNull(),
    /** One key per place the chat ever read outside text from, as a JSON array; `unknown` for one no record names. */
    sourcesJson: text('sources_json').notNull(),
    /** ISO time it was saved, before the write was sent. */
    createdAt: text('created_at').notNull(),
    /** How the call ended; null while nothing is known. */
    outcome: text('outcome', { enum: ['success', 'failed', 'cancelled', 'unknown'] }),
    /** ISO time the call ended, or null. */
    completedAt: text('completed_at'),
  },
  (table) => [
    index('connector_unasked_writes_app_idx').on(table.app),
    index('connector_unasked_writes_session_idx').on(table.sessionId),
  ]
);

/** A stored `connector_unasked_writes` row. */
export type ConnectorUnaskedWriteRow = typeof connectorUnaskedWrites.$inferSelect;
