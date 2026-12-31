/**
 * A spin-off's report, delivered to the room seat that started it (DOR-3488).
 *
 * **Why this exists.** A spin-off reports back on its own when one of its turns ends (spec
 * `spin-off-chats` §5), as a `chat_send` into the chat that started it. A room seat (the session
 * a room keeps for one agent, DOR-3397) took no chat messages when this was written: an agent
 * speaks in a room with `post_to_room`, and a chat message into a seat would start a turn the
 * room never asked for and could not see. So every report to a seat was refused, the seat never
 * woke, and a lead who started work from #dorkos stalled until somebody read the spin-off by hand.
 * A seat now takes a `chat_send` as a private aside (DOR-4472), but that path leaves a note in
 * the room and is refused in a bridged room, so a report still comes here, which does neither.
 *
 * **A report is a turn in the seat, never a post in the room.** It runs through the same aside a
 * hand-off does: the seat's own session, under every bound a room turn has (one session per room,
 * one working tree per agent, the room's turn budget), its room context marked `aside` so it
 * names no message to answer. The report is fenced as data, and the seat decides what happens
 * next: take a short step, read more with `chat_read`, message the agent who must act with
 * `chat_send`, or post with `post_to_room` only for one of the three project updates a room
 * hears (started, blocked on a person, shipped) or to answer a question (DOR-4469). Posting the
 * report into the room on the seat's behalf was the other option; it was not taken, because most
 * reports are working notes the room has no use for, and agents in shared rooms are meant to be
 * mostly quiet (`meta/agent-etiquette.md` E33).
 *
 * **Idle, busy, or mid-turn.** An idle seat takes the report at once. A busy seat, including one
 * whose own room turn started the spin-off, waits for that turn to end and then takes it, as a
 * queued chat message would; the wait is bounded by {@link SEAT_REPORT_WAIT_MAX_MS}. Reports
 * waiting for one seat when it comes free arrive together, in one turn, in the order they came
 * (DOR-5677), as queued chat messages do. A turn takes only as many as fit in one prompt, and one
 * that carries a teammate's mark has a turn of its own.
 *
 * Report-back saves the report in the hand-off outbox before handing it in. A busy report remains
 * replayable until the final beforeRun claim. Started work is never replayed after a restart.
 *
 * @module server/services/rooms/handoff/seat-report
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { joinCeilings } from '@dorkos/shared/merged-holds';
import {
  joinSeatCarry,
  strictestOrigin,
  type ChainOrigin,
} from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../lib/logger.js';
import type { TurnMarks } from '../../core/turn-power/turn-marks.js';
import { agentKey } from '../room-claims.js';
import type { AsideCarry, AsideResult } from '../room-trigger/aside.js';
import { roomStartAnchor } from '../room-trigger/room-start-anchor.js';
import type { OlderSeatReader } from '../../core/turn-power/chain-origin/saved-origins.js';
import { olderSeatReaderOver } from '../limits/context-entries.js';
import type { RoomCore } from '../service/room-core.js';
import { carryFrom, originHandedOn, withRoomMarks } from './seat-carry.js';
import { spinOffPredatesMove } from './outbox/report-seat-scope.js';
import { SEAT_MESSAGE_BATCH_MAX } from './seat-message-prompt.js';
import { seatReportPrompt } from './reports/seat-report-prompt.js';

/** The longest a report waits for a busy seat before it gives up. */
export const SEAT_REPORT_WAIT_MAX_MS = 60 * 60_000;

/** How often a waiting report looks again even when no turn ended. */
const SEAT_REPORT_RECHECK_MS = 30_000;

