/**
 * The home's half of `records.put` and `run.fact` (spec
 * `space-computer-contract` §5.7 and §6.6, step W14): each report another
 * computer sends is written once, as that computer's.
 *
 * - **Who sent it** is the connection's proven computer record and the
 *   report's boot, handed in by the channel ({@link WireCaller}); nothing in
 *   the report names a computer. The record writers receive a source minted
 *   here from those two, never a look-alike (`records/from.ts`).
 * - **Once.** The receipt (`wire_receipts`, keyed by the computer, the boot
 *   and the report's id) is inserted in the same transaction as what the
 *   report writes, which runs in a savepoint of its own, so a refused or
 *   failed write leaves only its receipt. A repeat finds the receipt and
 *   writes nothing (D3, D4). An Activity line is the one write outside it:
 *   its service writes after the transaction, so a crash between the two
 *   loses that line, and a resend never writes it twice (at most once).
 * - **One answer.** Written, refused or a repeat, the computer is told the
 *   home has it, and never which check a refused report failed. A refusal is
 *   logged, counted for the computer's owner ({@link WireReceiver.dropsOf}),
 *   and kept as a `dropped` receipt (option 1: a refused report is dropped).
 * - **Too old, or from the future.** A report whose id is older than the
 *   receipts are kept is dropped without a receipt, so one sent again after its
 *   receipt was swept is never written twice (architect's S1). How many were is
 *   told, at most once a minute ({@link WireReceiverDeps.tooOld}). One more than
 *   {@link WIRE_REPORT_SKEW_MS} ahead of the home's clock is refused without a
 *   receipt and never answered as taken ({@link WireReportAheadError}), so the
 *   computer keeps it and sends it again (W17, D18). A run of them is told once
 *   ({@link WireReceiverDeps.ahead}), whatever good reports come in between: it
 *   lasts until the home's clock reaches the furthest of them, or a day after
 *   the last.
 * - **An outside mark is never only dropped** ({@link settleUnreadMark}, W20):
 *   one refused, too old or ahead of the home's clock still marks the chats it may be about, and is
 *   then answered as taken. A refused one's marks are written with its receipt. One too old, ahead
 *   of the clock or with an id that cannot be read has no receipt, so sent again it only marks again.
 * - **A rename in a chat with no run** is taken only once its new id is tied to that computer
 *   (`renames.ts`): refused, unreadable or too old, it is sent again instead.
 * - **Run facts** are the remote facts' (`remote-runs/remote-facts.ts`): each
 *   counts only for a run that boot owns.
 *
 * Only this module and W12's tool calls write `wire_receipts`.
 *
 * @module services/runs/wire-receipts/wire-receiver
 */
import { and, eq, sql, wireReceipts, type Db, type WireReceiptOp } from '@dorkos/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES } from '@dorkos/shared/session-relay-agent-computer';
import type { RunFact, TurnUsageStore } from '@dorkos/shared/turn-port';
import type { RecordsPutCall, RunFactCall } from '@dorkos/shared/wire/records';
import { WireRunFactSchema } from '@dorkos/shared/wire/turns';
import { decodeTime } from 'ulidx';
import { logger } from '../../../lib/logger.js';
import { RecordWriterNotReadyError, type RecordWriters } from '../records/index.js';
import { mintComputerRecordFrom } from '../records/from.js';
import {
  EarlierRunLiveError,
  SendAgainLaterError,
  type RemoteFacts,
} from '../remote-runs/remote-facts.js';
import { isOwnedBy, remoteRunOwner } from './remote-owner.js';
import type { RunStore } from '../run-store.js';
import { settleUnreadMark, type UnreadMarkPorts } from './unread-marks.js';
import { countOldReports } from './old-reports.js';
import { isRunlessRename, RenameWaitsError, unwrittenRename } from './renames.js';
import { MarkNotKeptError } from '../turn-levels/run-marks.js';

