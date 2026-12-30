/**
 * What every device reads of a chat's runs (spec `turns-survive-restarts`
 * §4.6, DOR-5212): the list the `run_update` event, the session snapshot and
 * `GET /api/sessions/:id/runs` all carry, and the announcer that puts it on
 * the chat's stream after every change of a run.
 *
 * Read from the record, never rebuilt from the stream: a turn whose process
 * died reads as ended, with its line, on every window. The list holds runs and
 * their lines only, never a turn's words (§4.1); a restored draft's words stay
 * in its queue row and ride `queue_update`.
 *
 * Emitted from here, never from turn code (§3.4): the computer face only
 * carries the event to the chat's stream (`emitRunUpdate`).
 *
 * @module services/runs/run-view
 */
import { LIVE_RUN_STATUSES, type ChatRun, type RunNotice } from '@dorkos/shared/run-schemas';
import { ACCOUNT_WAIT_ENDED } from '@dorkos/shared/turn-account';
import { wordsWaitInComposer } from '@dorkos/shared/turn-command-intent';
import { logger } from '../../lib/logger.js';
import { chatKeyOf, emitRunUpdate, waitingRowOrder } from '../session/turn-port/index.js';
import type { EffectStore } from './effects/effect-store.js';
import { hasPendingExtensionStop } from './run-stops.js';
import type { RestartDecision, RunStore, TurnRun } from './run-store.js';
import type { remoteRunLiveness } from './remote-runs/remote-run-face.js';
import { hostOfRemoteOwner, isRemoteRunOwner } from './wire-receipts/remote-owner.js';

/** The name the home gave a computer, by its `dork:host:` reference, or `undefined`. */
let computerNameOf: (hostRef: string) => string | undefined = () => undefined;

/**
 * Install how a run's line names the other computer it ran on: the home's own
 * record of it (W17). Startup calls it once.
 *
 * @param names - The name the home gave a computer, by its `dork:host:` reference.
 */
export function installRunComputerNames(names: (hostRef: string) => string | undefined): void {
  computerNameOf = names;
}

/** With no read supplied, a run another computer owns is one the home cannot hear about. */
const UNHEARD: typeof remoteRunLiveness = (runs, runId) =>
  isRemoteRunOwner(runs.get(runId)?.ownerEpoch ?? null) ? 'unknown' : undefined;

let livenessOf = UNHEARD;

/**
 * Install how a run's line asks whether a run on another computer is live
 * there (`remoteRunLiveness`, W17). A home's startup supplies it, so the view
 * loads no routing code; `null` withdraws it.
 *
 * @param read - The home's read of a run's liveness.
 */
export function installRunLiveness(read: typeof remoteRunLiveness | null): void {
  livenessOf = read ?? UNHEARD;
}

const LIVE: ReadonlySet<string> = new Set(LIVE_RUN_STATUSES);

/** The line each decision of recovery's shows (§7.4); a quiet one shows none. */
const LINES: Partial<Record<RestartDecision, RunNotice>> = {
  continued: 'restart_continued',
  not_resumable: 'restart_stopped',
  waited_on_you: 'restart_waited_on_you',
  chain_cap: 'restart_chain_cap',
};

/**
 * The line a person sees about a run's ending (§7.4), or `null`. Only for a
 * run that ended `process_died` or `shutdown` (§7.1's restart endings):
 *
 * - once recovery decided it (§7.3), the line its decision names;
 * - before then, `restart_stopped` when nothing continues it, which the
 *   record can already prove.
 *
 * Never, before a decision:
 *
 * - for a run ended from `started` (`delivery: unknown`): the runtime may not
 *   have read its words, so a person's message comes back as a restored
 *   draft with its own line (§7.3, step 4), not "send a message to continue";
 * - for a run this boot owned: this process never restarted, so the line
 *   would be false (a write that failed leaves a run with no owner here).
 *
 * @param run - The run.
 * @param continued - Whether a later run continues it.
 * @param epoch - This boot's epoch.
 */
function noticeOf(run: TurnRun, continued: boolean, epoch: string): RunNotice | null {
  const finished = run.status === 'ended' || run.status === 'settled';
  const remote = remoteNoticeOf(run, finished);
  if (remote !== undefined) return remote;
  const restarted = run.ending === 'process_died' || run.ending === 'shutdown';
  if (!finished || !restarted) return null;
  const decided = run.endingDetail.restart;
  if (run.recoveryDecidedAt !== null) return decided ? (LINES[decided] ?? null) : null;
  const shown = !continued && run.endingDetail.delivery !== 'unknown' && run.ownerEpoch !== epoch;
  return shown ? 'restart_stopped' : null;
}

/**
 * The line for a run another computer ran (W17), or `undefined` for a run of
 * this computer. Its words come back as a draft with their own line when they
 * never reached the agent, so only a reply under way shows lost contact.
 */
function remoteNoticeOf(run: TurnRun, finished: boolean): RunNotice | null | undefined {
  if (hostOfRemoteOwner(run.ownerEpoch) === null) return undefined;
  if (!finished) return null;
  // Words that never reached the agent come back as a draft, whose line says why.
  if (run.deliveredAt === null) return null;
  if (run.ending === 'lost_contact') return 'lost_contact_unknown';
  if (run.ending === 'process_died') return 'computer_restarted';
  return null;
}

/**
 * Whether a run was a message sent into its chat, cancelled because its time
 * to start ran out: past its `not_after`, or past the longest wait for an
 * account with room. Which starts are such messages is
 * {@link wordsWaitInComposer}'s answer: the rest (a schedule, a beat, a
 * room's turn, a carry-on) wait at their source, which tells its own way. A
 * continuation recovery opened copies an origin but carries no message.
 */
