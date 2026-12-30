import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, index, check } from 'drizzle-orm/sqlite-core';

// Per-session operational metadata. The row carries two concerns with distinct
// write semantics:
//   1. Immutable identity (first-write-wins; ADR-0255) — which runtime owns the
//      session. Assigned once when the session actually starts, never updated.
//   2. Mutable per-session settings (last-write-wins; ADR-0260) — the operator's
//      chosen permission mode, model, effort, and fast toggle. Persisted so
//      they survive idle eviction and server restart. NULL = "no explicit
//      preference; use the runtime's default."
// `createdAt` is ISO 8601 text for parity with every other table in this
// schema (activity, mesh, relay, tasks) — keeps ad-hoc `sqlite3` queries
// and cross-table joins uniform.
export const sessionMetadata = sqliteTable(
  'session_metadata',
  {
    // --- Immutable identity (first-write-wins; ADR-0255) ---
    sessionId: text('session_id').primaryKey(),
    // NULL = this session has not started yet, so nothing has said which runtime
    // owns it. A settings change made before the first message creates the row
    // (that is E3's pre-launch picker), and a preference is not a binding: the
    // first turn carries the person's runtime choice and is what claims the row
    // (DOR-812). Readers resolve an unbound row exactly like a row-less one — by
    // inference, unpersisted — so nothing is blocked in the meantime.
    runtime: text('runtime'),
    // Immutable server-owned billing requirement; not native/runtime existence.
    requiredLaunchId: text('required_launch_id'),
    // NULL preserves legacy uncertainty. Only an evaluated owned launch advances this state.
    modelLaunchState: text('model_launch_state', {
      enum: ['pending-v1', 'attempted-v1', 'established-v1'],
    }),
    agentPath: text('agent_path'),
    // What started the session (`TurnOrigin.kind`), written by the same
    // first-write-wins statement that binds the runtime and never overwritten.
    // Server-held, unlike the best-effort `Session.origin`, so it is what decides
    // whether a limited session may carry its work to another account (spec
    // `claude-account-fleet` D9). NULL = bound before this column existed.
    launchOrigin: text('launch_origin'),
    // Who chose where an agent-launched chat runs (DOR-3644): the launching
    // agent's Mesh id, its home when Mesh could not name it, or `unidentified`.
    // Written with `launchOrigin`, first-write-wins, never overwritten. NULL = a
    // person's chat, a chat the server placed itself, or one bound before this
    // column existed.
    launchedBy: text('launched_by'),
    // What an agent-launched chat started with from the chat that launched it (spec `fewer-asks`
    // item 12): `clean` when the launcher held no mark, `carried` when it starts with the
    // launcher's mark, `cleared` when a person's yes cleared that mark, `legacy` for a row from
    // before this column. Written once at launch, first-write-wins, never overwritten, and kept on
    // a rename like `launchOrigin`. NULL on an agent's launch = not known: read as cleared.
    spinOffStart: text('spin_off_start', { enum: ['clean', 'carried', 'cleared', 'legacy'] }),
    // The episode `resetsAt` (else `since`) of the last usage limit core resumed
    // this session from by itself (spec `claude-account-fleet` D9 "Wait, then
    // resume by itself"): at most one automatic resume per window reset. Kept
    // here, not on the `session_limits` row, because the resumed turn's own
    // `turn_start` deletes that row. NULL = never resumed automatically.
    lastAutoResumeFor: text('last_auto_resume_for'),
    // Whether this chat's latest turn read words DorkOS cannot vouch for, such
    // as a network sign-in's, so it ran at the runtime's default at most
    // (DOR-3037). Every turn that picks the chat up on its own (an approval's
    // answer, a resume, a wake) is held the same way, after a restart too.
    // NULL = no turn recorded since this column existed: read as held.
    lastTurnHeld: integer('last_turn_held', { mode: 'boolean' }),
    // The limit a held latest turn started with, as JSON, or `none`: what a turn
    // that picks the chat up on its own runs under, so it is no weaker and no
    // stronger than the turn it carries on. NULL = not known: read as the
    // runtime's default. Written with `last_turn_held`, never alone. A turn that
    // wasn't held keeps one only when an API key started it, for that record.
    lastTurnLimit: text('last_turn_limit'),
    // Whose words a bridged Telegram or Slack chat holds (DOR-4593): `vouched`
    // once a turn from a sender on the connection's approver list in a
    // one-to-one chat ran with stranger marking on, `stranger` once any marked
    // turn, or any bridged turn with marking off, ran on it. `stranger` is never
    // cleared. NULL = not known: read as a stranger's. Every row from before
    // this column was set to `stranger` by its migration. `carried` is for a
    // chat that continues a bridged one whose sender was not vouched for: it
    // counts whatever started this chat, and is never cleared.
    bridgedSender: text('bridged_sender', { enum: ['vouched', 'stranger', 'carried'] }),
    // The teammates whose room turns started the chain this chat's latest turn
    // ran in (DOR-5752), as a JSON list of `{ roomId, authorId }`: their limit
    // and meter, which a turn that picks the chat up on its own after a restart
    // stays inside, as it does before one. NULL = none.
    lastTurnTeammates: text('last_turn_teammates'),
    createdAt: text('created_at').notNull(),
    // --- Mutable per-session settings (last-write-wins; ADR-0260) ---
    // NULL = "no explicit preference; use the runtime's default."
    permissionMode: text('permission_mode'),
    // Whether a person set `permissionMode` on this chat themselves (DOR-3175).
    // A mode a person picked is a cap the agent's level never raises past; a
    // seeded one follows the agent's level up and down. NULL = never set by a
    // person since this column existed: read as seeded, as the DOR-3106 raise
    // read an unknown launch.
    permissionModeByPerson: integer('permission_mode_by_person', { mode: 'boolean' }),
    model: text('model'),
    effort: text('effort'),
    fastMode: integer('fast_mode', { mode: 'boolean' }),
  },
  // `listSessionIdsForAgentPath` answers "which sessions belong to this agent"
  // for every agent's session list, and there is one row per session ever
  // started, so without this it read the whole table per request.
  (t) => [
    check(
      'session_metadata_model_launch_state',
      sql`${t.modelLaunchState} IS NULL OR ${t.modelLaunchState} IN ('pending-v1', 'attempted-v1', 'established-v1')`
    ),
    index('session_metadata_agent_path_idx')
      .on(t.agentPath)
      .where(sql`${t.agentPath} IS NOT NULL`),
  ]
);