/** How long a receipt is kept: 7 days after its run settles, or after it was made. */
export const WIRE_RECEIPT_KEEP_MS = 7 * 24 * 60 * 60 * 1_000;

/** How long a tool call's receipt is kept after its run settles (W12). */
const TOOL_CALL_RECEIPT_KEEP_MS = 10 * 60 * 1_000;

/**
 * When an ask's receipt still `running` was left by a restart: no card waits
 * longer than the hold cap and its grace, so past this one never will.
 */
const WIRE_ASK_ABANDONED_MS = 11 * 60 * 1_000;

/** The answer an ask a restart left waiting keeps: its card is gone and is never answered. */
const ASK_EXPIRED = { outcome: 'expired' } as const;

/** How far ahead of the home's clock a report's id may be; one further ahead is dropped. */
export const WIRE_REPORT_SKEW_MS = 5 * 60 * 1_000;

/** Longest a run of reports ahead of the home's clock lasts after its latest one. */
const AHEAD_QUIET_MS = 24 * 60 * 60 * 1_000;

/**
 * Most UTF-8 bytes of an answer a receipt keeps: the largest answer one call may return.
 *
 * @internal Exported for testing.
 */
export const WIRE_OUTCOME_MAX_BYTES = AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES;

/**
 * A receipt's kept answer (`outcome_json`), or `null` when it is past
 * {@link WIRE_OUTCOME_MAX_BYTES}: an answer too large is not kept, so a repeat
 * of that call reads as unknown, never as a different answer. Every writer of
 * `outcome_json` goes through this.
 *
 * @param answer - The answer, plain JSON.
 */
export function outcomeJsonOf(answer: unknown): string | null {
  const json = JSON.stringify(answer ?? null);
  return Buffer.byteLength(json, 'utf8') > WIRE_OUTCOME_MAX_BYTES ? null : json;
}

/** A report refused inside its savepoint: the reason, rolling back what it began. */
class Refused extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

/** The computer a report came on, as the channel proved it. */
interface WireCaller {
  /** Its computer record, `dork:host:` and a ULID. */
  hostId: string;
}

/**
 * One report, as the frame carried it.
 *
 * @internal Exported for testing.
 */
export type WireReport = RecordsPutCall | RunFactCall;

/** What the receiver needs. */
export interface WireReceiverDeps {
  /** The machine store. */
  db: Db;
  /** The run record, for its transaction and the runs a report names. */
  store: RunStore;
  /** The record writers. */
  writers: RecordWriters;
  /** The remote facts, for every fact but `usage`. */
  facts: RemoteFacts;
  /** Told the first time in a run of them that a computer's report was ahead of the home's clock. */
  ahead?: (hostId: string) => void;
  /** Told how many of a computer's reports were dropped as too old, at most once a minute. */
  tooOld?: (hostId: string, count: number) => void;
  /** Told each run fact the home wrote, once, after its write is committed. It must not throw. */
  saved?: (fact: RunFact) => void;
  /** The computers' chats, for an outside mark the home did not write; without them it goes again. */
  marks?: UnreadMarkPorts;
  /** The turn usage ledger, for `usage` facts. */
  usage: TurnUsageStore;
  /** The clock (ms); the wall clock when not given. */
  now?: () => number;
}