/** One report on its way to a seat. */
export interface SeatReport {
  /** The outbox's final effect claim and original wait deadline, set only by server report-back. */
  beforeRun?: () => boolean;
  /** Whether {@link beforeRun} would claim it now. Asked of every report before any is claimed. */
  stillReady?: () => boolean;
  waitDeadlineAt?: number;
  outsideWords?: boolean;
  /** The spin-off that sent it. */
  fromSessionId: string;
  /** The spin-off's agent home (the seat's own agent). */
  fromAgentPath: string;
  /** The spin-off's title, when known. */
  fromTitle: string | null;
  /** The report, as `composeReport` wrote it. */
  text: string;
  /** The marks of the turn it speaks for, read when that turn ended (DOR-3720). */
  marks?: TurnMarks;
  /** Who started that turn's chain, as saved when it ended; absent reads as `unknown`. */
  chainOrigin?: ChainOrigin;
  /** The API key's limit on that turn, when a key's work was behind it. */
  keyLimit?: TurnPermissionCeiling;
  /**
   * When the spin-off was first started (epoch ms), from the server's start record. A seat that
   * moved takes a report only from a spin-off started at or before the move (DOR-3753); with no
   * start, it takes none.
   */
  startedAt?: number;
}

/** The room and agent a seat answers for. */
export interface SeatOf {
  /** The room. */
  roomId: string;
  /** The agent whose seat it is. */
  authorId: string;
}

/** A seat a session answers for, with when the seat moved off it when it is a former one. */
interface ResolvedSeat {
  seat: SeatOf;
  movedAt?: number;
}

/** One report waiting for its seat. */
interface WaitingReport {
  report: SeatReport;
  /** When it gives up (epoch ms). */
  deadline: number;
  /** When the agent joined the room, as it was when the report came: a later stay is another seat. */
  joinedAt: string | undefined;
  settle: (ran: boolean) => void;
}

/** What came of trying one turn for a batch. */
interface TriedTurn {
  result: AsideResult | null;
  dropped: WaitingReport[];
  regroup: boolean;
  admitted: boolean;
}

/** What one report's spin-off carries into the seat. */
function carryOf(report: SeatReport): AsideCarry {
  const carried = carryFrom(report.fromSessionId, report.fromAgentPath, report.marks);
  const permissionCeiling = joinCeilings(carried.permissionCeiling, report.keyLimit);
  return {
    ...carried,
    ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    ...(report.outsideWords ? { outsideWords: true as const } : {}),
  };
}

/**
 * The waiting reports the next turn takes: from the front, as many as fit one prompt. One with a
 * teammate's mark goes alone, since that teammate's own limit can refuse its whole turn.
 */
function nextBatch(queue: readonly WaitingReport[]): WaitingReport[] {
  const batch: WaitingReport[] = [];
  for (const item of queue) {
    const alone = carryOf(item.report).teammate === true;
    if (batch.length > 0) {
      const together = [...batch, item].map(({ report }) => report);
      if (alone || seatReportPrompt(together).length > SEAT_MESSAGE_BATCH_MAX) break;
    }
    batch.push(item);
    if (alone) break;
  }
  return batch;
}

/** The seat, when work started at `at` is its own: always for one held now (DOR-3753). */
function seatAt(resolved: ResolvedSeat | null, at: number | undefined): SeatOf | null {
  if (resolved === null) return null;
  const { seat, movedAt } = resolved;
  return movedAt === undefined || spinOffPredatesMove(at, movedAt) ? seat : null;
}

/** Spin-off reports into room seats, for one room service. */
export class RoomSeatReports {
  private stopped = false;
  /** Stop owned waits without changing the durable report state. */
  stop(): void {
    this.stopped = true;
  }
  /** Each seat's waiting reports, oldest first, while there are any. */
  private readonly queues = new Map<string, WaitingReport[]>();
  /** Every report not yet settled, for {@link RoomSeatReports.idle}. */
  private readonly pending = new Set<Promise<boolean>>();

  /**
   * Build it for one room service.
   *
   * @param core - The room service's shared state.
   */
  constructor(private readonly core: RoomCore) {}

