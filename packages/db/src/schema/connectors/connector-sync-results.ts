/** What a connected tracker answered about where its issues are synced. */
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { connections } from './connections.js';

/**
 * One row per issue DorkOS asked about on one connection, and one per team, whose row is about its
 * newest issues together. It holds ids, a state and a code only: never a title, a link, or any other
 * text the app sent.
 *
 * What an agent wrote to gets its row before its first check, as `cant-tell` with the code `PENDING`,
 * so an answer that never comes still shows as missing. Until the app's own id is known, the row goes
 * under the issue's short name or the team's key, and moves once an answer gives the id. Rows belong to their connection, as
 * `connection_agent_allowances` rows do: a removed connection is kept as a tombstone and its rows
 * with it, and connecting the account again makes a new connection with none.
 */
export const connectorSyncResults = sqliteTable(
  'connector_sync_results',
  {
    /** The connection it was asked on. */
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    /** What the row is about: one issue, or one team's newest issues. */
    kind: text('kind', { enum: ['issue', 'team'] }).notNull(),
    /**
     * The app's own id for the issue or the team, lower-case; until it is known, the issue's short
     * name or the team's key, upper-case.
     */
    subjectId: text('subject_id').notNull(),
    /** What the answer said. */
    state: text('state', { enum: ['not-synced', 'synced', 'cant-tell'] }).notNull(),
    /** For `not-synced`, how the app said "none"; for `synced`, the service; for `cant-tell`, a code. */
    detail: text('detail').notNull(),
    /** Whether an answer showed a GitHub pull request linked to the issue; always false for a team. */
    pullRequestLinked: integer('pull_request_linked', { mode: 'boolean' }).notNull(),
    /** The issue's team, by the app's own id; null when not known, and for a team's own row. */
    teamId: text('team_id'),
    /** How many answers were saved on this row; 0 while the first is awaited. */
    attempts: integer('attempts').notNull(),
    /** ISO time of the saved answer; null while the first is awaited. */
    checkedAt: text('checked_at'),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.kind, table.subjectId] })]
);

/** A stored `connector_sync_results` row. */
export type ConnectorSyncResultRow = typeof connectorSyncResults.$inferSelect;
