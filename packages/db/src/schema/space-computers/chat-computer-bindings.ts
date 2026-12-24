/**
 * Which computer each chat runs on (spec `space-computer-contract` §6.3; step
 * W15). Written once by the `start_turn` handler, from the agent's placement,
 * in the transaction that moves the chat's first run to `starting`, together
 * with `session_metadata.runtime`; never moved (ADR-0255). After an agent
 * moves, its old chats keep their binding.
 *
 * Space data, kept in the machine store of the private space's home until the
 * space store holds it (ADR `261122-173853`).
 *
 * @module db/schema/space-computers/chat-computer-bindings
 */
import { sqliteTable, text, index } from 'drizzle-orm/sqlite-core';

/** One chat's computer. */
export const chatComputerBindings = sqliteTable(
  'chat_computer_bindings',
  {
    /** The chat, by its canonical id. */
    sessionId: text('session_id').primaryKey(),
    /** The computer record it runs on: `dork:host:` and a ULID. */
    hostId: text('host_id').notNull(),
    /** The agent the chat runs as, by its Mesh id. */
    agentId: text('agent_id').notNull(),
    /** The runtime type on that computer, for "Runs on". */
    runtimeType: text('runtime_type').notNull(),
    /** The chat's settings, JSON, sent in `settings` on its next `turn.start`. NULL = none. */
    settingsJson: text('settings_json'),
    /** The chat's title, kept here as space data. NULL = none yet. */
    title: text('title'),
    /** When it was bound, ISO 8601. */
    boundAt: text('bound_at').notNull(),
  },
  (t) => ({
    byHost: index('chat_computer_bindings_host_idx').on(t.hostId),
  })
);

/** One row of {@link chatComputerBindings}. */
export type ChatComputerBindingRow = typeof chatComputerBindings.$inferSelect;
