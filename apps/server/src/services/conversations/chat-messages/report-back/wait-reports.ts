/**
 * When a spin-off's waits on the person reach its parent (DOR-5677). A turn can raise many cards,
 * so a report goes for the turn's wait, not for each card:
 *
 * - The turn's first card reports at once, after a short settle.
 * - A card that opens while an earlier one is unanswered joins that wait and says nothing: the
 *   parent already knows the chat is stuck, also once the first is answered and this one is not.
 *   A card whose call ran out of time is still unanswered.
 * - A card that opens once every earlier one is answered reports only after it has sat unanswered
 *   for {@link LATER_WAIT_MS}, so cards answered one by one stay quiet. That look is saved in the
 *   report outbox, and a restart reads the card's own saved answer.
 * - A turn that ends with such a card unanswered reports at once, as its one ending.
 * - A card whose turn was cut off, by a restart or a teardown, before anybody heard of it passes to
 *   the chat's next turn: that turn's first report, or its end, speaks for it.
 *
 * Which cards have reported is `wait-asks.ts`; delivery is `chat-report-back.ts`.
 *
 * @module services/conversations/chat-messages/report-back/wait-reports
 */
import { logError, logger } from '../../../../lib/logger.js';
import type { TurnMarks } from '../../../core/turn-power/turn-marks.js';
import type {
  ReportCarry,
  ReportOutboxRow,
  SavedReport,
} from '../../../rooms/handoff/outbox/report-outbox-store.js';
import type { ChatReportBackDeps, ReportTarget } from '../chat-report-back.js';
import type { DurableReportBack } from './durable-report-back.js';
import { lastTurnText } from './report-text.js';
import { WaitAsks } from './wait-asks.js';

/**
 * How long a card that opens after an answered one sits unanswered before it reports.
 *
 * @internal Exported for testing.
 */
export const LATER_WAIT_MS = 2 * 60_000;

/** One wait on the person. */
export interface Wait {
  /** What it reports under, once. */
  key: string;
  /** What it asks, in plain words. */
  what: string;
  /** The card's own id, when it has one. */
  card?: string;
}

/** A wait that reports only if it is still unanswered at `dueAt`. */
interface LaterWait {
  wait: Wait;
  dueAt: number;
  /** The marks when it opened. */
  marks: TurnMarks;
  jobId?: string;
}

/** One turn's waits. */
interface TurnWaits {
  /** A report reached the parent, or is queued to. */
  told: boolean;
  /** The wait being reported now, until it is sent. */
  settling?: Wait;
  /** That report is on its way: it speaks for `joined` and `missed`, unless it fails. */
  sending: boolean;
  /** The cards the current report speaks for. */
  joined: Map<string, Wait>;
  /** Cards nobody has spoken for: they joined a report which never arrived, or a cut-off turn left them. */
  missed: Map<string, Wait>;
  later: Map<string, LaterWait>;
  ended: boolean;
}

/** What {@link WaitReports} needs from report-back. */
interface WaitReportsHost {
  deps: ChatReportBackDeps;
  durable: DurableReportBack;
  settleMs: number;
  now: () => number;
  delay: (ms: number) => Promise<void>;
  later: (ms: number, run: () => void) => void;
  stopped: () => boolean;
  /** The marks of the chat's latest turn, with `earlier` kept when given. */
  marksOf: (sessionId: string, earlier?: TurnMarks) => TurnMarks;
  /** Send the report; resolves to whether it reached the parent or is queued to. */
  send: (
    sessionId: string,
    target: ReportTarget,
    report: { marks: TurnMarks; text: string; what?: string; jobId?: string }
  ) => Promise<boolean>;
}

/** Each chat's waits on the person, turn by turn. See the module documentation. */
export class WaitReports {
  /** Which waits have reported, across turns. */
  readonly asks = new WaitAsks();
  private readonly turns = new Map<string, TurnWaits>();

  constructor(private readonly host: WaitReportsHost) {}

  private get journal() {
    return this.host.deps.outbox?.reports;
  }

