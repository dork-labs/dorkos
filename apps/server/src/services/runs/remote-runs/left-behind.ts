/**
 * What a waiting run comes to when its chat stays on the computer its agent
 * left (spec `space-computer-contract` §9; step W20). Such a chat takes no more
 * turns, so a run DorkOS started by itself would wait with no end: it ends
 * instead, saying why, and the person hears it once.
 *
 * - **Every kind of start has an answer** in {@link BY_ORIGIN} and
 *   {@link BY_WAKE}, both typed over their whole union, so a new kind does not
 *   compile without one.
 * - **Only once the move is over.** While the agent is being moved the run
 *   waits: the move may bring the agent back to its chat.
 * - **One write.** The run's end and its card share a transaction, which asks
 *   again where the run goes. A run that could not be ended gets no card.
 *
 * @module services/runs/remote-runs/left-behind
 */
import {
  WakeSourceKindSchema,
  type TurnOrigin,
  type WakeSourceKind,
} from '@dorkos/shared/turn-port';
import { keepsWordsInPayload } from '../effects/composer-words.js';
import type { EffectStore, NewEffect } from '../effects/effect-store.js';
import { StartPayloadSchema } from '../effects/start-payload.js';
import {
  approvalLeftBehindNotice,
  chatLeftBehindNotice,
  type UntoldEnding,
} from '../effects/wake-not-delivered.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { LEFT_BEHIND } from '../run-types.js';

/** Which side a chat stays on: this home, or a computer linked to it. */
export type StaysWhere = 'home' | 'computer';

/** What becomes of a waiting run whose chat stays behind. */
type LeftBehindAnswer =
  /** It ends, and the person gets one card. */
  | 'card'
  /** It ends, an approval's yes nobody used is spent, and the person gets one card for that approval. */
  | 'answer'
  /** It ends, and whoever started it says so its own way: its run's row, its sender's answer, a card of its own. */
  | 'own'
  /**
   * Words a person can see wait in the chat, to copy or remove, and a command
   * waits for its caller to take it back. Any other such start ends with a card.
   */
  | 'words'
  /** It waits as before. */
  | 'waits';

/** The answer for a run a wake made, by the wake's source. */
const BY_WAKE: Readonly<Record<WakeSourceKind, LeftBehindAnswer>> = {
  approval: 'answer',
  'hand-back': 'card',
  signin: 'card',
  'ui-action': 'card',
  todo: 'card',
  background: 'card',
  undelivered: 'card',
  watcher: 'card',
  // Its source tells the person when it gets no turn (`refusedScheduleWords`).
  'schedule-refused': 'own',
};

/** The answer for any other run, by what started it. */
const BY_ORIGIN: Readonly<Record<TurnOrigin['kind'], LeftBehindAnswer>> = {
  interactive: 'words',
  'session-relay': 'words',
  'direct-send': 'words',
  'chat-message': 'words',
  'extension-message': 'words',
  'agent-launch': 'words',
  // A room's turn goes to its agent's new seat, which the room gives it.
  room: 'waits',
  // Its run's row says why, and the next run starts a chat where the agent is.
  schedule: 'own',
  heartbeat: 'own',
  // The relay answers the sender.
  'relay-binding': 'own',
  'agent-dm': 'own',
  'outside-sender': 'own',
  // The app's own card (`work-not-started.ts`).
  'extension-start': 'own',
  'refused-schedule': 'own',
  'connector-event': 'card',
  'account-handoff': 'card',
  'account-resume': 'card',
  resume: 'card',
  'watcher-wake': 'card',
  'test-harness': 'card',
};

/** The source of the wake that made a run, from the key both share; `undefined` for any other run. */
function wakeSourceOf(run: Pick<TurnRun, 'startKey'>): WakeSourceKind | undefined {
  const [scheme, kind] = run.startKey?.split(':', 2) ?? [];
  return scheme === 'wake' ? WakeSourceKindSchema.safeParse(kind).data : undefined;
}

/** What ending a run needs of the run record. */
export interface LeftBehindDeps {
  readonly runs: Pick<RunStore, 'transaction' | 'get' | 'listForChat'>;
  readonly effects: Pick<EffectStore, 'insert' | 'openStartOf'>;
  /** A run's words, as the space face reads them (`SpaceTurnPort.wordsOf`), the one reader of kept words. */
  wordsOf(run: TurnRun): string | undefined;
  /** Cancel a run that never started (`StartTurns.cancel`). */
  cancel(runId: string, why: string): boolean;
  /** What becomes of an approval's answer its chat is never told. */
  readonly answers: UntoldAnswers;
  /** The clock, epoch ms. */
  now(): number;
}

