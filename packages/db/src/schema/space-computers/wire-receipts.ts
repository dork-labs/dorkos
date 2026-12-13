/**
 * The once-only ledger for what another computer sends its home over the
 * wire (spec `space-computer-contract` §5.3, §5.7 and §6.6; steps W14 and
 * W12): each run fact, record, ask and DorkOS tool call, by the computer, the
 * boot that made it and its own id.
 *
 * A row is written in the same transaction as what it records, so a repeat
 * of the same id (a report sent again after a drop, an ask joined while it
 * waits) is answered without a second write. `outcome_json` keeps the answer
 * a repeat gets for an ask or a tool call; a fact or a record needs none.
 *
 * Space data, kept in the machine store of the private space's home until
 * the space store holds it (ADR `261122-173853`). Only
 * `apps/server/src/services/runs/wire-receipts/` and W12's tool calls write
 * it; the sweep there deletes each row once its time is up: a tool call's 10
 * minutes after its run settles, any other row with a run 7 days after the
 * run settles, a row with no run 7 days after it was made. A row still
 * `running` is never swept, but an ask's a home restart left waiting goes once
 * past the hold cap: no card waits that long.
 *
 * @module db/schema/space-computers/wire-receipts
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The operations a row may record. */
export const WIRE_RECEIPT_OPS = ['run.fact', 'records.put', 'asks.raise', 'tools.call'] as const;

/** One of {@link WIRE_RECEIPT_OPS}. */
export type WireReceiptOp = (typeof WIRE_RECEIPT_OPS)[number];

/** How a row's call came out: written, refused and dropped, or answered (an ask or a tool call). */
export const WIRE_RECEIPT_OUTCOMES = ['applied', 'dropped', 'answered'] as const;

/** One of {@link WIRE_RECEIPT_OUTCOMES}. */
export type WireReceiptOutcome = (typeof WIRE_RECEIPT_OUTCOMES)[number];

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** One call another computer sent, once. */
export const wireReceipts = sqliteTable(
  'wire_receipts',
  {
    /** The computer record it came from (`dork:host:` and a ULID), from the proven connection. */
    hostId: text('host_id').notNull(),
    /** The boot that made the call, a ULID. */
    bootId: text('boot_id').notNull(),
    /** The call's own id, a ULID made on the computer. */
    callId: text('call_id').notNull(),
    /** What it was: one of {@link WIRE_RECEIPT_OPS}. */
    op: text('op', { enum: WIRE_RECEIPT_OPS }).notNull(),
    /** The run it names, when it names one. */
    runId: text('run_id'),
    /** `running` while an ask or a tool call is still under way; `done` once it came out. */
    state: text('state', { enum: ['running', 'done'] }).notNull(),
    /** How it came out, once `done`: one of {@link WIRE_RECEIPT_OUTCOMES}. */
    outcome: text('outcome', { enum: WIRE_RECEIPT_OUTCOMES }),
    /** The answer a repeat gets, for an ask or a tool call. */
    outcomeJson: text('outcome_json'),
    /** When the home took it (ms). */
    createdAt: integer('created_at').notNull(),
    /** When the row may go, when its writer knows (ms); otherwise the sweep decides from its run. */
    settlesAfter: integer('settles_after'),
  },
  (t) => [
    primaryKey({ columns: [t.hostId, t.bootId, t.callId] }),
    index('wire_receipts_run_idx').on(t.runId),
    check('wire_receipts_op', sql`${t.op} IN (${list(WIRE_RECEIPT_OPS)})`),
    check('wire_receipts_state', sql`${t.state} IN ('running', 'done')`),
    check(
      'wire_receipts_outcome',
      sql`(${t.state} = 'running' AND ${t.outcome} IS NULL) OR (${t.state} = 'done' AND ${t.outcome} IN (${list(WIRE_RECEIPT_OUTCOMES)}))`
    ),
  ]
);