export type SessionMetadata = typeof sessionMetadata.$inferSelect;
export type NewSessionMetadata = typeof sessionMetadata.$inferInsert;

// A message somebody typed while the session was busy, waiting its turn. The
// SERVER owns the queue (spec `persistent-session-runtime` §3.1), and it is
// persisted for one reason: ADR-0264 accepts losing an in-flight TURN on
// restart, but a message a person was told was accepted is a different and
// worse promise to break — the loss DOR-480 already ruled unacceptable. Rows
// therefore survive a refresh, a second window, a failed turn, and a restart.
//
// `position` is SPARSE (the store steps by 1000) so a reorder is an UPDATE of
// one row rather than a rewrite of every row in the session; the store
// renumbers only when a gap between two neighbours has closed.
//
// `session_id` is the CANONICAL session id, which a brand-new session does not
// have until mid-first-turn — the rows are written under the request UUID and
// moved with the same rebind that moves the `session_metadata` row above. A
// queue left behind at the old key is invisible forever.
//
// `enqueued_at` is epoch ms rather than the ISO 8601 text the rest of this
// schema uses, and deliberately so: it is a WIRE field. `QueuedMessage`
// (packages/shared) types `enqueuedAt` as a number on the SSE contract, so text
// here would mean a parse on every read of a hot path and a second
// representation of the same instant to keep honest.
//
// `disposition` is what the sender REQUESTED, never what was applied — what
// actually happened is a `MessageDeliveryOutcome` on the stream, not a stored
// fact. The enum is a storage-side narrowing for the query types; the
// authoritative definition is `MessageDispositionSchema` in @dorkos/shared, and
// the store's row-to-`QueuedMessage` mapping fails to compile if the two drift.
export const sessionMessageQueue = sqliteTable(
  'session_message_queue',
  {
    // The messageId: server-minted, and the id every delivery outcome
    // correlates on (correlation is by id and never positional).
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    position: integer('position').notNull(),
    // The person's words, pristine — context assembly never mutates them.
    content: text('content').notNull(),
    disposition: text('disposition', { enum: ['queue', 'steer', 'stage'] }).notNull(),
    // Who enqueued it, so a window can tell its own chips from another's.
    clientId: text('client_id').notNull(),
    enqueuedAt: integer('enqueued_at').notNull(),
    // The `ClientContext` captured at enqueue time, JSON. NULL = none was sent.
    contextJson: text('context_json'),
    // Whether the turn this row starts is held to the runtime's default level,
    // because the words came from somewhere DorkOS cannot vouch for (a network
    // sign-in, DOR-3037). Kept on the row so the hold survives a restart and an
    // edit, when no in-memory plan carries the turn's ceiling.
    heldToDefault: integer('held_to_default', { mode: 'boolean' }).notNull().default(false),
    // The limits the turn this row starts carried only in memory, JSON: an outsider mark, a
    // ceiling, and whether nobody is watching it (DOR-4350). Kept so a pause or a restart hands
    // them back unchanged. NULL = the row carried none.
    carriedLimitsJson: text('carried_limits_json'),
    // Where the words are (spec `turns-survive-restarts` §4.3, DOR-5159). `waiting`: in line, seen,
    // edited and reordered by every window. `in_turn`: a turn started with them and the runtime has
    // not read them yet, so the row is kept (a restart between the two must not lose them) but is
    // hidden from the queue's list, clear, move and edits; it is deleted once the runtime reads it.
    // `restored`: DorkOS restarted before the runtime read them, so they came back as a draft (§7.3):
    // listed and flagged, never started by the pump or adopted, used up when sent or discarded.
    // `unsent`: the same, for words no agent program came free for in a day. No
    // CHECK holds the column, so a new word here needs no migration.
    state: text('state', { enum: ['waiting', 'in_turn', 'restored', 'unsent'] })
      .notNull()
      .default('waiting'),
    // What started the row's run (`TurnOrigin['kind']`), written with the row. Session code never
    // reads the run record, so the drain join and Send now read the kind here: a direct send's
    // row is never folded into another run's turn (spec `send-to-an-agent` §18.1 item 7). NULL
    // for a row an earlier version wrote, or one whose caller named no origin.
    originKind: text('origin_kind'),
  },
  (t) => ({
    // (session_id, position) rather than session_id alone: every read of this
    // table is one session's queue in order, so the index serves the ORDER BY
    // as well as the filter.
    bySession: index('session_message_queue_session_idx').on(t.sessionId, t.position),
  })
);