/** The approvals' half of ending an answer nobody hears (`core/approvals/retirement/untold-answers.ts`). */
export interface UntoldAnswers {
  /** Spend a yes nobody has used; whether this call spent it. */
  spendUnused(approvalId: string): boolean;
  /** Record how the approval ended, untold. */
  record(answer: { approvalId: string; title: string; ended: UntoldEnding }): void;
}

/**
 * End a waiting run whose chat stays on the computer its agent left, with the
 * person's card when its kind of start owes one.
 *
 * @param deps - The run record.
 * @param runId - The run.
 * @param staysWhere - Where its chat stays, asked now, or `null` when it does not or the agent is still being moved.
 * @returns Whether it was ended here; `false` leaves it as it was.
 */
export function endLeftBehind(
  deps: LeftBehindDeps,
  runId: string,
  staysWhere: () => StaysWhere | null
): boolean {
  return deps.runs.transaction(() => {
    const run = deps.runs.get(runId);
    const where = run?.status === 'queued' ? staysWhere() : null;
    if (!run || where === null) return false;
    const wake = wakeSourceOf(run);
    const answer = wake ? BY_WAKE[wake] : run.origin ? BY_ORIGIN[run.origin.kind] : 'card';
    if (answer === 'waits') return false;
    if (answer === 'words' && keptByCaller(deps, run)) return false;
    // Read before the run's end closes its start.
    const verdict = answer === 'answer' ? verdictOf(deps, run.id) : undefined;
    if (!deps.cancel(run.id, LEFT_BEHIND)) return false;
    if (verdict) {
      const { approvalId, capabilityTitle: title } = verdict;
      const ended = untoldEnding(deps.answers, verdict);
      const card = { sessionId: run.sessionId, approvalId, title, ended };
      deps.effects.insert(approvalLeftBehindNotice(card, deps.now()));
      deps.answers.record({ approvalId, title, ended });
    } else if (answer !== 'own') {
      const what = wake ?? run.origin?.kind ?? 'turn';
      deps.effects.insert(
        leftBehindCard(deps, { sessionId: run.sessionId, what, where }, deps.now())
      );
    }
    return true;
  });
}

/**
 * The person's one card for a turn that can't start because its chat stays on
 * the computer its agent left: one for each kind of start and each such stay.
 *
 * @param deps - The run record.
 * @param chat - The chat, as its runs are kept, what would have started its turn and where it stays.
 * @param now - The clock, epoch ms.
 */
export function leftBehindCard(
  deps: { readonly runs: Pick<RunStore, 'listForChat'> },
  chat: { sessionId: string; what: string; where: StaysWhere },
  now: number
): NewEffect {
  return chatLeftBehindNotice({ ...chat, lastTurn: lastTurnOf(deps, chat.sessionId) }, now);
}

/** The answer an approval's run carries. */
function verdictOf(deps: Pick<LeftBehindDeps, 'effects'>, runId: string) {
  return StartPayloadSchema.safeParse(deps.effects.openStartOf(runId)?.payload).data
    ?.approvalVerdict;
}

/** How an approval ended, for its card: that nothing ran is said only of a yes spent right here. */
function untoldEnding(
  answers: UntoldAnswers,
  verdict: NonNullable<ReturnType<typeof verdictOf>>
): UntoldEnding {
  if (verdict.retirement) return 'renamed';
  if (verdict.outcome !== 'granted') return verdict.outcome;
  return answers.spendUnused(verdict.approvalId) ? 'unused' : 'granted';
}

/**
 * Whether a run's words wait where a person can see them (a queue row, or on
 * their way to one), or it is a command, which its caller takes back at its own bound.
 */
function keptByCaller(deps: Pick<LeftBehindDeps, 'effects' | 'wordsOf'>, run: TurnRun): boolean {
  if (run.queueMessageId !== null) return true;
  const saved: unknown = deps.effects.openStartOf(run.id)?.payload;
  // Only a composer's words are on their way to a row; any other start's are seen by nobody.
  if (run.origin) {
    const chatBox = StartPayloadSchema.safeParse(saved).data?.chatBox;
    const composer = { origin: run.origin, sourceRef: run.sourceRef ?? undefined, chatBox };
    if (keepsWordsInPayload(composer) && deps.wordsOf(run) !== undefined) return true;
  }
  return typeof saved === 'object' && saved !== null && 'commandIntent' in saved;
}

/**
 * The last run of a chat that began, which tells one stay from the next: a
 * chat its agent came back to, and left again after a turn, owes a new card.
 */
function lastTurnOf(
  deps: { readonly runs: Pick<RunStore, 'listForChat'> },
  sessionId: string
): string {
  const began = deps.runs.listForChat(sessionId).filter((run) => run.startedAt !== null);
  return began.at(-1)?.id ?? 'none';
}