/** Writes each report once. */
export interface WireReceiver {
  /**
   * Take one report. Returns once it is written, refused, or found to be a repeat.
   *
   * @param report - The report, as the frame carried it.
   * @param caller - The computer it came on.
   * @throws {WireReportAheadError} When its id is ahead of the home's clock; the computer sends it again.
   * @throws {SendAgainLaterError} When a turn starts before the end of the one it follows, or past a minute's most; sent again too.
   * @throws When the store could not be written; the computer sends it again.
   */
  receive(report: WireReport, caller: WireCaller): void;
  /**
   * Delete the receipts whose time is up. Any row older than
   * {@link WIRE_RECEIPT_KEEP_MS} and {@link WIRE_REPORT_SKEW_MS} goes, whatever
   * its state or run: every writer keeps `created_at` no earlier than its id's
   * own time, so that id is then outside the window a call is taken in, and a
   * repeat is refused, never read as fresh. Before that a `running` row stays;
   * an ask's left by a restart is kept as expired once past the hold cap.
   *
   * @returns How many went.
   */
  sweep(): number;
  /**
   * How many reports and asks from this computer were refused since the home started.
   *
   * @param hostId - The computer record.
   */
  dropsOf(hostId: string): number;
  /**
   * Log and count one call from this computer the home refused elsewhere (an ask answered `unwired`).
   *
   * @param caller - The computer it came on.
   * @param op - The call.
   * @param why - Why, for the log only.
   */
  dropped(caller: WireCaller, op: WireReceiptOp, why: string): void;
}

/**
 * A report whose id is too far ahead of the home's clock: refused with no
 * receipt and never answered as taken, so the computer keeps it and sends it
 * again once the clocks agree.
 *
 * @internal Exported for testing.
 */
export class WireReportAheadError extends Error {
  constructor() {
    super('That report is ahead of this computer’s clock. Send it again later.');
    this.name = 'WireReportAheadError';
  }
}

/** Why a usage fact may not be written, or `undefined` when it may. */
function usageRefusal(
  store: RunStore,
  fact: Extract<RunFact, { kind: 'usage' }>,
  hostId: string,
  bootId: string
): string | undefined {
  const run = store.get(fact.runId);
  if (!run) return 'no such run';
  return isOwnedBy(run.ownerEpoch, hostId, bootId) ? undefined : 'a run that boot does not own';
}

/**
 * Open the receiver.
 *
 * @param deps - The store, the writers and the facts sink's apply step.
 */
