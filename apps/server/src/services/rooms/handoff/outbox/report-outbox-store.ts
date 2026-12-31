/** Completed-work reports share the hand-off outbox's database and the worker's lease. */
import { createHash } from 'node:crypto';
import { strictestOrigin } from '@dorkos/shared/turn-start-carries';
import {
  and,
  asc,
  lte,
  eq,
  inArray,
  agents,
  roomReportOutbox,
  sessionMetadata,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { SessionStartedByStore } from '../../../conversations/chat-origin/session-started-by-store.js';
import {
  reportStartedAtFromStore,
  reportTargetFromStore,
} from '../../../conversations/chat-messages/report-back/report-target.js';
import { epoch, payload, type ReportCarry, type SavedReport } from './report-payload.js';
import { reportSeatScope, type ReportSeatScope } from './report-seat-scope.js';
import { RoomSessionLedger } from '../../session-bindings/room-session-ledger.js';
import { OUTBOX_RETENTION_MS } from './outbox-retention.js';
import { joinCeilings } from '@dorkos/shared/merged-holds';
import { mergeMarks } from '../../../core/turn-power/turn-marks.js';
import { heldHere, outboxLeases, settleLease } from './outbox-leases.js';

export type { ReportCarry, SavedReport };
export type ReportOutboxRow = typeof roomReportOutbox.$inferSelect;
type State = ReportOutboxRow['state'];
const WAITING: State[] = ['collecting', 'deferred', 'ready'];
const KIND = 'report_to_parent';
/**
 * The longest a saved report may wait to be delivered (spec `turns-survive-restarts` §6.2).
 *
 * @internal Exported for testing.
 */
export const REPORT_NOT_AFTER_MS = 24 * 60 * 60_000;
const SCOPE_GONE = 'The original report scope or deadline is no longer valid.';
const MAY_HAVE_STARTED = 'Delivery may have started before the server stopped.';
const NOT_CARRIED_OUT = 'The report could not be delivered after the server restarted.';

/** What one report carries when it speaks for two. An origin nobody kept is `unknown`. */
function joined(a: ReportCarry, b: ReportCarry): ReportCarry {
  return {
    marks: mergeMarks(a.marks, b.marks),
    outsideWords: a.outsideWords || b.outsideWords,
    chainOrigin: strictestOrigin([a.chainOrigin ?? 'unknown', b.chainOrigin ?? 'unknown']),
    keyLimit: joinCeilings(a.keyLimit, b.keyLimit),
  };
}

/**
 * Which boot may carry a report out is the worker's lease on its effect (`outbox-leases.ts`): a
 * possibly started delivery whose boot died becomes an explicit terminal outcome, never a replay.
 */
export class ReportOutboxStore {
  private recovered = false;
  private readonly starts: SessionStartedByStore;
  constructor(private readonly db: Db) {
    this.starts = new SessionStartedByStore(db);
  }

  private epoch(sessionId: string) {
    const row = this.db
      .select()
      .from(sessionMetadata)
      .where(eq(sessionMetadata.sessionId, sessionId))
      .get();
    const agent = row?.agentPath
      ? this.db.select().from(agents).where(eq(agents.projectPath, row.agentPath)).get()
      : undefined;
    if (!agent || agent.status !== 'active' || !row?.runtime)
      throw new Error('The report agent is not current.');
    return epoch.parse({
      agentId: agent.id,
      createdAt: row?.createdAt,
      agentPath: row?.agentPath,
      runtime: row?.runtime,
    });
  }

  /** The seat a report reaches, checked against when its spin-off started (DOR-3753). */
  private seatScope(sourceSessionId: string, parentSessionId: string) {
    const startedAt = reportStartedAtFromStore(this.starts, sourceSessionId);
    return reportSeatScope(this.db, parentSessionId, startedAt);
  }

  /** The first-turn timer starts before launch binds a runtime; that failure is notice-only. */
  private sourceEpoch(sessionId: string, kind: SavedReport['kind']) {
    if (kind === 'startup') {
      const row = this.db
        .select({ runtime: sessionMetadata.runtime, agentPath: sessionMetadata.agentPath })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, sessionId))
        .get();
      if (!row || (row.runtime === null && row.agentPath === null)) return null;
    }
    return this.epoch(sessionId);
  }

  /** Synchronous, before any runtime probe, history read, settle or busy-seat await. */
  create(
    sourceSessionId: string,
    parentSessionId: string,
    input: Omit<SavedReport, 'version' | 'source' | 'parent' | 'seat' | 'attempt'>,
    key: string
  ): ReportOutboxRow {
    return this.db.transaction(
      () => {
        const source = this.sourceEpoch(sourceSessionId, input.kind);
        const parent = this.epoch(parentSessionId);
        if (
          reportTargetFromStore(this.starts, sourceSessionId)?.parentSessionId !== parentSessionId
        )
          throw new Error('The saved report has no current parent relation.');
        const id = createHash('sha256')
          .update(JSON.stringify([sourceSessionId, source, key]))
          .digest('hex');
        const prior = this.get(id);
        if (prior) return prior;
        const earlier = input.kind === 'turn' ? this.unsent(sourceSessionId) : [];
        let saved = payload.parse({
          ...input,
          version: 1,
          source,
          parent,
          seat: this.seatScope(sourceSessionId, parentSessionId),
          attempt: 0,
        });
        for (const row of earlier) {
          const old = this.decode(row);
          saved = {
            ...saved,
            ...joined(saved, old),
            earliestFrom: old.earliestFrom ?? old.window.from ?? saved.earliestFrom,
            since: Math.min(saved.since, old.since),
          };
          this.set(row.id, { state: 'superseded', settledAt: input.since });
          settleLease(KIND, row.id);
        }
        if (source !== null) outboxLeases()?.hold(KIND, id, input.since + REPORT_NOT_AFTER_MS);
        return this.db
          .insert(roomReportOutbox)
          .values({
            id,
            sourceSessionId,
            parentSessionId,
            payloadJson: JSON.stringify(saved),
            state: source === null ? 'declined' : 'collecting',
            ...(source === null
              ? {
                  settledAt: input.since,
                  noticeState: 'ready' as const,
                  terminalReason: 'The startup never established a bound source.',
                }
              : {}),
            enqueuedAt: input.since,
          })
          .returning()
          .get();
      },
      { behavior: 'immediate' }
    );
  }

  /**
   * A chat's saved reports that have no message yet, oldest first.
   *
   * @param sourceSessionId - The chat.
   */
  unsent(sourceSessionId: string): ReportOutboxRow[] {
    return this.db
      .select()
      .from(roomReportOutbox)
      .where(
        and(
          eq(roomReportOutbox.sourceSessionId, sourceSessionId),
          inArray(roomReportOutbox.state, ['collecting', 'deferred'])
        )
      )
      .orderBy(asc(roomReportOutbox.enqueuedAt), asc(roomReportOutbox.id))
      .all();
  }

  /**
   * End a chat's waits on the person that have not gone, because one report now speaks for them.
   *
   * @param sourceSessionId - The chat.
   * @param now - Epoch ms.
   * @param into - The report that does, when it is one of them: it carries what they carried.
   * @returns What they carried, for a report not saved yet.
   */
  dropWaits(sourceSessionId: string, now: number, into?: string): ReportCarry {
    return this.db.transaction(
      () => {
        let carry: ReportCarry = { marks: {}, outsideWords: false, chainOrigin: 'team' };
        for (const row of this.unsent(sourceSessionId)) {
          const saved = this.decode(row);
          if (row.id === into || saved.kind !== 'waiting') continue;
          carry = joined(carry, saved);
          this.set(row.id, { state: 'superseded', settledAt: now });
          settleLease(KIND, row.id);
        }
        if (into !== undefined) this.carryMore(into, carry);
        return carry;
      },
      { behavior: 'immediate' }
    );
  }

  /**
   * End one wait that has not gone, because a newer try for the same card takes it over.
   *
   * @param id - The waiting report.
   * @param now - Epoch ms.
   */
  dropWait(id: string, now: number): void {
    this.db.transaction(
      () => {
        this.set(id, { state: 'superseded', settledAt: now });
        settleLease(KIND, id);
      },
      { behavior: 'immediate' }
    );
  }

  /** Canonical native renames keep the same journal identity and original marks. */
  rekeyWithin(tx: DbTransaction, fromId: string, toId: string): void {
    tx.update(roomReportOutbox)
      .set({ sourceSessionId: toId })
      .where(eq(roomReportOutbox.sourceSessionId, fromId))
      .run();
    tx.update(roomReportOutbox)
      .set({ parentSessionId: toId })
      .where(eq(roomReportOutbox.parentSessionId, fromId))
      .run();
  }

  get(id: string): ReportOutboxRow | undefined {
    return this.db.select().from(roomReportOutbox).where(eq(roomReportOutbox.id, id)).get();
  }
  decode(row: ReportOutboxRow): SavedReport {
    return payload.parse(JSON.parse(row.payloadJson));
  }
  private set(id: string, patch: Partial<Omit<ReportOutboxRow, 'id'>>) {
    return this.db.update(roomReportOutbox).set(patch).where(eq(roomReportOutbox.id, id)).run();
  }

  /** The source epoch and server-recorded parent chain must still identify this exact report. */
  valid(row: ReportOutboxRow): boolean {
    try {
      const saved = this.decode(row);
      if (saved.source === null) return false;
      if (JSON.stringify(this.epoch(row.sourceSessionId)) !== JSON.stringify(saved.source))
        return false;
      const parent = reportTargetFromStore(this.starts, row.sourceSessionId)?.parentSessionId;
      if (!parent) return false;
      this.epoch(parent);
      if (
        saved.seat === 'unavailable' ||
        JSON.stringify(this.seatScope(row.sourceSessionId, parent)) !== JSON.stringify(saved.seat)
      )
        return false;
      // A verified account carry may change the parent ID; replacement of an unchanged ID may not.
      return (
        parent !== row.parentSessionId ||
        JSON.stringify(this.epoch(parent)) === JSON.stringify(saved.parent)
      );
    } catch {
      return false;
    }
  }

  /**
   * Put a waiting report where it belongs now, when that changed in one of the two ways that may
   * change it: its seat is gone, or it was saved before its chat's account moves were followed and
   * they lead to a seat (DOR-5677). Any other change of scope still fails {@link valid}: a chat
   * that has since become a room's seat itself never takes what was saved for the chat.
   *
   * A seat is gone when the agent left the room or the room was removed while the report waited
   * (DOR-3753). The report then goes to the chat that started its spin-off as a chat message, as a
   * live report, or one saved after the leave, does.
   *
   * @param row - A waiting report.
   * @returns The report as saved now, or null when nothing changed.
   */
  followSeat(row: ReportOutboxRow): SavedReport | null {
    try {
      const saved = this.decode(row);
      if (saved.seat === 'unavailable') return null;
      const parent = reportTargetFromStore(this.starts, row.sourceSessionId)?.parentSessionId;
      if (parent !== row.parentSessionId) return null;
      const seat = this.seatScope(row.sourceSessionId, parent);
      const changed = saved.seat === null ? this.linkedOnly(row, seat) : seat === null;
      if (!changed) return null;
      const followed = { ...saved, seat };
      return this.update(row.id, row.state === 'deferred' ? 'deferred' : 'ready', followed)
        ? followed
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Whether `seat` was found through the chat's account moves alone, not held or recorded here, and
   * was a seat already when the report was saved: what was saved for a private chat stays private
   * when a room takes that chat on later.
   */
  private linkedOnly(row: ReportOutboxRow, seat: ReportSeatScope): boolean {
    if (seat === null || seat === 'unavailable') return false;
    const ledger = new RoomSessionLedger(this.db);
    const parent = row.parentSessionId;
    if (ledger.bindingForSession(parent) || ledger.seatMovedFrom(parent)) return false;
    const madeAt = ledger.seatMadeAt(seat.roomId, seat.authorId);
    return madeAt !== undefined && madeAt <= row.enqueuedAt;
  }

  update(
    id: string,
    state: 'collecting' | 'deferred' | 'ready',
    saved: SavedReport,
    deadline?: number
  ): boolean {
    return this.db.transaction(
      () =>
        heldHere(KIND, id) &&
        this.db
          .update(roomReportOutbox)
          .set({
            state,
            payloadJson: JSON.stringify(payload.parse(saved)),
            ...(deadline !== undefined ? { waitDeadlineAt: deadline } : {}),
          })
          .where(and(eq(roomReportOutbox.id, id), inArray(roomReportOutbox.state, WAITING)))
          .run().changes === 1
    );
  }

  /**
   * Add to what a report still waiting carries, never taking anything away. Any other state is past
   * waiting: its words are saved with their own marks.
   *
   * @param id - The waiting report.
   * @param more - What it now carries too.
   */
  carryMore(id: string, more: ReportCarry): void {
    const row = this.get(id);
    if (row?.state !== 'collecting' && row?.state !== 'deferred') return;
    const saved = this.decode(row);
    this.update(id, row.state, { ...saved, ...joined(saved, more) });
  }

  /** Whether {@link claim} would take it now. Changes nothing. */
  claimable(id: string, now: number): boolean {
    const row = this.get(id);
    return (
      row?.state === 'ready' &&
      heldHere(KIND, id) &&
      (row.waitDeadlineAt === null || now < row.waitDeadlineAt) &&
      this.valid(row)
    );
  }

  /** Seat callers claim at beforeRun, after placement; private sends claim before their first effect. */
  claim(id: string, now: number, state: 'running' | 'dispatching'): boolean {
    return this.db.transaction(
      () => {
        const row = this.get(id);
        if (!row || !heldHere(KIND, id) || row.state !== 'ready') return false;
        if (!this.valid(row) || (row.waitDeadlineAt !== null && now >= row.waitDeadlineAt)) {
          this.finish(id, 'declined', now, SCOPE_GONE);
          return false;
        }
        // Claimed: from here its effect runs at most once (§6.2).
        const leases = outboxLeases();
        if (leases && !leases.claim(KIND, id)) return false;
        return (
          this.db
            .update(roomReportOutbox)
            .set({ state })
            .where(and(eq(roomReportOutbox.id, id), eq(roomReportOutbox.state, 'ready')))
            .run().changes === 1
        );
      },
      { behavior: 'immediate' }
    );
  }

  /**
   * Hand a waiting report to the outbox worker, due at `at`: its next look, or its next try. The
   * worker hands it back then (`report_to_parent`). False on a host without the run record.
   */
  later(id: string, at: number): boolean {
    return outboxLeases()?.later(KIND, id, at) ?? false;
  }

  /** Shutdown: hand this boot's waiting reports to the next boot at once (`OutboxLeases.letGo`). */
  letGo(): void {
    outboxLeases()?.letGo(KIND);
  }

  /** Whether this boot may carry the report out. */
  holds(id: string): boolean {
    return heldHere(KIND, id);
  }

  /** A busy runtime's retry under the worker that claimed it: still this boot's, running, valid. */
  holdsRunning(id: string): boolean {
    const row = this.get(id);
    return row?.state === 'running' && heldHere(KIND, id) && this.valid(row);
  }

  /** Whether an interrupted delivery was cut off after it may have begun, so it may have arrived. */
  mayHaveArrived(row: ReportOutboxRow): boolean {
    return row.state === 'interrupted' && row.terminalReason === MAY_HAVE_STARTED;
  }

  finish(
    id: string,
    state: 'delivered' | 'declined' | 'interrupted',
    now: number,
    reason?: string
  ): void {
    this.db.transaction(() => {
      if (!heldHere(KIND, id)) return;
      const changed = this.db
        .update(roomReportOutbox)
        .set({
          state,
          settledAt: now,
          terminalReason: reason ?? null,
          noticeState: state === 'delivered' ? 'none' : 'ready',
        })
        .where(
          and(
            eq(roomReportOutbox.id, id),
            inArray(roomReportOutbox.state, [...WAITING, 'dispatching', 'running'])
          )
        )
        .run().changes;
      if (changed > 0) settleLease(KIND, id);
    });
  }

  /**
   * A row whose boot is gone, by the one rule (spec `turns-survive-restarts` §7.3 step 6), each
   * with its notice: a claimed delivery is `interrupted` (it may have started); a waiting one past
   * its deadline is `declined`. An open row whose effect already ended (`orphaned`: nothing will
   * carry it out) ends by its own state: `interrupted` when it was claimed, `declined` when it never
   * started, so its notice never says a delivery that never began may have. Whoever holds it; the
   * worker and recovery call this as the row's effect ends, inside that write.
   *
   * @param id - The row.
   * @param how - Which end.
   * @param now - Epoch ms.
   */
  endGone(id: string, how: 'interrupted' | 'expired' | 'orphaned', now: number): void {
    const end = (from: State[], state: 'interrupted' | 'declined', terminalReason: string) =>
      this.db
        .update(roomReportOutbox)
        .set({ state, terminalReason, settledAt: now, noticeState: 'ready' })
        .where(and(eq(roomReportOutbox.id, id), inArray(roomReportOutbox.state, from)))
        .run().changes;
    let changed = 0;
    if (how !== 'expired')
      changed += end(['dispatching', 'running'], 'interrupted', MAY_HAVE_STARTED);
    if (how === 'expired') changed += end(WAITING, 'declined', SCOPE_GONE);
    if (how === 'orphaned') changed += end(WAITING, 'declined', NOT_CARRIED_OUT);
    if (changed > 0) settleLease(KIND, id);
  }

  /**
   * Settle the rows no boot will carry out by the one rule, and hold the waiting ones that survive,
   * for this boot to deliver: rows with no effect (written before the lease, or by a unit test's
   * host), and open rows whose effect already ended, which end by {@link endGone}. Once per store.
   */
  recover(now: number): ReportOutboxRow[] {
    if (this.recovered) return [];
    const leases = outboxLeases();
    const recovered = this.db.transaction(
      () => {
        const rows = this.db
          .select()
          .from(roomReportOutbox)
          .where(inArray(roomReportOutbox.state, [...WAITING, 'dispatching', 'running']))
          .orderBy(asc(roomReportOutbox.enqueuedAt), asc(roomReportOutbox.id))
          .all()
          .filter((row) => leases?.effectOf(KIND, row.id) !== 'open');
        const ready: ReportOutboxRow[] = [];
        for (const row of rows) {
          // Its effect ended, so nothing will carry it out: it ends now, with its notice.
          if (leases?.effectOf(KIND, row.id) === 'ended') {
            this.endGone(row.id, 'orphaned', now);
            continue;
          }
          if (!WAITING.includes(row.state)) {
            this.endGone(row.id, 'interrupted', now);
            continue;
          }
          leases?.hold(KIND, row.id, row.enqueuedAt + REPORT_NOT_AFTER_MS);
          // Its seat went, or was found, while the server was down (DOR-3753, DOR-5677).
          const current = this.followSeat(row) ? (this.get(row.id) ?? row) : row;
          if (!this.valid(current)) {
            this.set(row.id, {
              state: 'quarantined',
              settledAt: now,
              noticeState: 'ready',
              terminalReason: 'Stored report scope could not be verified.',
            });
            settleLease(KIND, row.id);
          } else ready.push(current);
        }
        return ready;
      },
      { behavior: 'immediate' }
    );
    this.recovered = true;
    return recovered;
  }

  /** Never prune replayable work or a terminal notice still waiting for acknowledgement. */
  pruneSettled(now: number): void {
    this.db
      .delete(roomReportOutbox)
      .where(
        and(
          inArray(roomReportOutbox.state, [
            'delivered',
            'declined',
            'interrupted',
            'quarantined',
            'superseded',
          ]),
          inArray(roomReportOutbox.noticeState, ['none', 'accepted']),
          lte(roomReportOutbox.settledAt, now - OUTBOX_RETENTION_MS)
        )
      )
      .run();
  }

  notices(): ReportOutboxRow[] {
    return this.db
      .select()
      .from(roomReportOutbox)
      .where(eq(roomReportOutbox.noticeState, 'ready'))
      .all();
  }
  /** The fixed report notification emitter calls this in its actual insert transaction. */
  acceptNoticeWithin(tx: DbTransaction, id: string): void {
    const changed = tx
      .update(roomReportOutbox)
      .set({ noticeState: 'accepted' })
      .where(and(eq(roomReportOutbox.id, id), eq(roomReportOutbox.noticeState, 'ready')))
      .run().changes;
    if (changed !== 1) throw new Error('The report notice no longer owns its acknowledgement.');
  }
  acceptNotice(id: string): void {
    this.db
      .update(roomReportOutbox)
      .set({ noticeState: 'accepted' })
      .where(and(eq(roomReportOutbox.id, id), eq(roomReportOutbox.noticeState, 'ready')))
      .run();
  }
}
