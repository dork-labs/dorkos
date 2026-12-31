/**
 * Spin-off chats report back on their own (spec `spin-off-chats` §5, ADR
 * 261009-171114): built into the server, not left to the agent's memory.
 *
 * ## When a report goes
 *
 * A chat another chat started (`session_started_by.kind = 'chat'`, with
 * `report_back` on) sends its parent a `report` chat message:
 *
 * - when one of its turns ENDS finished, failed, stopped, or paused at an
 *   account limit (`turn_end` on its projector, whatever started the turn: the
 *   parent's message, a person typing in the spin-off, or a turn the agent
 *   started on its own when a helper finished);
 * - when it starts WAITING ON THE PERSON (an approval, a question), once for
 *   however many cards wait together, because that turn does not end until
 *   somebody answers (`report-back/wait-reports.ts`).
 *
 * ## When nothing goes
 *
 * A stop the parent itself made is not reported back to it. A turn that said
 * nothing and finished (a summary the agent asked for) sends nothing.
 *
 * ## A turn that ended holding work
 *
 * A turn that finishes while the agent still holds background work (a helper, a
 * CI watch, a timer, a delivery the process still owes;
 * `AgentRuntime.holdsBackgroundWork`) may have ended only to wait, so its report
 * waits too. It is not given up on: "holding" does not promise a later turn. A
 * delivery owed can expire with nothing following it, and a process can be
 * reclaimed with its shell inside it (DOR-3720: every such report was lost, and
 * nobody heard). So the report is checked on every {@link DEFER_RECHECK_MS}, a look the outbox
 * worker hands back when the report is saved (its effect's `available_at`, DOR-5217):
 *
 * - a later turn ends first: that turn reports, and this one is dropped, falling
 *   back to its words only if the later turn said nothing;
 * - the work is released with no turn open: this one goes;
 * - {@link DEFER_MAX_MS} passes and the work runs on: it goes saying so, and the
 *   turn that finishes the work reports as usual.
 *
 * Every chat whose turn ends holding work, a spin-off or not, is also watched on
 * its own clock, and woken once if the work goes with no turn after it
 * (`report-back/held-work-watch.ts`).
 *
 * The report and a later turn's cannot both go for one ending: the wait lives in
 * one entry per chat, a turn's end takes it, and the send re-reads it after the
 * settle. A failed or stopped turn, or one at a limit, reports at once, because
 * the parent needs to hear that whatever the agent still holds.
 *
 * ## What it says
 *
 * One plain status line and the spin-off's last message in that turn, trimmed
 * to `REPORT_TEXT_MAX` (`report-words.ts`); the parent reads the rest with `chat_read`. It
 * rides `chat_send`'s own rules (queue by default, the person first, drain joining,
 * the spin-off's level as the ceiling), so a parent busy with its person hears
 * the report when that turn ends, and an idle parent wakes.
 *
 * ## Into a room's seat
 *
 * A parent that is an agent's seat in a room (the session the room keeps for
 * it) gets its report through the room instead (`toRoomSeat`,
 * `rooms/handoff/seat-report.ts`, DOR-3488), never through `chat_send`'s seat
 * path, which leaves a note in the room and is refused in a bridged room
 * (DOR-4472): it wakes the seat with a private turn that carries the report,
 * once the seat is free. Nothing is posted into the room unless the seat's turn
 * posts one of the three project updates or an answer (DOR-4469).
 *
 * A seat's old chat, after the seat moved to a fresh session, still answers for
 * spin-offs started by the move. A spin-off started there later is that chat's
 * own work: the seat refuses it, and it reports into the old chat as a chat
 * message, like any spin-off (`takesReportsAsChat`, DOR-3753).
 *
 * ## A report that cannot be delivered
 *
 * It is logged and tried again on {@link DELIVERY_RETRY_MS}, with the parent read
 * afresh each time. A parent that stays on a computer its agent has left (W18)
 * takes no turn, so a report to it is not tried again. A report that never lands
 * ends in one error line naming the chat and its parent, and tells the person
 * once through an Inbox card. Reports
 * stay in the hand-off outbox while waiting. A restart resumes unstarted reports;
 * a delivery that may have started is never replayed and leaves an Inbox notice.
 *
 * @module services/conversations/chat-messages/chat-report-back
 */
