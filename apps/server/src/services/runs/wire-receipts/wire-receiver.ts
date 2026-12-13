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
 *   receipts are kept, or more than {@link WIRE_REPORT_SKEW_MS} ahead of the
 *   home's clock, is dropped without a receipt, so one sent again after its
 *   receipt was swept is never written twice (architect's S1).
 * - **Run facts** count only for a run that boot owns (`remote-owner.ts`). A
 *   `started` fact, and an `accepted` one that joins another run, wait for the
 *   step that starts turns on another computer (W15); until then each is refused.
 *
 * Only this module and W12's tool calls write `wire_receipts`.
 *
 * @module services/runs/wire-receipts/wire-receiver
 */
import { and, eq, sql, wireReceipts, type Db, type WireReceiptOp } from '@dorkos/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { RunFact, TurnUsageStore } from '@dorkos/shared/turn-port';
import type { RecordsPutCall, RunFactCall } from '@dorkos/shared/wire/records';
import { WireRunFactSchema } from '@dorkos/shared/wire/turns';
import { decodeTime } from 'ulidx';
import { logger } from '../../../lib/logger.js';
import { RecordWriterNotReadyError, type RecordWriters } from '../records/index.js';
import { mintComputerRecordFrom } from '../records/from.js';
import { isOwnedBy, remoteRunOwner } from './remote-owner.js';
import type { RunStore } from '../run-store.js';

/** How long a receipt is kept: 7 days after its run settles, or after it was made. */
const WIRE_RECEIPT_KEEP_MS = 7 * 24 * 60 * 60 * 1_000;

/** How long a tool call's receipt is kept after its run settles (W12). */
const TOOL_CALL_RECEIPT_KEEP_MS = 10 * 60 * 1_000;

/**
 * When an ask's receipt still `running` was left by a restart: no card waits
 * longer than the hold cap and its grace, so past this one never will.
 */
export const WIRE_ASK_ABANDONED_MS = 11 * 60 * 1_000;

/** How far ahead of the home's clock a report's id may be; one further ahead is dropped. */
const WIRE_REPORT_SKEW_MS = 5 * 60 * 1_000;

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
  /** The run facts sink's own apply step, for every fact but `usage`. */
  report: (fact: RunFact) => void;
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
   * @throws Only when the store could not be written; the computer sends it again.
   */
  receive(report: WireReport, caller: WireCaller): void;
  /**
   * Delete the receipts whose time is up. A `running` row is never deleted, but an ask's left by a restart goes past the hold cap.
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

/** Why a run fact may not be written, or `undefined` when it may. */
function factRefusal(
  store: RunStore,
  fact: RunFact,
  hostId: string,
  bootId: string
): string | undefined {
  if (fact.kind === 'bound') return 'a bound fact';
  if (fact.kind === 'started') return 'a start, before turns run on another computer';
  // A join supersedes another run, which only the step that queues remote runs may decide (W15).
  if (fact.kind === 'accepted' && fact.joinedRunId !== undefined) return 'a join of another run';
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
  const { db, store, writers, report, usage } = deps;
  const now = deps.now ?? Date.now;
  const drops = new Map<string, number>();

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
   * receipt included, and the computer sends the report again.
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
      if (error instanceof RecordWriterNotReadyError) throw error;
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
    const why = factRefusal(store, fact, caller.hostId, report_.bootId);
    if (why !== undefined) return why;
    if (fact.kind === 'usage') {
      const kept = usage.record(fact, remoteRunOwner(caller.hostId, report_.bootId));
      return kept === 'recorded' ? true : `usage ${kept}`;
    }
    report(fact);
    return true;
  }

  return {
    receive(report_, caller) {
      const { op, id, bootId } = report_;
      let made: number;
      try {
        made = decodeTime(id);
      } catch {
        return dropped(caller, op, 'an id that is not a ULID');
      }
      if (made < now() - WIRE_RECEIPT_KEEP_MS)
        return dropped(caller, op, 'a report older than its receipt');
      // An id from the future would outlive its receipt's sweep and read as fresh again.
      if (made > now() + WIRE_REPORT_SKEW_MS)
        return dropped(caller, op, 'a report from the future');
      const runId = op === 'run.fact' ? runIdOf(report_.fact) : runIdOf(report_.record);
      let why: string | undefined;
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
        if (inserted.changes === 0) return;
        const applied = attempt(report_, caller);
        why = applied === true ? undefined : applied;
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
      if (why !== undefined) dropped(caller, op, why);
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
          OR (${wireReceipts.op} = 'asks.raise' AND ${wireReceipts.state} = 'running'
              AND ${wireReceipts.createdAt} < ${at - WIRE_ASK_ABANDONED_MS})`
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
