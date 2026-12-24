import { sql } from 'drizzle-orm';
import { check, index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * The kinds of caller a direct send comes from (spec `send-to-an-agent` §6.2).
 * The same words as `DIRECT_SEND_CALLERS` in `@dorkos/shared/turn-port`,
 * which this package cannot import; the send store's test pins the two together.
 */
export const AGENT_SEND_CALLER_KINDS = ['person', 'program', 'agent', 'peer'] as const;

/** One kind of caller. See {@link AGENT_SEND_CALLER_KINDS}. */
export type AgentSendCallerKind = (typeof AGENT_SEND_CALLER_KINDS)[number];

/** `'a', 'b', ...` for a CHECK over the caller kinds. Source-owned literals only. */
const callerKinds = sql.raw(AGENT_SEND_CALLER_KINDS.map((kind) => `'${kind}'`).join(', '));

/**
 * The seat table (spec `send-to-an-agent` §6.1): which chat a caller's
 * conversation with an agent lives in. Every chat a direct send opens has one
 * row, with or without a conversation key, so the caller is known for the life
 * of the chat.
 *
 * **One chat for one key:** a unique index over `(agent_id, caller_key,
 * conversation_key)` where the key is set. A send with no key gets a new chat
 * and a new row every time. A caller key begins with its kind
 * (`program:<key id>`), so one caller's keys never meet another's (A3).
 *
 * Space data, kept in this computer's store beside the run record until the
 * private space is a tenant on the space store (§6.5). Only
 * its store (`services/runs/sends/`, with `agent.send`, D7) and the program reach check read it.
 */
export const agentSendSeats = sqliteTable(
  'agent_send_seats',
  {
    /** A ULID. */
    id: text('id').primaryKey(),
    /** The target agent's Mesh id. */
    agentId: text('agent_id').notNull(),
    /** One of {@link AGENT_SEND_CALLER_KINDS}. */
    callerKind: text('caller_kind', { enum: AGENT_SEND_CALLER_KINDS }).notNull(),
    /** Who is calling, as the server worked it out (§6.2): `<kind>:<id>`. */
    callerKey: text('caller_key').notNull(),
    /** The caller's own key for this conversation, or null for a send with none. */
    conversationKey: text('conversation_key'),
    /** The chat, minted by the space side; replaced when the kept chat cannot be reused (§6.3). */
    sessionId: text('session_id').notNull(),
    /** When the row was written (ISO 8601). */
    createdAt: text('created_at').notNull(),
    /** When a send last used it (ISO 8601). */
    lastUsedAt: text('last_used_at').notNull(),
  },
  (t) => [
    uniqueIndex('agent_send_seats_one_per_key')
      .on(t.agentId, t.callerKey, t.conversationKey)
      .where(sql`${t.conversationKey} IS NOT NULL`),
    uniqueIndex('agent_send_seats_session').on(t.sessionId),
    check('agent_send_seats_caller_kind', sql`${t.callerKind} IN (${callerKinds})`),
    check(
      'agent_send_seats_caller_key',
      sql`length(${t.callerKey}) > length(${t.callerKind}) + 1 AND substr(${t.callerKey}, 1, length(${t.callerKind}) + 1) = ${t.callerKind} || ':'`
    ),
    check(
      'agent_send_seats_conversation_key',
      sql`${t.conversationKey} IS NULL OR length(${t.conversationKey}) > 0`
    ),
  ]
);

/** A row of {@link agentSendSeats}. */
export type AgentSendSeatRow = typeof agentSendSeats.$inferSelect;

/**
 * The words of every direct send, from acceptance (spec `send-to-an-agent`
 * §4.6), so a restart between acceptance and the turn loses nothing. A word
 * source of the space face, kind `agent-send`: the run's `source_ref` is
 * `agent-send:<id>`. Its status is read from the run, never stored here.
 *
 * `request_hash` is what a repeat is recognised by: SHA-256 over the canonical
 * JSON of the agent id, the raw words and the conversation key as the caller
 * sent them. `content` is the words as the agent reads them, rendered once,
 * and differs between two identical requests.
 *
 * Space data, beside {@link agentSendSeats} (§6.5). Only
 * `apps/server/src/services/runs/sends/` reads or writes it. Not
 * `extension_agent_sends`, which is a mini app's `ctx.agent.send`.
 */
export const agentSends = sqliteTable(
  'agent_sends',
  {
    /** A ULID; what follows `agent-send:` in the run's `source_ref`. */
    id: text('id').primaryKey(),
    /** The run this send started. */
    runId: text('run_id').notNull(),
    /** The seat row the send used. */
    seatId: text('seat_id').notNull(),
    /** The target agent's Mesh id. */
    agentId: text('agent_id').notNull(),
    /** As on the seat. */
    callerKey: text('caller_key').notNull(),
    /** One of {@link AGENT_SEND_CALLER_KINDS}. */
    callerKind: text('caller_kind', { enum: AGENT_SEND_CALLER_KINDS }).notNull(),
    /** The conversation key the send was given, or null. */
    conversationKey: text('conversation_key'),
    /** The chat the seat rule chose. */
    sessionId: text('session_id').notNull(),
    /** Lowercase hex SHA-256 of the request as sent. */
    requestHash: text('request_hash').notNull(),
    /** The words, as the agent will read them. */
    content: text('content').notNull(),
    /** When it was accepted (ISO 8601). */
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('agent_sends_run').on(t.runId),
    index('agent_sends_seat').on(t.seatId),
    check('agent_sends_caller_kind', sql`${t.callerKind} IN (${callerKinds})`),
    check(
      'agent_sends_request_hash',
      sql`length(${t.requestHash}) = 64 AND ${t.requestHash} NOT GLOB '*[^0-9a-f]*'`
    ),
    check('agent_sends_content', sql`length(${t.content}) > 0`),
  ]
);

/** A row of {@link agentSends}. */
export type AgentSendRow = typeof agentSends.$inferSelect;