  /**
   * A chat started waiting on the person, or said so again.
   *
   * @param sessionId - The chat.
   * @param wait - The wait.
   * @returns Whether a report went now.
   */
  async onWaiting(sessionId: string, wait: Wait): Promise<boolean> {
    if (this.host.stopped()) return false;
    const target = this.host.deps.reportTargetOf(sessionId);
    if (!target) return false;
    const turn = this.turnOf(sessionId);
    if (turn.joined.has(wait.key) || turn.later.has(wait.key)) return false;
    // Left by a cut-off turn: its own saved look, or this turn's end, still speaks for it.
    if (turn.missed.has(wait.key) && (turn.told || turn.settling)) return false;
    turn.missed.delete(wait.key);
    if (this.asks.has(wait.key)) {
      // Reported in an earlier turn and asked again: the parent knows, so this turn's wait is told.
      turn.told = true;
      turn.joined.set(wait.key, wait);
      return false;
    }
    if (!turn.told && !turn.settling) return this.reportFirst(sessionId, target, turn, wait);
    if ([...turn.joined.values()].some((other) => this.unanswered(sessionId, other))) {
      turn.joined.set(wait.key, wait);
      if (!turn.settling && !turn.sending) this.asks.end(wait.key, true);
      return false;
    }
    this.reportLater(sessionId, target, turn, wait);
    return false;
  }

  /**
   * A turn is over: what it had told the parent no longer speaks for the next one. A card saved to
   * be looked at later still is, by its own saved answer.
   *
   * @param sessionId - The chat.
   */
  forgetTurn(sessionId: string): void {
    const turn = this.turns.get(sessionId);
    if (turn) turn.ended = true;
    this.turns.delete(sessionId);
  }

  /**
   * A turn ended: nothing it was still going to report goes on its own any more.
   *
   * @param sessionId - The chat.
   * @returns The cards still unanswered that the parent has not heard of, oldest first, and what
   *   their saved reports carried. One report for the first speaks for them all; until it goes,
   *   none of them counts as reported.
   */
  turnEnded(sessionId: string): { untold: Wait[]; carry?: ReportCarry } {
    // After a restart the turn is not in memory, only what it saved.
    const known = this.turns.has(sessionId);
    const turn = this.turnOf(sessionId);
    this.forgetTurn(sessionId);
    if (!known && turn.missed.size === 0) return { untold: [] };
    const waits = [
      ...(turn.settling ? turn.joined.values() : []),
      // One that a report on its way speaks for needs nothing more.
      ...[...turn.missed.values()].filter(({ key }) => !turn.sending && !this.asks.has(key)),
      ...[...turn.later.values()].map(({ wait }) => wait),
    ];
    const untold = waits.filter((wait) => this.unanswered(sessionId, wait));
    return { untold, carry: this.dropWaits(sessionId) };
  }

  /**
   * End a chat's saved waits, as `ReportOutboxStore.dropWaits` does. A failure never stops the
   * report: what the rows held is then unknown, so it goes as if it held outside words.
   */
  private dropWaits(sessionId: string, into?: string): ReportCarry | undefined {
    try {
      return this.journal?.dropWaits(sessionId, this.host.now(), into);
    } catch (err) {
      logger.warn('[chat report-back] saved waits could not be ended', logError(err));
      return { marks: { outsider: true }, outsideWords: true, chainOrigin: 'unknown' };
    }
  }