  /** How a seat older than its chat's origin record is settled, over this room service's stores. */
  olderSeatReader(): OlderSeatReader {
    return olderSeatReaderOver(this.core.triggers.deps);
  }

  /**
   * The room and agent `sessionId` is the seat of, or null when it is no room's seat: the session
   * the room keeps for that agent, the one a live turn there runs on, or one that held the seat
   * before it moved to another session (DOR-3720), also when only the chat's account moves say
   * where it went (DOR-5677). A session the seat moved off answers here, but
   * {@link RoomSeatReports.deliver} takes a report through it only from a spin-off started at or
   * before the move (DOR-3753), and it holds no seat now ({@link RoomSeatReports.holdsSeat}).
   *
   * @param sessionId - The chat.
   */
  seatOf(sessionId: string): SeatOf | null {
    return this.resolveReportSeat(sessionId)?.seat ?? null;
  }

  /**
   * Whether `sessionId` is a room's seat now: the session the room keeps for the agent, or the
   * one a live turn there runs on. Not a session the seat moved off: a spin-off started from that
   * chat now is started after the move, so its reports go to that chat as chat messages and never
   * reach the seat (DOR-3753).
   *
   * @param sessionId - The chat.
   */
  holdsSeat(sessionId: string): boolean {
    const resolved = this.resolveSeat(sessionId);
    return resolved !== null && resolved.movedAt === undefined;
  }

  /**
   * The seat `sessionId` spoke for at `at` (epoch ms): the seat it holds now, or one it held
   * before the seat moved, when `at` is at or before the move (DOR-3753). Null otherwise, and for
   * a former seat when `at` is unknown. What a schedule's notice asks.
   *
   * @param sessionId - The chat.
   * @param at - When the work it speaks for started, or undefined when unknown.
   */
  seatAsOf(sessionId: string, at: number | undefined): SeatOf | null {
    return seatAt(this.resolveSeat(sessionId), at);
  }

  /** The seat `sessionId` holds now, or held before a recorded move, with when it moved. */
  private resolveSeat(sessionId: string): ResolvedSeat | null {
    return (
      this.currentSeat(sessionId) ??
      this.standing(this.core.store.sessionLedger.seatMovedFrom(sessionId))
    );
  }

  /** {@link resolveSeat} for a spin-off's report, which follows the chat's account moves too. */
  private resolveReportSeat(sessionId: string): ResolvedSeat | null {
    return (
      this.currentSeat(sessionId) ??
      this.standing(this.core.store.sessionLedger.reportSeatMovedFrom(sessionId))
    );
  }

  /** The seat `sessionId` holds now, by the room's own record or by a live turn. */
  private currentSeat(sessionId: string): ResolvedSeat | null {
    const binding = this.core.store.sessionLedger.bindingForSession(sessionId);
    if (binding) return { seat: { roomId: binding.roomId, authorId: binding.authorId } };
    const claim = [...this.core.triggers.claimed.values()].find((c) => c.sessionId === sessionId);
    return claim ? { seat: { roomId: claim.roomId, authorId: claim.authorId } } : null;
  }

  /**
   * A seat a session held before it moved, while that seat still stands: the room is live and
   * the agent has been in it since the move. One that left and came back holds a new seat, and
   * this session never held it. The agent's turn runs on the seat's session as it is now, so
   * however many moves came after, one row answers and nothing is walked.
   */
  private standing(moved: (SeatOf & { movedAt: number }) | undefined): ResolvedSeat | null {
    if (!moved) return null;
    const { movedAt, ...seat } = moved;
    const room = this.core.store.getRoom(seat.roomId);
    if (room === null || room.archived) return null;
    const member = this.core.store.getMember(seat.roomId, seat.authorId);
    return member !== null && Date.parse(member.joinedAt) <= movedAt ? { seat, movedAt } : null;
  }

