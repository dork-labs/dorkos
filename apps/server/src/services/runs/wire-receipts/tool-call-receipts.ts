/**
 * An agent computer's DorkOS tool calls in the once-only ledger (spec
 * `space-computer-contract` §5.3, step W12): each `tools.call`, by the
 * computer, the boot that made it and its id, so a tool never runs twice for
 * one call, even across a home restart (N3).
 *
 * - **Before the tool runs** the row is written `running`
 *   ({@link ToolCallReceipts.begin}). A repeat that finds it `done` gets the
 *   stored answer. One that finds it still `running` while this process is
 *   still running it (a call a later boot or an unlink ended, whose work has
 *   not settled) gets `call_abandoned`, and the row waits for that work's
 *   answer. One that finds it `running` with no such work came after the home
 *   restarted mid-call: nothing runs, and the row is closed with
 *   `call_interrupted`.
 * - **When it ends** the row is `done`, `answered`, with the answer the
 *   computer got, a refusal included ({@link ToolCallReceipts.finish}). The
 *   first ending written is the one every later repeat gets. An answer past
 *   `WIRE_OUTCOME_MAX_BYTES` is not kept (`outcomeJsonOf`), so a repeat of
 *   that call gets `call_answer_not_kept`, never a different answer.
 *
 * A repeat is matched by the computer, the boot and the id alone: a computer
 * that sends another tool under an id it already used gets the first answer.
 *
 * The sweep in `wire-receiver.ts` deletes a row 10 minutes after its run
 * settles (`TOOL_CALL_RECEIPT_KEEP_MS`); `settles_after` stays empty. It also
 * drops any row older than the receipts are kept, so a call is taken only in
 * the same window a report is (Security, W14-5 M2): one whose id is older than
 * `WIRE_RECEIPT_KEEP_MS`, or more than `WIRE_REPORT_SKEW_MS` ahead of the
 * home's clock, runs nothing and answers `call_out_of_window`; and a row is
 * dated no earlier than its id, so it can never outlive its own window and
 * read as fresh again.
 *
 * @module services/runs/wire-receipts/tool-call-receipts
 */
import { and, eq, wireReceipts, type Db } from '@dorkos/db';
import { WIRE_TOOL_CALL_ENDINGS } from '@dorkos/shared/wire/tools';
import { decodeTime } from 'ulidx';
import { WIRE_RECEIPT_KEEP_MS, WIRE_REPORT_SKEW_MS, outcomeJsonOf } from './wire-receiver.js';

/** The ending one answer names. */
const ending = (code: keyof typeof WIRE_TOOL_CALL_ENDINGS) =>
  ({ ok: false, code, message: WIRE_TOOL_CALL_ENDINGS[code] }) as const;

/** One tool call, as the proven connection names it. */
export interface ToolCallKey {
  /** The computer record, `dork:host:` and a ULID. */
  readonly hostId: string;
  /** The boot that made the call. */
  readonly bootId: string;
  /** The call's own id. */
  readonly callId: string;
}

/** What {@link ToolCallReceipts.begin} found. */
type ToolCallStart =
  /** The call is new: run it. */
  | { readonly kind: 'run' }
  /** The call came before: answer this, and run nothing. */
  | { readonly kind: 'answered'; readonly answer: unknown };

/** The `tools.call` rows of `wire_receipts`. */
export interface ToolCallReceipts {
  /**
   * Take a call before its tool runs.
   *
   * @param key - The call.
   * @param runId - The run the home bound it to.
   */
  begin(key: ToolCallKey, runId: string): ToolCallStart;
  /**
   * The call ended with this answer.
   *
   * @param key - The call.
   * @param answer - What the computer was answered.
   */
  finish(key: ToolCallKey, answer: unknown): void;
}

/** What a repeat gets when the home restarted while its call ran. */
const INTERRUPTED = ending('call_interrupted');

/** What a repeat gets when its call's answer was too large to keep. */
const NOT_KEPT = ending('call_answer_not_kept');

/**
 * Open the tool call rows.
 *
 * @param db - The machine store.
 * @param now - The clock (ms); the wall clock when not given.
 */
export function createToolCallReceipts(db: Db, now: () => number = Date.now): ToolCallReceipts {
  const where = (key: ToolCallKey) =>
    and(
      eq(wireReceipts.hostId, key.hostId),
      eq(wireReceipts.bootId, key.bootId),
      eq(wireReceipts.callId, key.callId)
    );
  /** The calls this process began and has not finished. */
  const live = new Set<string>();
  const liveKey = (key: ToolCallKey) => `${key.hostId}\u0000${key.bootId}\u0000${key.callId}`;

  /** Close a still-running row; the first ending written stays. */
  function close(key: ToolCallKey, answer: unknown): void {
    db.update(wireReceipts)
      .set({ state: 'done', outcome: 'answered', outcomeJson: outcomeJsonOf(answer) })
      .where(and(where(key), eq(wireReceipts.state, 'running')))
      .run();
  }

  return {
    begin(key, runId) {
      let made: number;
      try {
        made = decodeTime(key.callId);
      } catch {
        return { kind: 'answered', answer: ending('call_out_of_window') };
      }
      const at = now();
      if (made < at - WIRE_RECEIPT_KEEP_MS || made > at + WIRE_REPORT_SKEW_MS) {
        return { kind: 'answered', answer: ending('call_out_of_window') };
      }
      const inserted = db
        .insert(wireReceipts)
        .values({
          hostId: key.hostId,
          bootId: key.bootId,
          callId: key.callId,
          op: 'tools.call',
          runId,
          state: 'running',
          createdAt: Math.max(at, made),
        })
        .onConflictDoNothing()
        .run();
      if (inserted.changes === 1) {
        live.add(liveKey(key));
        return { kind: 'run' };
      }
      const row = db.select().from(wireReceipts).where(where(key)).get();
      // Another op under the same id is not this call: it runs nothing.
      if (!row || row.op !== 'tools.call') return { kind: 'answered', answer: INTERRUPTED };
      if (row.state === 'done') {
        // An answer too large to keep was not stored: unknown, never a different answer.
        if (row.outcomeJson === null) return { kind: 'answered', answer: NOT_KEPT };
        return { kind: 'answered', answer: JSON.parse(row.outcomeJson) as unknown };
      }
      if (live.has(liveKey(key))) return { kind: 'answered', answer: ending('call_abandoned') };
      close(key, INTERRUPTED);
      return { kind: 'answered', answer: INTERRUPTED };
    },
    finish(key, answer) {
      live.delete(liveKey(key));
      close(key, answer);
    },
  };
}