  /**
   * Carry out a saved wait the outbox handed back: its look fell due, or this boot found it.
   *
   * @param row - The saved report.
   * @param saved - What it holds.
   * @param target - The chat's parent.
   */
  async replay(row: ReportOutboxRow, saved: SavedReport, target: ReportTarget): Promise<void> {
    const sessionId = row.sourceSessionId;
    const turn = this.turns.get(sessionId);
    const live = saved.wait && turn?.later.get(saved.wait.key);
    if (turn && live && live.jobId === row.id) return this.lookAgain(sessionId, turn, live);
    // The agent asked again on this card meanwhile, and that try took it over.
    if (this.journal?.get(row.id)?.state === 'superseded') return;
    const dueAt = saved.wait?.dueAt;
    if (dueAt !== undefined && this.host.now() < dueAt) {
      this.arm(row.id, dueAt, () => this.replay(row, saved, target));
      return;
    }
    // Another card's report is going now and may speak for this one: look again once it has ended.
    if (turn?.settling || turn?.sending) {
      this.arm(row.id, this.host.now() + this.host.settleMs, () => this.replay(row, saved, target));
      return;
    }
    const card = saved.wait?.card;
    const wait = { key: saved.wait?.key ?? row.id, what: saved.detail ?? '', card };
    // The turn that raised it is gone, so its saved answer decides, not the chat's live state.
    if (!this.unanswered(sessionId, wait) || !this.asks.begin(wait.key)) {
      this.journal?.finish(row.id, 'delivered', this.host.now());
      return;
    }
    this.dropWaits(sessionId, row.id);
    if (turn) {
      turn.missed.delete(wait.key);
      turn.joined.set(wait.key, wait);
      turn.told = true;
      turn.sending = true;
    }
    let went = false;
    try {
      // The marks were read when the card opened, so it sends only what was saved with them: the
      // chat may have read more since, and a restart forgot that.
      went = await this.host.send(sessionId, target, {
        marks: saved.marks,
        text: '',
        what: saved.detail,
        jobId: row.id,
      });
    } finally {
      if (turn) this.settle(turn, wait, went);
      else this.asks.end(wait.key, went);
    }
  }

  private turnOf(sessionId: string): TurnWaits {
    let turn = this.turns.get(sessionId);
    if (!turn) {
      turn = {
        told: false,
        sending: false,
        joined: new Map(),
        missed: this.leftBehind(sessionId),
        later: new Map(),
        ended: false,
      };
      this.turns.set(sessionId, turn);
    }
    return turn;
  }

  /** The cards a cut-off turn saved that nobody has spoken for, oldest first. */
  private leftBehind(sessionId: string): Map<string, Wait> {
    const left = new Map<string, Wait>();
    for (const { saved } of this.savedWaits(sessionId)) {
      const { key, card } = saved.wait!;
      if (!this.asks.has(key)) left.set(key, { key, what: saved.detail ?? '', card });
    }
    return left;
  }

  /** A chat's saved waits that have not gone. A row that cannot be read never stops a report. */
  private savedWaits(sessionId: string): Array<{ id: string; saved: SavedReport }> {
    const waits: Array<{ id: string; saved: SavedReport }> = [];
    let rows: ReportOutboxRow[] = [];
    try {
      rows = this.journal?.unsent(sessionId) ?? [];
    } catch (err) {
      logger.warn('[chat report-back] saved waits could not be read', logError(err));
    }
    for (const row of rows) {
      try {
        const saved = this.journal!.decode(row);
        if (saved.wait) waits.push({ id: row.id, saved });
      } catch (err) {
        logger.warn('[chat report-back] a saved wait could not be read', logError(err));
      }
    }
    return waits;
  }

  /**
   * Whether nobody has answered a wait. A DorkOS card's saved state says so, also after its call
   * ran out of time or the server restarted; any other ask lives only as long as its turn.
   */
  private unanswered(sessionId: string, wait: Wait): boolean {
    const { cardOpen, openAskIds, statusOf } = this.host.deps;
    const saved = wait.card === undefined ? undefined : cardOpen?.(wait.card);
    if (saved !== undefined) return saved;
    if (statusOf(sessionId)?.lifecycle !== 'blocked') return false;
    if (wait.card === undefined || !openAskIds) return true;
    return openAskIds(sessionId)?.includes(wait.card) ?? false;
  }

  private async lastWords(sessionId: string): Promise<string> {
    return lastTurnText(await this.host.deps.history(sessionId).catch(() => []));
  }