export function createWireReceiver(deps: WireReceiverDeps): WireReceiver {
  const { db, store, writers, facts, usage } = deps;
  const now = deps.now ?? Date.now;
  const drops = new Map<string, number>();
  const noteOld = countOldReports((hostId, count) => deps.tooOld?.(hostId, count));
  /** Until when a computer's reports ahead of the home's clock are one run of them, already told. */
  const aheadUntil = new Map<string, number>();

  /**
   * A report ahead of the home's clock, tried again until that clock reaches it.
   * A good report from another run does not end the run of them: it says nothing
   * of the one still waiting.
   */
  function noteAhead(hostId: string, made: number): void {
    const at = now();
    const until = aheadUntil.get(hostId);
    const told = until !== undefined && at < until;
    const next = Math.min(made - WIRE_REPORT_SKEW_MS, at + AHEAD_QUIET_MS);
    aheadUntil.set(hostId, told ? Math.max(until, next) : next);
    if (!told) deps.ahead?.(hostId);
  }

  function dropped(caller: WireCaller, op: WireReceiptOp, why: string): void {
    drops.set(caller.hostId, (drops.get(caller.hostId) ?? 0) + 1);
    logger.warn('[runs] a call from another computer was dropped', {
      hostId: caller.hostId,
      op,
      why,
    });
  }

  /**
   * Write one report in a savepoint of its own: whatever a refused or failed
   * write began is rolled back, and only its receipt stays. A writer whose port
   * is not registered is the home's own fault: it fails the whole call, the
   * receipt included, and the computer sends the report again. So does a turn
   * that came before the end of the one it follows, and a mark that was not kept.
   */
  function attempt(report_: WireReport, caller: WireCaller): true | string {
    try {
      return store.transaction(() => {
        const applied = apply(report_, caller);
        if (applied !== true) throw new Refused(applied);
        return applied;
      });
    } catch (error) {
      if (error instanceof Refused) return error.why;
      if (
        error instanceof RecordWriterNotReadyError ||
        error instanceof SendAgainLaterError ||
        error instanceof MarkNotKeptError
      )
        throw error;
      return 'a write the store refused';
    }
  }

  /** Write one report, answering whether it was applied; a refusal is a reason. */
  function apply(report_: WireReport, caller: WireCaller): true | string {
    if (report_.op === 'records.put') {
      const from = mintComputerRecordFrom(caller.hostId, report_.bootId);
      return writers.write(report_.record as ComputerRecord, from) ? true : 'a record refused';
    }
    const parsed = WireRunFactSchema.safeParse(report_.fact);
    if (!parsed.success) return 'a fact that does not parse';
    const fact = parsed.data;
    if (fact.kind === 'usage') {
      const why = usageRefusal(store, fact, caller.hostId, report_.bootId);
      if (why !== undefined) return why;
      const kept = usage.record(fact, remoteRunOwner(caller.hostId, report_.bootId));
      return kept === 'recorded' ? true : `usage ${kept}`;
    }
    return facts.apply(fact, { hostId: caller.hostId, bootId: report_.bootId });
  }

  /** Tell the facts of a turn that waits for the one before it, once all it began is undone. */
  function tellWaiting(report_: WireReport, caller: WireCaller, behind: string): void {
    const parsed = WireRunFactSchema.safeParse(report_.op === 'run.fact' ? report_.fact : null);
    if (!parsed.success) return;
    facts.waiting(parsed.data, { hostId: caller.hostId, bootId: report_.bootId }, behind);
  }

  /** Mark what an outside mark not written may be about; it goes again when that fails. */
  function settleMark(report_: WireReport, caller: WireCaller): boolean {
    if (report_.op !== 'records.put') return false;
    return settleUnreadMark(store, deps.marks, report_.record, caller.hostId);
  }

  /** Tell the facts of one refused, after its savepoint is undone: what they write of it stays. */
  function tellRefused(report_: WireReport, caller: WireCaller, why: string): void {
    if (report_.op !== 'run.fact') return;
    const parsed = WireRunFactSchema.safeParse(report_.fact);
    if (!parsed.success) return;
    facts.refused(parsed.data, { hostId: caller.hostId, bootId: report_.bootId }, why);
  }

  return {
    receive(report_, caller) {
      const { op, id, bootId } = report_;
      let made: number;
      try {
        made = decodeTime(id);
      } catch {
        settleMark(report_, caller);
        return dropped(caller, op, 'an id that is not a ULID');
      }
      const rename = isRunlessRename(report_);
      // A rename taken twice only gives its new id the same limits again, so it needs no receipt.
      if (made < now() - WIRE_RECEIPT_KEEP_MS && !rename) {
        settleMark(report_, caller);
        noteOld(caller.hostId);
        return dropped(caller, op, 'a report older than its receipt');
      }
      // An id from the future would outlive its receipt's sweep and read as fresh again, so it
      // is not taken now; nor is it answered as taken, or the computer would let it go (D18).
      if (made > now() + WIRE_REPORT_SKEW_MS) {
        noteAhead(caller.hostId, made);
        // An outside mark waits for no clock: settled twice, it only adds.
        if (settleMark(report_, caller)) return dropped(caller, op, 'a mark ahead of the clock');
        throw new WireReportAheadError();
      }
      const runId = op === 'run.fact' ? runIdOf(report_.fact) : runIdOf(report_.record);
      let why: string | undefined;
      let written = false;
      try {
        store.transaction(() => {
          const inserted = db
            .insert(wireReceipts)
            .values({
              hostId: caller.hostId,
              bootId,
              callId: id,
              op,
              runId,
              state: 'running',
              // The later of now and the id's own time: its receipt is never swept while the
              // same id could still be taken again (Security, on #5634).
              createdAt: Math.max(now(), made),
            })
            .onConflictDoNothing()
            .run();
          // A rename is taken again: part of it follows the first time's transaction, and can be lost.
          if (inserted.changes === 0 && !rename) return;
          const applied = attempt(report_, caller);
          why = applied === true ? undefined : applied;
          written = applied === true;
          if (why !== undefined && rename) {
            const { record } = report_ as RecordsPutCall;
            throw unwrittenRename(record, caller.hostId, deps.marks, why);
          }
          if (why !== undefined) {
            settleMark(report_, caller);
            tellRefused(report_, caller, why);
          }
          db.update(wireReceipts)
            .set({ state: 'done', outcome: applied === true ? 'applied' : 'dropped' })
            .where(
              and(
                eq(wireReceipts.hostId, caller.hostId),
                eq(wireReceipts.bootId, bootId),
                eq(wireReceipts.callId, id)
              )
            )
            .run();
        });
      } catch (error) {
        if (error instanceof EarlierRunLiveError) tellWaiting(report_, caller, error.behind);
        if (error instanceof RenameWaitsError) {
          logger.info('[runs] a renamed chat of another computer waits', {
            hostId: caller.hostId,
            why: error.why,
          });
          error.markOld?.();
        }
        throw error;
      }
      if (why !== undefined) dropped(caller, op, why);
      if (written && op === 'run.fact') deps.saved?.(WireRunFactSchema.parse(report_.fact));
    },

    sweep() {
      const at = now();
      const keptSince = new Date(at - WIRE_RECEIPT_KEEP_MS).toISOString();
      const toolCallsSince = new Date(at - TOOL_CALL_RECEIPT_KEEP_MS).toISOString();
      const settledBefore = (iso: string) =>
        sql`${wireReceipts.runId} IN (SELECT id FROM turn_runs WHERE settled_at IS NOT NULL AND settled_at < ${iso})`;
      // A report's row also waits out its own 7 days, so one made after its run settled is never
      // read as fresh once its receipt is gone. A tool call's goes 10 minutes after (W12's rule).
      const ownWeekOver = sql`${wireReceipts.createdAt} < ${at - WIRE_RECEIPT_KEEP_MS}`;
      // An ask a restart left waiting past the hold cap is kept as expired, never deleted, so a
      // repeat of its id is answered expired until the ceiling, never raised again.
      db.update(wireReceipts)
        .set({ state: 'done', outcome: 'answered', outcomeJson: outcomeJsonOf(ASK_EXPIRED) })
        .where(
          sql`${wireReceipts.op} = 'asks.raise' AND ${wireReceipts.state} = 'running'
              AND ${wireReceipts.createdAt} < ${at - WIRE_ASK_ABANDONED_MS}`
        )
        .run();
      const result = db
        .delete(wireReceipts)
        .where(
          sql`(${wireReceipts.state} = 'done' AND (
            (${wireReceipts.settlesAfter} IS NOT NULL AND ${wireReceipts.settlesAfter} < ${at})
            OR (${wireReceipts.op} = 'tools.call' AND ${settledBefore(toolCallsSince)})
            OR (${wireReceipts.op} <> 'tools.call' AND ${settledBefore(keptSince)} AND ${ownWeekOver})
            OR (${wireReceipts.runId} IS NULL AND ${wireReceipts.createdAt} < ${at - WIRE_RECEIPT_KEEP_MS})
            OR (${wireReceipts.runId} NOT IN (SELECT id FROM turn_runs)
                AND ${wireReceipts.createdAt} < ${at - WIRE_RECEIPT_KEEP_MS})
          ))
          OR ${wireReceipts.createdAt} < ${at - WIRE_RECEIPT_KEEP_MS - WIRE_REPORT_SKEW_MS}`
        )
        .run();
      return result.changes;
    },

    dropsOf: (hostId) => drops.get(hostId) ?? 0,
    dropped,
  };
}

/** The run a report names, read only to file its receipt; never trusted for a check. */
function runIdOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const runId = (body as { runId?: unknown }).runId;
  return typeof runId === 'string' && runId.length <= 64 ? runId : null;
}