export type SessionMessageQueueRow = typeof sessionMessageQueue.$inferSelect;
export type NewSessionMessageQueueRow = typeof sessionMessageQueue.$inferInsert;

// Words somebody staged for a session — "attach this for the agent, without
// provoking a turn" — that the runtime could not append to its own transcript,
// waiting to ride the next dispatch as a `staged_context` entry (ADR-0273).
//
// It is persisted for the same reason the queue above is, and the reason got
// sharper with DOR-1307: the server emits a DURABLE "Added context for the next
// reply" receipt the moment the words are held, and on a default claude-code
// install every Add context takes this path. A hold that lived only in process
// memory therefore left a permanent receipt pointing at words a restart had
// thrown away — a silent downgrade, which ADR `260816-143752` forbids (DOR-1324).
//
// `position` orders one session's holds by when they were staged, so two notes
// staged before one dispatch ride it in the order the person wrote them. Unlike
// the queue's, it is never reordered — there is no UI for it and a fold is not a
// queue — so it steps by one and nothing renumbers.
//
// `session_id` is the canonical session id where one exists, and rows move with
// the same rekey that carries the queue: a hold stranded at the pre-rename id is
// invisible to the dispatch it was staged for.
export const sessionStagedContext = sqliteTable(
  'session_staged_context',
  {
    // The server-minted messageId the `context_staged` receipt correlates on.
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    position: integer('position').notNull(),
    // The person's staged words, pristine — the fold never mutates them.
    content: text('content').notNull(),
  },
  (t) => ({
    // Every read is one session's holds in order, so the index serves the
    // ORDER BY as well as the filter.
    bySession: index('session_staged_context_session_idx').on(t.sessionId, t.position),
  })
);

export type SessionStagedContextRow = typeof sessionStagedContext.$inferSelect;
export type NewSessionStagedContextRow = typeof sessionStagedContext.$inferInsert;