  /**
   * Whether a report being got ready may still go. A turn that ended takes its waits with it, by
   * dropping their rows; one torn down with no ending leaves them, so their report still goes.
   */
  private live(turn: TurnWaits, jobId: string | undefined): boolean {
    if (this.host.stopped()) return false;
    const state = jobId ? this.journal?.get(jobId)?.state : undefined;
    return !turn.ended || state === 'collecting' || state === 'deferred';
  }

  /** The chat's last words, and marks read after them, so the words never go under older marks. */
  private async wordsNow(
    sessionId: string,
    earlier: TurnMarks,
    jobId: string | undefined
  ): Promise<{ marks: TurnMarks; text: string }> {
    const text = await this.lastWords(sessionId);
    const marks = this.host.marksOf(sessionId, earlier);
    if (jobId) this.host.durable.refreshCarry(jobId, marks);
    return { marks, text };
  }

  /** The turn's first wait: it goes once it has stayed open through the settle. */
  private async reportFirst(
    sessionId: string,
    target: ReportTarget,
    turn: TurnWaits,
    wait: Wait
  ): Promise<boolean> {
    turn.settling = wait;
    turn.joined.set(wait.key, wait);
    this.asks.begin(wait.key);
    let went: boolean | 'before' | undefined;
    let answered = false;
    try {
      const opened = this.host.marksOf(sessionId);
      const job = this.save(sessionId, target, opened, wait);
      if (job === 'went') {
        went = 'before';
        return false;
      }
      const left = () =>
        this.savedWaits(sessionId).filter(
          ({ saved: { wait: other } }) => turn.missed.has(other!.key) || turn.joined.has(other!.key)
        );
      // It speaks for the cards a cut-off turn left too, so it carries what they carried.
      if (job) for (const { saved } of left()) this.journal?.carryMore(job.id, saved);
      await this.host.delay(this.host.settleMs);
      if (!this.live(turn, job?.id)) return false;
      const blocked = turn.ended || this.host.deps.statusOf(sessionId)?.lifecycle === 'blocked';
      if (!blocked || !this.unanswered(sessionId, wait)) {
        answered = true;
        if (job) this.journal?.finish(job.id, 'delivered', this.host.now());
        return false;
      }
      const words = await this.wordsNow(sessionId, opened, job?.id);
      if (!this.live(turn, job?.id)) return false;
      // From here its report is on its way: the turn's end no longer speaks for it.
      turn.settling = undefined;
      turn.told = true;
      turn.sending = true;
      went = false;
      went = await this.host.send(sessionId, target, { ...words, what: wait.what, jobId: job?.id });
      if (went) for (const { id } of left()) this.journal?.dropWait(id, this.host.now());
      return went;
    } finally {
      turn.settling = undefined;
      this.settle(turn, wait, went);
      if (answered && !turn.ended) await this.reportNext(sessionId, turn);
    }
  }

  /**
   * Record how a report ended, for its own card and for every card that joined it. `went` is
   * undefined when it was let go before any try to send it, and `'before'` when an earlier report
   * had gone for this card alone.
   */
  private settle(turn: TurnWaits, wait: Wait, went: boolean | 'before' | undefined): void {
    turn.sending = false;
    turn.told = went === true || went === 'before';
    if (went === 'before') return this.asks.end(wait.key, true);
    if (went === undefined) this.asks.release(wait.key);
    else this.asks.end(wait.key, went);
    if (went) {
      for (const key of [...turn.joined.keys(), ...turn.missed.keys()])
        if (key !== wait.key) this.asks.end(key, true);
      turn.missed.clear();
      return;
    }
    turn.joined.delete(wait.key);
    // A failed report spoke for nobody: each card that joined it may report again.
    if (went === false) {
      for (const [key, other] of turn.joined) turn.missed.set(key, other);
      turn.joined.clear();
    }
  }

