import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * One automatic room turn that was actually spent, as a timestamp (DOR-1205).
 *
 * The durable half of `RoomTurnBudget`'s two rolling one-hour windows. Both
 * ceilings — per room, and across the whole install — used to live only in the
 * dispatcher's memory, so a restart inside a busy hour handed every room a fresh
 * allowance. This table is what makes the ceilings mean an hour of wall clock
 * rather than an hour of uptime.
 *
 * **A row per spend, not a bucket per hour.** The obvious cheaper shape is
 * `(room_id, hour) → count`, and it is wrong for what this bounds: a bucket
 * resets on a boundary, so two agents talking in circles at 10:59 get a clean
 * allowance at 11:00 no matter how much they just spent. The window has to roll
 * — "the last sixty minutes", continuously — and only the individual instants
 * can answer that. `turn-budget.test.ts` pins the difference ("rolls partially,
 * rather than resetting on a boundary").
 *
 * **The table stays tiny because it is pruned on every write.** Rows older than
 * the window are deleted as each new one lands, so what it holds is at most the
 * turns of the last hour — bounded by the global cap itself, which is what the
 * whole install is allowed to spend in that hour. There is no retention story
 * here and deliberately no history: this is a counter, not an audit log. The
 * activity log is where "what happened" lives.
 *
 * **No foreign key to `rooms`.** A spend is a fact about what the install has
 * already paid for, and deleting a room must not refund it — otherwise
 * `DELETE FROM rooms` becomes a way to clear the ceiling, which is the exact
 * move the global cap exists to bound (rooms are free; see `turn-budget.ts`).
 */
export const roomTurnSpend = sqliteTable(
  'room_turn_spend',
  {
    /** Row identity only. Nothing outside this table refers to it. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /**
     * The room the turn ran in. Opaque here — see the no-foreign-key note above.
     */
    roomId: text('room_id').notNull(),
    /** When the turn was reserved, epoch ms — the instant the window rolls past. */
    at: integer('at').notNull(),
  },
  (table) => [
    // Every query over this table is "the last hour", in both directions: the
    // hydrating read (`at > floor`) and the prune (`at <= floor`). One index on
    // `at` serves both; `room_id` is never filtered on in SQL, because the
    // per-room split happens in memory once the hour is loaded.
    index('idx_room_turn_spend_at').on(table.at),
  ]
);

/**
 * A session id a runtime has renamed away from, and what replaced it
 * (DOR-784, made durable by DOR-1205).
 *
 * Claude Code names a session itself, mid-turn, and files the transcript under
 * ITS name — so the id a room bound before the first turn dies, and a write that
 * puts a room's memory back onto the dead one costs the agent its conversation.
 * `RoomStore.rebindRoomSession` refuses exactly that write, and this table is
 * how it knows which ids are dead.
 *
 * It used to be a 512-entry map in one process's memory, which meant the refusal
 * did not exist until this process had personally watched the rename: the first
 * request after a restart could still move a binding backwards, and the boot
 * repair sweep could only ever REPORT a stranded binding because the one thing
 * that knew the successor had just been thrown away. Both are the same
 * fix — write the retirement down.
 *
 * **Keyed by the retired id, because that is what a caller asks with.** Every
 * read here is "is this id dead, and what replaced it", from a caller holding
 * the id it is about to write. One primary-key lookup answers it.
 *
 * **Pruned by age, not by count.** A retirement matters for as long as some
 * binding might still be pointing at the dead id, which is not bounded by how
 * many renames happened since — it is bounded by how long a room can sit
 * untouched and still be woken up. `RoomSessionLedger` names the horizon and
 * says why.
 */
export const roomSessionRetirements = sqliteTable(
  'room_session_retirements',
  {
    /** The id the runtime left behind. Never written to a binding again. */
    retiredSessionId: text('retired_session_id').primaryKey(),
    /**
     * What replaced it. May itself be retired later, which is why the ledger
     * follows the chain to its end rather than trusting one hop.
     */
    canonicalSessionId: text('canonical_session_id').notNull(),
    /** When the rename was recorded, epoch ms — what the prune horizon reads. */
    retiredAt: integer('retired_at').notNull(),
  },
  (table) => [
    // The prune is the only scan; the lookups all ride the primary key.
    index('idx_room_session_retirements_at').on(table.retiredAt),
  ]
);

/**
 * Which seat a session held before the seat moved to a fresh session (DOR-3720).
 *
 * A move binds the room to a new session and leaves the old one a real chat, so
 * a spin-off the old one started has nowhere to report. This says where: the
 * room and agent, and the room keeps the seat's session as it is now.
 *
 * **Its own table, read by one reader** (`RoomSeatReports.seatOf`, through the
 * ledger). It is not a retirement, because the old id is not dead, and not a
 * `session_started_by` row, because that table is identity data other rules read:
 * read rights, the to-do chain, a heartbeat's lanes. This grants nothing.
 *
 * **Pruned by age**, on the retirements' horizon.
 */
export const roomSeatMoves = sqliteTable(
  'room_seat_moves',
  {
    /** The session that held the seat. */
    fromSessionId: text('from_session_id').primaryKey(),
    /** The room. */
    roomId: text('room_id').notNull(),
    /** The agent whose seat it is. */
    authorId: text('author_id').notNull(),
    /** When the seat moved, epoch ms: what the prune reads. */
    movedAt: integer('moved_at').notNull(),
  },
  (table) => [index('idx_room_seat_moves_at').on(table.movedAt)]
);

/**
 * Public handoff source, outcome and terminal notice outbox. No private-seat replay policy. Which
 * boot may carry a row out is the outbox worker's lease on its `deliver_room_handoff` effect
 * (`turn_effects`, keyed `handoff:<id>`; spec `turns-survive-restarts` §6.5).
 */
export const roomHandoffOutbox = sqliteTable(
  'room_handoff_outbox',
  {
    id: text('id').primaryKey(),
    authorId: text('author_id').notNull(),
    roomId: text('room_id').notNull(),
    envelopeJson: text('envelope_json').notNull(),
    draft: text('draft').notNull(),
    originJson: text('origin_json').notNull(),
    replyTo: text('reply_to'),
    verbatim: integer('verbatim', { mode: 'boolean' }).notNull(),
    enqueuedAt: integer('enqueued_at').notNull(),
    waitDeadlineAt: integer('wait_deadline_at').notNull(),
    state: text('state', {
      enum: [
        'queued',
        'preparing',
        'running',
        'posted',
        'declined',
        'interrupted',
        'expired',
        'quarantined',
      ],
    }).notNull(),
    dispatchId: text('dispatch_id'),
    postedEntryId: text('posted_entry_id'),
    postedSeq: integer('posted_seq'),
    settledAt: integer('settled_at'),
    terminalReason: text('terminal_reason'),
    noticeState: text('notice_state', { enum: ['none', 'ready', 'accepted', 'skipped'] }).notNull(),
    noticeReceiptId: text('notice_receipt_id'),
    noticeText: text('notice_text'),
    noticeSkipReason: text('notice_skip_reason'),
    noticeRoomEntryId: text('notice_room_entry_id'),
    noticeRoomSeq: integer('notice_room_seq'),
  },
  (t) => [
    index('idx_room_handoff_replay').on(t.state, t.enqueuedAt),
    index('idx_room_handoff_notice').on(t.noticeState),
    // SQLite permits multiple NULL posted IDs; an actual room post has one source owner.
    uniqueIndex('uq_room_handoff_posted_entry').on(t.roomId, t.postedEntryId),
  ]
);

/**
 * Completed-work reports owned by the hand-off outbox; their authority differs from new drafts.
 * Which boot may carry a row out is the worker's lease on its `report_to_parent` effect
 * (`turn_effects`, keyed `report:<id>`).
 */
export const roomReportOutbox = sqliteTable(
  'room_report_outbox',
  {
    id: text('id').primaryKey(),
    sourceSessionId: text('source_session_id').notNull(),
    parentSessionId: text('parent_session_id').notNull(),
    payloadJson: text('payload_json').notNull(),
    state: text('state', {
      enum: [
        'collecting',
        'deferred',
        'ready',
        'dispatching',
        'running',
        'delivered',
        'declined',
        'interrupted',
        'quarantined',
        'superseded',
      ],
    }).notNull(),
    enqueuedAt: integer('enqueued_at').notNull(),
    waitDeadlineAt: integer('wait_deadline_at'),
    terminalReason: text('terminal_reason'),
    settledAt: integer('settled_at'),
    noticeState: text('notice_state', { enum: ['none', 'ready', 'accepted'] })
      .notNull()
      .default('none'),
  },
  (t) => [
    index('idx_room_report_recovery').on(t.state, t.enqueuedAt),
    index('idx_room_report_source').on(t.sourceSessionId, t.state),
    index('idx_room_report_notice').on(t.noticeState),
  ]
);
