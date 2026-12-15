import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * How an agent's to-do turns run (DOR-3462, ADR 261214-165920): on or off, and how many at once.
 * No row means on, one at a time. Any widening asks a person; agents can narrow settings without
 * asking. Its old items moved into to-dos and their table is gone (DOR-5704).
 */
export const agentWorkQueues = sqliteTable('agent_work_queues', {
  /** The Mesh id of the agent. */
  agentId: text('agent_id').primaryKey(),
  /** Whether its to-dos start on their own. Turning it off is how a person pauses them. */
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** How many of its to-do turns may run at once. */
  target: integer('target').notNull().default(1),
  /** When this row last changed (ISO 8601). */
  updatedAt: text('updated_at').notNull(),
});

/** A row of {@link agentWorkQueues}. */
export type AgentWorkQueueRow = typeof agentWorkQueues.$inferSelect;

/**
 * The one stop that holds every agent's to-do turns on this install (DOR-3462). One row at most,
 * and no row means not stopped. Only a person's route writes it.
 */
export const workQueueControl = sqliteTable(
  'work_queue_control',
  {
    /** Always 1. */
    id: integer('id').primaryKey(),
    /** Whether a person stopped every queue. */
    stopped: integer('stopped', { mode: 'boolean' }).notNull(),
    /** When it last changed (ISO 8601). */
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [check('work_queue_control_one_row', sql`${table.id} = 1`)]
);
