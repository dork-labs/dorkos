/**
 * Each version DorkOS has seen of an agent's own instruction files
 * (`HEARTBEAT.md`, `SOUL.md`, `AGENTS.md`, `CLAUDE.md`), by a hash of its text:
 * who changed it, in which chat, and what that chat carried then.
 *
 * Never the text itself: the file's history is the file's. A version that comes
 * back is the same row, so it keeps what was recorded of it. Written only by
 * `services/record/agent-files/agent-file-versions.ts`.
 *
 * @module db/schema/agents/agent-file-versions
 */
import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/** One version of one of an agent's files. */
export const agentFileVersions = sqliteTable(
  'agent_file_versions',
  {
    /** The version's own id. */
    id: text('id').primaryKey(),
    /** The agent's mesh id. */
    agentId: text('agent_id').notNull(),
    /** The folder the file sits in; null once another agent's id took that folder. */
    home: text('home'),
    /** Which file: `HEARTBEAT.md`, `SOUL.md`, `AGENTS.md` or `CLAUDE.md`. */
    file: text('file').notNull(),
    /** SHA-256 of the whole file. */
    contentHash: text('content_hash').notNull(),
    /**
     * What the version carries, as chat messages store it: a JSON list of
     * `{ ceilingJson, fromAgentPath?, sessionId?, at? }`, one per chat it came from. Empty when it carries nothing.
     */
    marksJson: text('marks_json').notNull(),
    /** Who changed it: `agent`, `person`, `dorkos`, `baseline` or `unknown`. */
    changedBy: text('changed_by').notNull(),
    /** The chat whose turn changed it, when an agent's turn did. */
    sessionId: text('session_id'),
    /** The audit row that recorded the change, once written. */
    auditId: text('audit_id'),
    /** 1 on the version the file holds now, 0 on every other. */
    current: integer('current').notNull(),
    /** When this version was first seen (ISO 8601). */
    firstSeenAt: text('first_seen_at').notNull(),
    /** When a person cleared what it carries (ISO 8601), or null. */
    clearedAt: text('cleared_at'),
  },
  (table) => [
    uniqueIndex('agent_file_versions_version').on(table.agentId, table.file, table.contentHash),
    check('agent_file_versions_marks_json', sql`json_valid(${table.marksJson})`),
  ]
);

/** A row of {@link agentFileVersions}. */
export type AgentFileVersionRow = typeof agentFileVersions.$inferSelect;