  /**
   * Deliver a spin-off's report to the seat that started it, as a turn there.
   *
   * Returns at once; the turn runs when the seat is free, with whatever else waits for it. False
   * when `seatSessionId` is no room's seat, the spin-off runs as a different agent, or `seatSessionId` held the seat before it moved
   * and the spin-off was not started by then, so the caller can try another way.
   *
   * @param seatSessionId - The seat the spin-off reports to.
   * @param report - The report.
   * @param onSettled - Told once whether the seat's turn ran. Not called when this returns false.
   */
  deliver(seatSessionId: string, report: SeatReport, onSettled?: (ran: boolean) => void): boolean {
    if (this.stopped) return false;
    // A former seat speaks only for spin-offs it started while it held the seat (DOR-3753).
    const seat = seatAt(this.resolveReportSeat(seatSessionId), report.startedAt);
    if (seat === null) return false;
    // A seat starts spin-offs as its own agent; a report from any other agent is not one.
    if (this.core.authors.getById(seat.authorId)?.naturalKey !== report.fromAgentPath) return false;
    const key = agentKey(seat.roomId, seat.authorId);
    const joinedAt = this.core.store.getMember(seat.roomId, seat.authorId)?.joinedAt;
    let settle!: (ran: boolean) => void;
    const settled = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    this.pending.add(settled);
    void settled.then((ran) => {
      this.pending.delete(settled);
      onSettled?.(ran);
    });
    const item: WaitingReport = {
      report,
      deadline: report.waitDeadlineAt ?? Date.now() + SEAT_REPORT_WAIT_MAX_MS,
      joinedAt,
      settle,
    };
    const queue = this.queues.get(key);
    if (queue) queue.push(item);
    else {
      const fresh = [item];
      this.queues.set(key, fresh);
      void Promise.resolve()
        .then(() => this.drain(key, seat, fresh))
        .catch((err: unknown) => {
          // Let the seat go, or every later report would join a queue nobody runs.
          this.queues.delete(key);
          this.logThrown(seat, err);
          for (const left of fresh.splice(0)) left.settle(false);
        });
    }
    return true;
  }

  /** Resolve once every report has settled. For tests. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  /** Run a seat's waiting reports, a batch a turn, until none is left. */
  private async drain(key: string, seat: SeatOf, queue: WaitingReport[]): Promise<void> {
    const end = (items: readonly WaitingReport[], ran: boolean): void => {
      for (const item of items) {
        queue.splice(queue.indexOf(item), 1);
        item.settle(ran);
      }
    };
    while (queue.length > 0) {
      const now = Date.now();
      const over = queue.filter((item) => this.stopped || now >= item.deadline);
      if (over.length > 0) {
        this.logMissed(seat, over.length, null);
        end(over, false);
        continue;
      }
      // Chosen anew on every try, so what came while the seat was busy joins.
      const batch = nextBatch(queue);
      const tried = await this.turn(seat, batch);
      if (tried.regroup) continue;
      if (tried.dropped.length > 0) {
        // Nothing ran. The rest go again at once, with only their own words and marks.
        this.logMissed(seat, tried.dropped.length, tried.result);
        end(tried.dropped, false);
      } else if (tried.result?.outcome === 'busy') {
        const left = Math.min(...queue.map((item) => item.deadline)) - Date.now();
        if (left > 0) await this.core.triggers.nextRelease(Math.min(SEAT_REPORT_RECHECK_MS, left));
      } else {
        const { result } = tried;
        // A turn that failed before its reports were claimed read none of them.
        const ran =
          result !== null &&
          result.outcome !== 'refused' &&
          (tried.admitted || result.outcome !== 'failed');
        if (!ran) this.logMissed(seat, batch.length, tried.result);
        end(batch, ran);
      }
    }
    this.queues.delete(key);
  }