import type { HistoryMessage } from '@dorkos/shared/types';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { logError, logger } from '../../../lib/logger.js';
import { mergeMarks, NO_MARKS, type TurnMarks } from '../../core/turn-power/turn-marks.js';
import type { ChatMessageService } from './chat-message-service.js';
import type { ChatMessageStore } from './chat-message-store.js';
import type { HandoffOutboxStore } from '../../rooms/handoff/outbox/handoff-outbox-store.js';
import type { ReportOutboxRow } from '../../rooms/handoff/outbox/report-outbox-store.js';
import { lastTurnText } from './report-back/report-text.js';
import { reasonOf } from './report-back/report-reason.js';
import type { NotificationStoredWitness } from '../../notifications/notification-store.js';
import { DurableReportBack } from './report-back/durable-report-back.js';
import {
  LOST_MESSAGE,
  SUMMARY,
  composeReport,
  type ReportNotice,
  type ReportReason,
} from './report-back/report-words.js';
import { deliverReport, parentStaysOn } from './report-back/deliver-report.js';
import { isBusy, isHolding, stoppedByParent } from './report-back/report-chat-state.js';
import { HeldWorkWatch, type HeldWatchHooks } from './report-back/held-work-watch.js';
import { wentToParent } from './report-back/wait-asks.js';
import { WaitReports, type Wait } from './report-back/wait-reports.js';

export { lastTurnText } from './report-back/report-text.js';
export { spinOffBriefing } from './spin-off-briefing.js';
export { composeReport, type ReportNotice, type ReportReason } from './report-back/report-words.js';

/** How long after a turn ends the report reads the chat's words, so the runtime has written them. */
export const REPORT_SETTLE_MS = 750;

/** How often a report waiting on background work looks again. */
export const DEFER_RECHECK_MS = 5_000;

/** The longest a report waits on background work before it goes anyway. */
export const DEFER_MAX_MS = 15 * 60_000;

/** The waits before each new try at a report that could not be delivered. */
export const DELIVERY_RETRY_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000, 1_800_000];

/** A report that exhausted every delivery attempt. */
export interface UndeliveredReport {
  /** Server-only SQLite witness; never part of the notification payload. */
  onStored?: NotificationStoredWitness;
  /** Stable terminal notice identity and time, retained across restarts. */
  reportId?: string;
  at?: string;
  deliveryUnknown?: boolean;
  recoveryUnavailable?: boolean;
  /** The spin-off chat whose report did not arrive. */
  sessionId: string;
  /** The chat that started the spin-off and did not receive its report. */
  parentSessionId: string;
  /** Why the report went. */
  reason: ReportNotice;
}

/** The parent a chat reports to, when it reports. */
export interface ReportTarget {
  /** The parent chat. */
  parentSessionId: string;
}

/** A report on its way to a room seat. */
export interface RoomSeatReport {
  /** Server-only final effect claim; never provided by a model or capability input. */
  beforeRun?: () => boolean;
  /** Server-only: whether that claim would be granted now. Claims nothing. */
  stillReady?: () => boolean;
  waitDeadlineAt?: number;
  outsideWords?: boolean;
  /** The spin-off. */
  fromSessionId: string;
  /** Its agent home. */
  fromAgentPath: string;
  /** The report. */
  text: string;
  /** The marks of the turn it speaks for, read when that turn ended. */
  marks?: TurnMarks;
  /** Server-only: who started the chain of the turn it speaks for, read when that turn ended. */
  chainOrigin?: ChainOrigin;
  /** The API key's limit on the turn it speaks for, when a key's work was behind it. */
  keyLimit?: TurnPermissionCeiling;
  /** Server-only: the seat the outbox checked when it saved this. No other seat may take it. */
  seat?: { roomId: string; authorId: string };
}