function waitedTooLong(run: TurnRun): boolean {
  if (run.openedBy !== 'caller' || !run.origin) return false;
  if (!wordsWaitInComposer({ origin: run.origin })) return false;
  const why = run.endingDetail.cancelledBecause;
  return why === 'expired' || why === ACCOUNT_WAIT_ENDED;
}

/**
 * One run as every device reads it.
 *
 * @param run - The run.
 * @param place - Its 1-based place among the chat's waiting runs, when it waits.
 * @param notice - Its line, if it has one.
 */
function viewOf(run: TurnRun, place: number | null, notice: RunNotice | null): ChatRun {
  const host = hostOfRemoteOwner(run.ownerEpoch);
  const computerName = host === null ? undefined : computerNameOf(host);
  return {
    id: run.id,
    chatSeq: run.chatSeq,
    status: run.status,
    openedBy: run.openedBy,
    attempt: run.attempt,
    waitReason: run.waitReason,
    queueMessageId: run.queueMessageId,
    queuePosition: place,
    waitingOnPerson: run.waitingOnPerson,
    ending: run.ending,
    notice,
    runtimeTurnRef: run.runtimeTurnRef,
    warnings: run.warnings,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    ...(computerName !== undefined ? { computerName } : {}),
    ...(host !== null ? { onAnotherComputer: true as const } : {}),
  };
}

/**
 * A chat's runs as every device reads them, oldest first: its live run, its
 * waiting runs and, while nothing is live, the run that ended last (so its
 * ending and line show until the next turn starts). An earlier original
 * remains visible while its computer still owes Stop confirmation. A message
 * that waited too long to start shows, with its line, while it is the chat's
 * newest run and no listed run has a line it would hide; any other cancelled
 * run is not listed. A waiting run's place is
 * derived now (§4.6): its queue row's order, else the order of its chat's
 * waiting starts, which are behind every row.
 *
 * @param runs - The run store.
 * @param effects - The outbox, for the order of waiting starts.
 * @param chatId - The chat, by any id it answers to.
 */
export function chatRunsOf(runs: RunStore, effects: EffectStore, chatId: string): ChatRun[] {
  const { open, lastEnded, continued, lastCancelled } = runs.shownRunsOf(chatId);
  const key = chatKeyOf(chatId);
  const rows = waitingRowOrder(chatId);
  const keyed = effects.openStartRunsOf(key);
  // A run whose words will become a queue row waits unkeyed until it is handed
  // over (a full machine holds it first, T6): it follows the keyed ones.
  const unkeyed = open
    .filter((run) => run.status === 'queued' && run.queueMessageId === null)
    .map((run) => run.id)
    .filter((id) => !keyed.includes(id));
  const starts = [...keyed, ...unkeyed];
  const placeOf = (run: TurnRun): number | null => {
    if (run.status !== 'queued') return null;
    if (run.queueMessageId !== null) {
      const row = rows.indexOf(run.queueMessageId);
      return row === -1 ? null : row + 1;
    }
    const start = starts.indexOf(run.id);
    return start === -1 ? null : rows.length + start + 1;
  };
  const pendingStop = (run: TurnRun): RunNotice | null =>
    hasPendingExtensionStop(runs, run)
      ? 'extension_stop_pending'
      : LIVE.has(run.status) && livenessOf(runs, run.id) === 'unknown'
        ? 'waiting_on_computer'
        : null;
  const shown = open.map((run) => viewOf(run, placeOf(run), pendingStop(run)));
  const earlier = runs.intents?.()?.pendingEndedStop(key);
  const pending = earlier && hasPendingExtensionStop(runs, earlier) ? earlier : undefined;
  if (pending) shown.push(viewOf(pending, null, 'extension_stop_pending'));
  if (lastEnded && lastEnded.id !== pending?.id && !open.some((run) => LIVE.has(run.status))) {
    shown.push(viewOf(lastEnded, null, noticeOf(lastEnded, continued, runs.epoch)));
  }
  const lineShown = shown.some((run) => run.notice !== null);
  if (lastCancelled && !lineShown && waitedTooLong(lastCancelled)) {
    shown.push(viewOf(lastCancelled, null, 'waited_too_long'));
  }
  return shown.sort((a, b) => a.chatSeq - b.chatSeq);
}

/**
 * Puts a chat's runs on its stream as `run_update` after they change, once
 * per chat per tick: the changes one transaction makes go out as one event,
 * read after it commits, so a rolled-back change is never announced. A
 * change is a status move, a run created, a column annotated (an ask opening
 * or closing, an ending at `turn_end`, a queue row taken), runs moved to
 * another chat, or the chat's queue reordered (a waiting run's place).
 */
export class RunAnnouncer {
  private readonly due = new Set<string>();

  /**
   * Announce through `view`.
   *
   * @param view - The chat's runs as every device reads them.
   */
  constructor(private readonly view: (chatKey: string) => ChatRun[]) {}

  /**
   * A chat's runs changed: announce them after this tick.
   *
   * @param chatKey - The chat, by the id its queue rows are kept under.
   */
  changed(chatKey: string): void {
    if (this.due.size === 0) queueMicrotask(() => this.flush());
    this.due.add(chatKey);
  }

  /** Announce every chat a change touched. Never throws. */
  private flush(): void {
    const chats = [...this.due];
    this.due.clear();
    for (const chatKey of chats) {
      try {
        emitRunUpdate(chatKey, () => this.view(chatKey));
      } catch (err) {
        logger.warn('[runs] could not announce a chat’s runs', {
          chatKey,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}