  /**
   * Try one turn for `batch`. `dropped` names the reports that may not go any more, found at the
   * last step before the turn: then no turn ran. `regroup` is a batch to choose again, and
   * `admitted` one that was claimed whole. A null result is no room, or a turn that threw.
   */
  private async turn(seat: SeatOf, batch: readonly WaitingReport[]): Promise<TriedTurn> {
    const tried: TriedTurn = { result: null, dropped: [], regroup: false, admitted: false };
    try {
      const room = this.core.store.getRoom(seat.roomId);
      if (room === null || room.archived) return tried;
      // A room nobody has posted in yet still hears the report: the turn is about its start.
      const [latest] = this.core.store.listEntries(seat.roomId, { limit: 1 });
      const reports = batch.map((item) => item.report);
      tried.result = await this.core.triggers.askAside({
        room,
        entry: latest ?? roomStartAnchor(room, seat.authorId),
        authorId: seat.authorId,
        prompt: seatReportPrompt(reports),
        fromChats: reports.map((report) => report.fromSessionId),
        // Handled the way a hand-off's words are.
        untrustedText: true,
        // Read at launch, so the turn carries what every report in it carries by then.
        prepareCarry: () =>
          withRoomMarks(
            this.core,
            seat.authorId,
            {
              ...joinSeatCarry(...reports.map(carryOf)),
              // One turn speaks for all of them, so the strictest start is its own.
              chainOrigin: strictestOrigin(
                reports.map((r) => originHandedOn(r.chainOrigin, r.fromAgentPath))
              ),
            },
            room,
            latest
          ),
        beforeRun: () => {
          const currentRoom = this.core.store.getRoom(seat.roomId);
          if (this.stopped || currentRoom === null || currentRoom.archived) return false;
          // One of them took a teammate's mark while the turn was being placed: it goes alone.
          tried.regroup = batch.length > 1 && reports.some((r) => carryOf(r).teammate);
          if (tried.regroup) return false;
          // Asked before any claim: a claimed report that then has no turn is never sent again.
          const turnsLeft = this.core.triggers.deps.budget.remaining(seat.roomId);
          if (turnsLeft.room === 0 || turnsLeft.global === 0) return false;
          // All or none: every report is asked before the first is claimed.
          const refused = (ask: (item: WaitingReport) => boolean): WaitingReport[] =>
            batch.filter((item) => !this.answers(seat, () => ask(item)));
          tried.dropped = refused((item) => this.mayGo(seat, item));
          if (tried.dropped.length === 0)
            tried.dropped = refused(({ report }) => report.beforeRun?.() ?? true);
          tried.admitted = tried.dropped.length === 0;
          return tried.admitted;
        },
      });
    } catch (err) {
      this.logThrown(seat, err);
    }
    return tried;
  }

  /** What one report's check says; one that throws is a no for that report alone. */
  private answers(seat: SeatOf, ask: () => boolean): boolean {
    try {
      return ask();
    } catch (err) {
      this.logThrown(seat, err);
      return false;
    }
  }

  /** Whether a report may still go to the seat it was handed in for. */
  private mayGo(seat: SeatOf, { report, deadline, joinedAt }: WaitingReport): boolean {
    return (
      Date.now() < deadline &&
      joinedAt !== undefined &&
      this.core.store.getMember(seat.roomId, seat.authorId)?.joinedAt === joinedAt &&
      this.core.authors.getById(seat.authorId)?.naturalKey === report.fromAgentPath &&
      (report.stillReady?.() ?? true)
    );
  }

  private logThrown(seat: SeatOf, err: unknown): void {
    logger.warn('[rooms] a spin-off report could not wake its room seat', {
      roomId: seat.roomId,
      authorId: seat.authorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  private logMissed(seat: SeatOf, count: number, result: AsideResult | null): void {
    logger.warn('[rooms] spin-off reports did not reach their room seat', {
      roomId: seat.roomId,
      authorId: seat.authorId,
      count,
      outcome: result?.outcome ?? 'no-turn',
      ...(result?.why ? { why: result.why } : {}),
    });
  }
}