/** What report-back needs. */
export interface ChatReportBackDeps {
  /** The same durable outbox used by room hand-offs. */
  outbox?: HandoffOutboxStore;
  /** The sender. */
  service: Pick<ChatMessageService, 'send'>;
  /** The chat-message store (stops and interrupts). */
  store: Pick<ChatMessageStore, 'listStopsOf' | 'latestInterruptFrom'>;
  /** The parent a chat reports to, or null when it does not report. */
  reportTargetOf: (sessionId: string) => ReportTarget | null;
  /** Where a chat stays after its agent left (W18): no report can start a turn there. */
  staysOn?: (sessionId: string) => object | undefined;
  /** The chat's agent home, or null. */
  agentPathOf: (sessionId: string) => Promise<string | null>;
  /** The marks the chat's latest turn carries. Read as a turn ends, before anything can change it. */
  marksOfTurn?: (sessionId: string) => TurnMarks;
  /** The limit of the API key whose work the chat's latest turn did, or nothing. Read then too. */
  keyLimitOfTurn?: (sessionId: string) => TurnPermissionCeiling | undefined;
  /** Whether the chat's agent still holds background work. */
  holdsBackgroundWork: (sessionId: string) => Promise<boolean>;
  /** A chat's open asks' ids, oldest first, when known. */
  openAskIds?: (sessionId: string) => readonly string[] | undefined;
  /** Whether a DorkOS card still waits for an answer, by its saved state; undefined for any other ask. */
  cardOpen?: (cardId: string) => boolean | undefined;
  /** The chat's live status, or null. */
  statusOf: (sessionId: string) => SessionStatus | null;
  /** The chat's history. */
  history: (sessionId: string) => Promise<HistoryMessage[]>;
  /** Told once when a report gave up for good, so a person hears about it (DOR-3561). */
  onUndelivered?: (report: UndeliveredReport) => void | Promise<void>;
  /**
   * Deliver a report to a parent that is a room's seat, as a turn there (DOR-3488). False when
   * the parent is no room's seat, and the report goes as a chat message instead. Throws when it
   * is a seat and the report did not reach it.
   */
  toRoomSeat?: (parentSessionId: string, report: RoomSeatReport) => Promise<boolean>;
  /** Wakes a chat whose held work ended with no turn after it, once. Absent, nothing watches. */
  held?: HeldWatchHooks;
  /** Wait (tests make it immediate). */
  delay?: (ms: number) => Promise<void>;
  /** Run something later, without holding the process open (tests run it by hand). */
  later?: (ms: number, run: () => void) => void;
  /** The clock (tests pin it). */
  now?: () => number;
}

/** When a turn ran (epoch ms); either end may be unknown. */
export interface TurnWindow {
  /** When it started. */
  from?: number;
  /** When it ended. */
  to?: number;
}

/** A report waiting on background work: one per chat, taken by whatever ends the wait. */
interface DeferredReport {
  jobId?: string;
  /** The turn the report is for. */
  window: TurnWindow;
  /** When the wait began. */
  since: number;
  /** When the oldest turn still unreported started, if an earlier one waited too. */
  earliestFrom?: number;
  /** The marks of every turn it may speak for, read as each ended. */
  marks: TurnMarks;
}

/** Wait, without holding the process open for it. */
function unrefTimer(ms: number, run: () => void): void {
  setTimeout(run, ms).unref?.();
}

/** Spin-off chats reporting back. See the module documentation. */
export class ChatReportBack {
  private readonly delay: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly later: (ms: number, run: () => void) => void;
  /** Reports waiting on background work, by chat. */
  private readonly deferred = new Map<string, DeferredReport>();

  /**
   * Build it.
   *
   * @param deps - What it needs.
   */
  private readonly durable: DurableReportBack;
  private readonly held: HeldWorkWatch;
  private readonly waits: WaitReports;
  private stopped = false;
  /** End this boot’s workers; durable rows remain for the next boot. */
  stop(): void {
    this.stopped = true;
    this.deferred.clear();
    this.held.stop();
    // Waiting reports this boot holds go to the next boot (or the next producer) at once.
    this.deps.outbox?.reports.letGo();
  }

  constructor(private readonly deps: ChatReportBackDeps) {
    this.delay = deps.delay ?? ((ms) => new Promise((resolve) => unrefTimer(ms, resolve)));
    this.now = deps.now ?? Date.now;
    this.later = deps.later ?? unrefTimer;
    this.durable = new DurableReportBack(
      deps,
      this.now,
      this.later,
      this.delay,
      () => this.stopped,
      SUMMARY,
      DELIVERY_RETRY_MS,
      DEFER_RECHECK_MS
    );
    this.held = new HeldWorkWatch({
      ...deps,
      later: this.later,
      delay: this.delay,
      settleMs: REPORT_SETTLE_MS,
      now: this.now,
    });
    this.waits = new WaitReports({
      deps,
      durable: this.durable,
      settleMs: REPORT_SETTLE_MS,
      now: this.now,
      delay: this.delay,
      later: this.later,
      stopped: () => this.stopped,
      marksOf: (sessionId, earlier) => mergeMarks(this.marksOfTurn(sessionId), earlier ?? NO_MARKS),
      send: (sessionId, target, { marks, text, what, jobId }) =>
        this.report(sessionId, target, 'needs-you', marks, text, what, jobId),
    });
  }