  /** The first card was answered before its report went: the next one open is the first now. */
  private async reportNext(sessionId: string, turn: TurnWaits): Promise<void> {
    const looks = new Set(this.savedWaits(sessionId).map(({ saved }) => saved.wait!.key));
    const waiting = [
      ...turn.joined.values(),
      // A missed card with a look of its own still waits for that.
      ...[...turn.missed.values()].filter(({ key }) => !looks.has(key)),
      ...[...turn.later.values()].map((l) => l.wait),
    ];
    turn.joined.clear();
    // Their saved looks stay: the next report takes its own over, and the turn's end drops the rest.
    turn.later.clear();
    const open = waiting.filter((wait) => this.unanswered(sessionId, wait));
    await Promise.all(open.map((wait) => this.onWaiting(sessionId, wait)));
  }

  /** A card opened after every earlier one was answered: look at it once it has sat a while. */
  private reportLater(sessionId: string, target: ReportTarget, turn: TurnWaits, wait: Wait): void {
    const dueAt = this.host.now() + LATER_WAIT_MS;
    const marks = this.host.marksOf(sessionId);
    const job = this.save(sessionId, target, marks, wait, dueAt);
    if (job === 'went') {
      turn.joined.set(wait.key, wait);
      this.asks.end(wait.key, true);
      return;
    }
    const later: LaterWait = { wait, dueAt, marks, jobId: job?.id };
    turn.later.set(wait.key, later);
    this.arm(later.jobId, dueAt, () => this.lookAgain(sessionId, turn, later));
  }

  /** A later card's look, while its turn still runs. */
  private async lookAgain(sessionId: string, turn: TurnWaits, later: LaterWait): Promise<void> {
    const { wait, dueAt, jobId } = later;
    if (this.host.stopped() || turn.ended || turn.later.get(wait.key) !== later) return;
    if (this.host.now() < dueAt) {
      this.arm(jobId, dueAt, () => this.lookAgain(sessionId, turn, later));
      return;
    }
    turn.later.delete(wait.key);
    const target = this.host.deps.reportTargetOf(sessionId);
    if (!target || !this.unanswered(sessionId, wait)) {
      if (jobId) this.journal?.finish(jobId, 'delivered', this.host.now());
      return;
    }
    // This report speaks for every card still open.
    turn.joined.clear();
    turn.joined.set(wait.key, wait);
    for (const other of turn.later.values()) turn.joined.set(other.wait.key, other.wait);
    turn.later.clear();
    this.dropWaits(sessionId, jobId);
    this.asks.begin(wait.key);
    // Until it goes, the turn's end still speaks for it.
    turn.settling = wait;
    let went: boolean | undefined;
    try {
      const words = await this.wordsNow(sessionId, later.marks, jobId);
      if (!this.live(turn, jobId)) return;
      turn.settling = undefined;
      turn.sending = true;
      went = false;
      went = await this.host.send(sessionId, target, { ...words, what: wait.what, jobId });
    } finally {
      turn.settling = undefined;
      this.settle(turn, wait, went);
    }
  }

  private save(
    sessionId: string,
    target: ReportTarget,
    marks: TurnMarks,
    { key, what, card }: Wait,
    dueAt?: number
  ): ReportOutboxRow | 'went' | undefined {
    const wait = {
      key,
      ...(card !== undefined ? { card } : {}),
      ...(dueAt !== undefined ? { dueAt } : {}),
    };
    return this.asks.save(key, this.journal, this.host.now(), (rowKey, taken) => {
      const { durable } = this.host;
      const row = durable.save(
        sessionId,
        target,
        'needs-you',
        marks,
        {},
        'waiting',
        what,
        rowKey,
        wait
      );
      if (row && taken) this.journal?.carryMore(row.id, taken);
      return row;
    });
  }

  /** Look at `dueAt`: the outbox worker's when the wait is saved, so it outlives this process. */
  private arm(jobId: string | undefined, dueAt: number, look: () => Promise<void>): void {
    const row = jobId ? this.journal?.get(jobId) : undefined;
    if (row && this.journal!.update(row.id, 'deferred', this.journal!.decode(row))) {
      if (this.journal!.later(row.id, dueAt)) return;
    }
    this.host.later(Math.max(0, dueAt - this.host.now()), () => {
      void look().catch((err: unknown) =>
        logger.warn('[chat report-back] a waiting card could not be looked at', logError(err))
      );
    });
  }
}
