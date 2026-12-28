/**
 * Which runs owe their person a "finished" notice, and the moment each one is
 * written (spec `turns-survive-restarts` §4.7, §6.2; `notify_person`).
 *
 * The run record decides, at `turn_end`, in the transaction that records the
 * ending ({@link TurnNotices.claim}): a run whose turn finished owes the
 * notice unless a schedule, a schedule that keeps being refused, a beat or
 * another chat's message started it (spec `spin-off-chats` §6, `heartbeats` §7.4). A turn with no run tells nobody
 * (step C13). The notice is then written in one of two transactions, never
 * both, and never from a timer or a listener after a commit:
 *
 * - at `turn_end`, in the transaction that records the run's ending, when the
 *   agent had acted (no pause can put the turn back after that);
 * - else at settle, in the transaction that moves the run to `ended`, which
 *   comes only once the hold decision let the turn end.
 *
 * A turn a pause put back is forgotten ({@link TurnNotices.forget}). The
 * claim lives in this process's memory: a run whose boot died before either
 * moment is retired by a later boot and told nothing (`notify-person.ts`).
 *
 * @module services/runs/effects/turn-notices
 */
import type { ObservedTurnEnd } from '../../session/turn-port/index.js';
import type { TurnRun } from '../run-store.js';
import type { EffectStore } from './effect-store.js';
import { turnFinishedNotice } from './handlers/notify-person.js';

/**
 * Whether a chat's turn is one no person is told about: another chat's message
 * or a beat started it, or a to-do run whose end asks the person instead (its
 * run's `startKey` names the to-do's turn). Handed in at startup, since those
 * live in other domains.
 */
type QuietTurn = (chatId: string, run: Pick<TurnRun, 'startKey'>) => boolean;

let registeredQuiet: QuietTurn = () => false;

/**
 * Register which chats' turns no person is told "finished" about. Startup calls
 * it once the domains that know exist; before then, no turn is quiet.
 *
 * @param quiet - The check, or `undefined` to forget it.
 */
export function setQuietTurn(quiet: QuietTurn | undefined): void {
  registeredQuiet = quiet ?? (() => false);
}

/** The runs this process has been asked to tell their person about. */
export class TurnNotices {
  /** Owed runs, by run id. */
  private readonly owed = new Set<string>();
  /** Runs whose agent acted outside a pause's hold, by run id (ids survive a rekey). */
  private readonly acted = new Set<string>();

  /**
   * Build the ledger over the outbox.
   *
   * @param effects - The outbox the notices are written to.
   * @param now - The clock, epoch ms.
   * @param quiet - Which chats' turns no person is told about; the registered one by default.
   */
  constructor(
    private readonly effects: EffectStore,
    private readonly now: () => number,
    private readonly quiet: QuietTurn = (chatId, run) => registeredQuiet(chatId, run)
  ) {}

  /**
   * The run's turn reached `turn_end`, inside the transaction that recorded
   * it: the run owes the notice when the turn finished (not stopped by its
   * runtime, not failed) and nothing makes it quiet.
   *
   * @param run - The chat's `started` or `running` run, as stored.
   * @param observed - What the `turn_end` observed.
   */
  private claim(run: TurnRun, observed: ObservedTurnEnd): void {
    if (observed.ending !== 'completed') return;
    // A task's run is told by its own `run.completed` (T12).
    if (run.origin?.kind === 'schedule') return;
    // The agent was told about its schedule so the person need not be (DOR-4545).
    if (run.origin?.kind === 'refused-schedule') return;
    if (this.quiet(run.sessionId, run)) return;
    this.owed.add(run.id);
  }

  /**
   * The run's agent acted, and no pause holds the turn: from here on no pause
   * can put it back (§4.7).
   *
   * @param runId - The run.
   */
  noteActed(runId: string): void {
    this.acted.add(runId);
  }

  /**
   * At `turn_end`, inside the transaction that recorded the ending: claim the
   * notice ({@link claim}), and write it now when the agent acted.
   *
   * @param run - The run, as stored after its ending was recorded.
   * @param observed - What the `turn_end` observed.
   */
  atTurnEnd(run: TurnRun, observed: ObservedTurnEnd): void {
    this.claim(run, observed);
    if (this.acted.has(run.id)) this.write(run);
  }

  /**
   * At settle (or a graceful shutdown's end of a turn whose `turn_end` was
   * seen), inside the transaction that ended the run: write the notice it
   * still owes.
   *
   * @param run - The run, as stored after its move to `ended`.
   */
  atSettle(run: TurnRun): void {
    this.write(run);
    this.forget(run.id);
  }

  /**
   * The run owes nothing any more: a pause put its turn back, or it ended.
   *
   * @param runId - The run.
   */
  forget(runId: string): void {
    this.owed.delete(runId);
    this.acted.delete(runId);
  }

  /**
   * Write the notice a run owes, once. A run its runtime refused or failed at
   * settle owes nothing: its error is told instead. One whose agent had acted
   * was told at `turn_end`, before the settle could say so.
   */
  private write(run: TurnRun): void {
    if (!this.owed.has(run.id)) return;
    if (run.ending === 'refused' || run.ending === 'failed') {
      this.owed.delete(run.id);
      return;
    }
    this.effects.insert(turnFinishedNotice(run, run.ending ?? 'completed', this.now()));
    this.owed.delete(run.id);
  }
}