  /** Restore only waiting work. An ambiguous delivery is recorded and reported, never replayed. */
  async recoverPending(): Promise<void> {
    const journal = this.deps.outbox?.reports;
    if (!journal || this.stopped) return;
    const rows = journal.recover(this.now());
    await this.durable.flushNotices();
    await Promise.all(rows.map((row) => this.replaySaved(row)));
    await this.durable.flushNotices();
  }

  /**
   * Carry out a saved, waiting report this boot now holds: one recovery found, or one the outbox
   * worker handed back (`report-lease-owner.ts`, DOR-5217).
   */
  async replaySaved(row: ReportOutboxRow): Promise<void> {
    const journal = this.deps.outbox?.reports;
    if (!journal || this.stopped) return;
    const saved = journal.decode(row);
    const target = this.deps.reportTargetOf(row.sourceSessionId);
    if (!target) {
      journal.finish(row.id, 'declined', this.now(), 'The report has no parent.');
      return;
    }
    if (row.state === 'ready' && saved.message !== undefined) {
      if (saved.retryAt !== undefined) await this.delay(Math.max(0, saved.retryAt - this.now()));
      if (this.stopped) return;
      await this.durable.deliverSaved(row, saved, target.parentSessionId);
    } else if (saved.kind === 'startup') {
      await this.report(
        row.sourceSessionId,
        target,
        saved.reason,
        saved.marks,
        '',
        saved.detail,
        row.id
      );
    } else if (saved.kind === 'waiting') {
      // The old ask may have been answered while the server was down.
      await this.waits.replay(row, saved, target);
    } else if (row.state === 'deferred' || saved.reason === 'finished') {
      const entry: DeferredReport = { ...saved, jobId: row.id };
      this.deferred.set(row.sourceSessionId, entry);
      await this.recheck(row.sourceSessionId, entry);
    } else {
      await this.completeTurn(
        row.sourceSessionId,
        target,
        saved.reason,
        saved.window,
        saved.marks,
        saved.earliestFrom !== undefined
          ? {
              window: saved.window,
              earliestFrom: saved.earliestFrom,
              marks: saved.marks,
              since: saved.since,
            }
          : undefined,
        row.id,
        saved.detail
      );
    }
  }

  /** Send the Inbox notices of reports that ended undelivered. */
  flushNotices(): Promise<void> {
    return this.durable.flushNotices();
  }

  /** Look again now at a report this boot keeps waiting, when the worker's look fell due. */
  recheckSaved(row: ReportOutboxRow): boolean {
    const entry = this.deferred.get(row.sourceSessionId);
    if (this.stopped || entry?.jobId !== row.id) return false;
    void this.recheck(row.sourceSessionId, entry).catch((err: unknown) =>
      logger.warn('[chat report-back] a waiting report could not be checked', logError(err))
    );
    return true;
  }

  /**
   * A turn ended on a chat. Reports when the chat is a spin-off that reports
   * and there is something to say; a finished turn still holding work waits
   * (see the module documentation).
   *
   * Called synchronously from the turn boundary: `ended` is the chat's status
   * at that instant, before a queued message can start the next turn and
   * change it, and `endedAt` is when, so the words read later are the ones
   * that turn said and not the next one's.
   *
   * @param sessionId - The chat.
   * @param ended - The chat's status as the turn ended, or null.
   * @param window - When the turn started and ended (epoch ms).
   * @returns The reason a report went, or null when none did (yet).
   */
  async onTurnEnd(
    sessionId: string,
    ended: SessionStatus | null,
    window: TurnWindow = { to: this.now() }
  ): Promise<ReportReason | null> {
    if (this.stopped) return null;
    // Any chat, before the spin-off check: a turn that ends holding work is watched.
    void this.held.turnEnded(sessionId, ended);
    const { untold: unanswered, carry } = this.waits.turnEnded(sessionId);
    const target = this.deps.reportTargetOf(sessionId);
    if (!target) return null;
    const ending = reasonOf(ended);
    // A turn that ends on a card its parent has not heard of needs the person: say that, now.
    const untold = ending === null || ending === 'finished' ? unanswered[0] : undefined;
    const reason = untold ? 'needs-you' : ending;
    if (reason === null) return null;
    // This turn's ending takes any earlier wait, in this tick: the earlier report
    // can no longer go on its own. Its marks stay with the report, and this turn's are
    // read now, because the chat's next turn replaces them and a report can outlive it.
    const earlier = this.deferred.get(sessionId);
    this.deferred.delete(sessionId);
    const own = mergeMarks(this.marksOfTurn(sessionId), earlier?.marks ?? NO_MARKS);
    // What its saved waits carried goes with it, also when it cannot be saved.
    const marks = mergeMarks(own, carry?.marks ?? NO_MARKS);
    const why = untold?.what ?? (reason === 'failed' ? ended?.lastError?.message : undefined);
    const save = (key?: string) =>
      this.durable.save(sessionId, target, reason, marks, window, 'turn', why, key);
    // Saved under the card's own key, so the same card never reports again after a restart.
    const journal = this.deps.outbox?.reports;
    const job = untold ? this.waits.asks.save(untold.key, journal, this.now(), save) : save();
    if (job === 'went' || (job && job.state !== 'collecting')) return null;
    if (job && carry) journal!.carryMore(job.id, carry);
    const saved = job ? journal!.decode(job) : undefined;
    const sent = await this.completeTurn(
      sessionId,
      target,
      reason,
      window,
      saved?.marks ?? marks,
      saved?.earliestFrom !== undefined
        ? { window, marks, since: saved.since, earliestFrom: saved.earliestFrom }
        : earlier,
      job?.id,
      why,
      ended
    );
    if (untold) {
      const went = !job || wentToParent(journal!, journal!.get(job.id));
      // It spoke for every card still open, once it went.
      for (const { key } of went ? unanswered : [untold]) this.waits.asks.end(key, went);
    }
    return sent;
  }

  private async completeTurn(
    sessionId: string,
    target: ReportTarget,
    reason: ReportReason,
    window: TurnWindow,
    marks: TurnMarks,
    earlier?: DeferredReport,
    jobId?: string,
    why?: string,
    ended: SessionStatus | null = null
  ): Promise<ReportReason | null> {
    const earliestFrom = earlier?.earliestFrom ?? earlier?.window.from;
    const holding = reason === 'finished' && (await isHolding(this.deps, sessionId, ended));
    if (this.stopped) return null;
    if (holding) {
      this.defer(sessionId, {
        window,
        marks,
        since: earlier?.since ?? this.now(),
        jobId,
        ...(earliestFrom !== undefined ? { earliestFrom } : {}),
      });
      return null;
    }
    if (
      reason === 'stopped' &&
      stoppedByParent(this.deps, this.now(), sessionId, target.parentSessionId)
    ) {
      if (jobId) this.deps.outbox?.reports.finish(jobId, 'delivered', this.now());
      return null;
    }
    await this.delay(REPORT_SETTLE_MS);
    if (this.stopped) return null;
    const history = await this.deps.history(sessionId).catch(() => []);
    if (this.stopped) return null;
    // A later turn that said nothing (a delivery with no words) must not swallow
    // the words of the turn that waited for it.
    const text =
      lastTurnText(history, window) ||
      (earlier ? lastTurnText(history, { from: earliestFrom, to: window.from }) : '');
    if (reason === 'finished' && text === '') {
      if (jobId) this.deps.outbox?.reports.finish(jobId, 'delivered', this.now());
      return null;
    }
    // A refused turn says nothing, so its words alone would report only "failed"
    // (DOR-3167). The runtime's reason goes with it.
    await this.report(sessionId, target, reason, marks, text, why, jobId);
    return reason;
  }

  /** Report a startup deadline through the same chat/room delivery and retry path. */
  async onNeverStarted(
    sessionId: string,
    why: string,
    initialMarks: TurnMarks = NO_MARKS
  ): Promise<void> {
    if (this.stopped) return;
    const target = this.deps.reportTargetOf(sessionId);
    const marks = mergeMarks(this.marksOfTurn(sessionId), initialMarks);
    const job = target
      ? this.durable.save(sessionId, target, 'never-started', marks, {}, 'startup', why, 'startup')
      : undefined;
    if (target && (!job || job.state === 'collecting'))
      await this.report(sessionId, target, 'never-started', marks, '', why, job?.id);
    else if (job) await this.durable.flushNotices();
  }

  /**
   * Correct a startup failure already sent: the chat's first turn has begun
   * after all (DOR-4985). Sent once, by the startup deadline that sent the
   * failure, through the same delivery and retry path.
   */
  async onStartedLate(sessionId: string, initialMarks: TurnMarks = NO_MARKS): Promise<void> {
    if (this.stopped) return;
    // Live delivery only: once per process, never replayed from the outbox after a restart.
    const target = this.deps.reportTargetOf(sessionId);
    if (target)
      await this.report(
        sessionId,
        target,
        'started-late',
        mergeMarks(this.marksOfTurn(sessionId), initialMarks),
        ''
      );
  }

  /**
   * A message another chat sent here was lost to a restart before this chat
   * read it (spec `turns-survive-restarts` §7.3, step 4): its sender gets one
   * report, through the same delivery and retry path. Saved to the outbox when
   * the sender is this chat's parent, the one relation the outbox holds; sent
   * live to any other sender.
   *
   * @param sessionId - The chat the message was sent to.
   * @param senderSessionId - The chat that sent it.
   * @param messageId - The message, by its queue row's id: the saved report's key.
   */
  async onMessageLost(
    sessionId: string,
    senderSessionId: string,
    messageId: string
  ): Promise<void> {
    if (this.stopped) return;
    const target = { parentSessionId: senderSessionId };
    const marks = this.marksOfTurn(sessionId);
    const parent = this.deps.reportTargetOf(sessionId)?.parentSessionId === senderSessionId;
    const job = parent
      ? this.durable.save(
          sessionId,
          target,
          'failed',
          marks,
          {},
          'startup',
          LOST_MESSAGE,
          `lost:${messageId}`
        )
      : undefined;
    if (job && job.state !== 'collecting') return;
    await this.report(sessionId, target, 'failed', marks, '', LOST_MESSAGE, job?.id, true);
  }

  /** The marks the chat's latest turn carries. */
  private marksOfTurn(sessionId: string): TurnMarks {
    return this.deps.marksOfTurn?.(sessionId) ?? NO_MARKS;
  }

  /** Make a report wait, and start looking again. */
  private defer(sessionId: string, entry: DeferredReport): void {
    if (entry.jobId) {
      const journal = this.deps.outbox!.reports;
      const row = journal.get(entry.jobId);
      if (
        !row ||
        !journal.update(row.id, 'deferred', {
          ...journal.decode(row),
          window: entry.window,
          marks: entry.marks,
          since: entry.since,
          earliestFrom: entry.earliestFrom,
        })
      )
        return;
    }
    this.deferred.set(sessionId, entry);
    this.recheckLater(sessionId, entry);
  }

  /** Look at a waiting report again after {@link DEFER_RECHECK_MS}: the worker's, when it is saved. */
  private recheckLater(sessionId: string, entry: DeferredReport): void {
    const at = this.now() + DEFER_RECHECK_MS;
    if (entry.jobId && this.deps.outbox?.reports.later(entry.jobId, at)) return;
    this.later(DEFER_RECHECK_MS, () => {
      void this.recheck(sessionId, entry).catch((err: unknown) =>
        logger.warn('[chat report-back] a waiting report could not be checked', {
          sessionId,
          ...logError(err),
        })
      );
    });
  }

  /**
   * Look at a waiting report. It goes once nothing more may come, or once it
   * has waited {@link DEFER_MAX_MS}; otherwise it waits on. A turn's end that
   * took the entry meanwhile has the word, here and after the settle, which is
   * what keeps one ending from reporting twice.
   */
  private async recheck(sessionId: string, entry: DeferredReport): Promise<void> {
    if (this.stopped || this.deferred.get(sessionId) !== entry) return;
    const overdue = this.now() - entry.since >= DEFER_MAX_MS;
    let busy = await isBusy(this.deps, sessionId);
    if (busy && !overdue) return this.recheckLater(sessionId, entry);
    // A delivery segment clears the debt a moment before its turn shows as open,
    // so "released" is only believed once it has stayed true through the settle.
    await this.delay(REPORT_SETTLE_MS);
    if (this.stopped || this.deferred.get(sessionId) !== entry) return;
    busy = await isBusy(this.deps, sessionId);
    // A turn can end during that await too.
    if (this.stopped || this.deferred.get(sessionId) !== entry) return;
    if (busy && !overdue) return this.recheckLater(sessionId, entry);
    this.deferred.delete(sessionId);
    const target = this.deps.reportTargetOf(sessionId);
    if (!target) {
      if (entry.jobId)
        this.deps.outbox?.reports.finish(
          entry.jobId,
          'declined',
          this.now(),
          'The report has no parent.'
        );
      await this.durable.flushNotices();
      return;
    }
    const history = await this.deps.history(sessionId).catch(() => []);
    const text =
      lastTurnText(history, entry.window) ||
      (entry.earliestFrom !== undefined
        ? lastTurnText(history, { from: entry.earliestFrom, to: entry.window.from })
        : '');
    if (this.stopped) return;
    const reason: ReportReason = busy ? 'holding' : 'finished';
    if (reason === 'finished' && text === '') {
      if (entry.jobId) this.deps.outbox?.reports.finish(entry.jobId, 'delivered', this.now());
      return;
    }
    await this.report(sessionId, target, reason, entry.marks, text, undefined, entry.jobId);
  }

  /**
   * A chat started waiting on the person (an approval, a question, a DorkOS
   * capability hold). When that reports is `report-back/wait-reports.ts`.
   *
   * @param sessionId - The chat.
   * @param wait - A key for this wait, its card, and what it asks in plain words.
   * @returns Whether a report went.
   */
  onWaiting(sessionId: string, wait: Wait): Promise<boolean> {
    return this.waits.onWaiting(sessionId, wait);
  }

  /**
   * A chat's turn is over with no ending to report, so its next turn's waits start afresh.
   *
   * @param sessionId - The chat.
   */
  onTurnCutOff(sessionId: string): void {
    this.waits.forgetTurn(sessionId);
  }

  /**
   * Send one report, from the spin-off to its parent, trying again when it
   * cannot be delivered. Never throws. Every try carries the marks read when the
   * turn ended: the chat's next turn may have none, and these words are still marked.
   * `toTarget` keeps every try on `target` rather than reading the chat's parent afresh.
   *
   * @returns Whether it reached the parent, or is queued in the outbox to go.
   */
  private async report(
    sessionId: string,
    target: ReportTarget,
    reason: ReportNotice,
    marks: TurnMarks,
    text: string,
    detail?: string,
    jobId?: string,
    toTarget = false
  ): Promise<boolean> {
    if (this.stopped) return false;
    const message = composeReport(reason, text, detail);
    if (jobId && reason !== 'started-late') {
      const journal = this.deps.outbox!.reports;
      const row = journal.get(jobId);
      if (!row) return false;
      const saved = { ...journal.decode(row), reason, message };
      if (!journal.update(jobId, 'ready', saved, row.waitDeadlineAt ?? this.now() + 60 * 60_000))
        return false;
      await this.durable.deliverSaved(journal.get(jobId)!, saved, target.parentSessionId);
      return wentToParent(journal, journal.get(jobId));
    }
    for (let attempt = 0; !this.stopped; attempt += 1) {
      // Read afresh: a parent carried to another account while this waited gets it there.
      const parent = (toTarget ? target : (this.deps.reportTargetOf(sessionId) ?? target))
        .parentSessionId;
      try {
        await deliverReport(this.deps, {
          sessionId,
          parent,
          reason,
          marks,
          message,
          outsideWords: this.durable.fallbackOutsideWords(),
          keyLimit: this.durable.fallbackKeyLimit(sessionId),
        });
        return true;
      } catch (err) {
        const stays = parentStaysOn(this.deps.staysOn, parent) !== undefined;
        const wait = stays ? undefined : DELIVERY_RETRY_MS[attempt];
        const fields = { sessionId, parent, reason, attempt: attempt + 1, ...logError(err) };
        if (wait === undefined) {
          logger.error('[chat report-back] gave up on a report; its parent never got it', fields);
          try {
            await this.deps.onUndelivered?.({ sessionId, parentSessionId: parent, reason });
          } catch (notifyError) {
            logger.warn('[chat report-back] could not tell the person a report was undelivered', {
              sessionId,
              parent,
              reason,
              ...logError(notifyError),
            });
          }
          return false;
        }
        logger.warn('[chat report-back] a spin-off could not report to the chat that started it', {
          ...fields,
          retryInMs: wait,
        });
        await this.delay(wait);
      }
    }
    return false;
  }
}
