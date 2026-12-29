/**
 * The remote computer face (spec `space-computer-contract` §6.1, §5.2; step
 * W15): the computer face for one linked computer, over its channel. The
 * `start_turn` handler asks it, as it asks this Mac's own face.
 *
 * - **`start`** builds the run's prompt blocks at send time (the home's
 *   placement is read then, `prompt-blocks.ts`), then sends the run's rules copy first (`rules.put`, through the
 *   home's `HomeRules`) and waits for its acknowledgement, then the whole
 *   `turn.start`. It answers the computer's answer; `not_sent` when nothing
 *   of the start left (the computer is away, the copy was not acknowledged,
 *   the start does not fit, or the feature is not agreed); and `no_answer`
 *   when the start may have reached the computer but no answer came. After
 *   `no_answer` the handler writes nothing and waits for the computer's
 *   status: it never cancels a run that may be running (§5.2 item 5). A
 *   start sent again for the same attempt, which the computer has not
 *   acknowledged, carries exactly the blocks it first carried, so the
 *   computer's `already_held` rule sees the same start. A run put back in
 *   line is let go first ({@link RemoteComputerFace.release}): its next start
 *   is a new attempt, and renders its blocks fresh.
 * - **`holds`** is answered on the home: from the start's send until the
 *   run's `ended` fact, or its decision after lost contact or a new boot
 *   ({@link RemoteComputerFace.release}).
 * - **`withdraw`** is answered on the home: a run sent to the computer is not
 *   withdrawn (false); one never sent is (true).
 * - **`stop`** and **`answer`** (W16): the per-run stop over `turn.stop`, and
 *   a person's answer to a native ask over `turn.answer`, once, against the
 *   home's own card. `statusApplied` sends what a stop or a rules push still
 *   owes the computer once it is back.
 * - **`isLive`** reads the computer's latest applied status: `live` when it
 *   lists the run as held, `unknown` while the computer is away, the status
 *   is of another boot or a fact is owed, and `not_live` otherwise.
 *   Unknown is treated as live by every caller.
 *
 * @module services/core/hub-relay/remote-face/remote-face
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import type { TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import {
  encodeTurnStartFrame,
  parseTurnStartAnswer,
  type TurnPromptBlocks,
  type TurnStartRun,
} from '@dorkos/shared/wire/turns';
import type { ComputerReportRuns } from '../computer-status/computer-reports.js';
import type { HomeRules, RulesChannel, RulesSendResult } from '../rules-copy/home-rules.js';
import type { RulesCopyRun } from '../rules-copy/rules-signer.js';
import { RELAY_TIMED_OUT } from '../relay-call-errors.js';
import { NativeAnswers, type NativeAnswerDeps } from './native-answer.js';
import { RemoteStops, type StopRules } from './remote-stops.js';

/** Why nothing of a start left the home. */
type RemoteNotSent = 'computer_away' | 'rules_refused' | 'too_large' | 'needs_update' | 'stopped';

/** What a remote start came to. See the module comment. */
export type RemoteStartOutcome =
  | { readonly kind: 'answered'; readonly answer: TurnStartAnswer }
  | { readonly kind: 'not_sent'; readonly why: RemoteNotSent; readonly detail?: RulesSendResult }
  /** `settled`: the computer refused it, or its connection ended, so it is not still on its way. */
  | { readonly kind: 'no_answer'; readonly error: RelayError; readonly settled?: true };

/** Whether a run is live on its computer (§5.2). */
export type RemoteLiveness = 'live' | 'not_live' | 'unknown';

/** What one remote face reads and sends through. */
export interface RemoteFaceDeps {
  /** The computer's live connection, or `null` while it is away. */
  channel(): RulesChannel | null;
  /** The computer's latest applied status, or `null` before its first. */
  latest(): ComputerReportRuns | null;
  /** The home's rules copies. */
  readonly rules: Pick<HomeRules, 'putRules' | 'resendUnacknowledged' | 'dropExpired'> & StopRules;
  /** The computer record's ULID, as its native cards are keyed, or `null` for none (W16). */
  hostId(): string | null;
  /** The home's native cards, or `null` where none are kept (W16). */
  cards: NativeAnswerDeps['cards'];
  /** The home's kept answers (`wire_pending_answers`), or `null`: then nothing is answered (W16). */
  kept: NativeAnswerDeps['kept'];
  /** Told of an answer the computer's restart left unused (W16). */
  unused?: NativeAnswerDeps['unused'];
}

/**
 * What a remote start sends: the request, the run's prompt switches, how to
 * build its text blocks at send time (`buildPromptBlocks`), and its copy's
 * fields.
 */
export interface RemoteStart {
  readonly request: TurnStartRequest;
  readonly promptFacts: TurnStartRun['promptFacts'];
  readonly blocks: () => Promise<TurnPromptBlocks>;
  readonly copy: RulesCopyRun;
  /**
   * Whether a stop was recorded on the run on the home (W16), or the run went
   * back in line since this send began (W17): read once its copy is
   * acknowledged, right before the start leaves. Such a start is never sent.
   */
  readonly stopped?: () => boolean;
  /** Told as the start leaves the home: until then the computer was never asked (W20). */
  readonly onLeaving?: () => void;
}

/** The features a whole start needs. */
const START_FEATURES = ['turn.start', 'turn.start.run'] as const;

/** The computer face for one linked computer. */
export class RemoteComputerFace {
  /** Each run whose start left the home, by the boot it was sent to (`null`: none heard yet). */
  private readonly sent = new Map<string, string | null>();
  /** The blocks each sent run's attempt carried, so a resend of it carries the same. */
  private readonly sentBlocks = new Map<string, TurnPromptBlocks>();
  /** Its stops, and what it owes the computer for those it could not send (W16). */
  private readonly stops: RemoteStops;
  /** Its answers to native asks, kept until the computer answers them (W16). */
  private readonly answers: NativeAnswers;

  /**
   * Build one computer's face.
   *
   * @param deps - The computer's channel, its latest status and the home's rules copies.
   */
  constructor(private readonly deps: RemoteFaceDeps) {
    this.stops = new RemoteStops(deps.rules);
    this.answers = new NativeAnswers({
      hostId: () => deps.hostId(),
      channel: () => deps.channel(),
      latest: () => deps.latest(),
      cards: () => deps.cards(),
      kept: () => deps.kept(),
      ...(deps.unused ? { unused: deps.unused } : {}),
    });
  }

  /**
   * Send a run's copy, then its whole start.
   *
   * @param start - The run's request, prompt facts and copy fields.
   */
  async start(start: RemoteStart): Promise<RemoteStartOutcome> {
    const runId = start.request.runId;
    const blocks = this.sentBlocks.get(runId) ?? (await start.blocks());
    const request: TurnStartRun = {
      op: 'turn.start',
      run: start.request,
      promptFacts: start.promptFacts,
      blocks,
    };
    // Checked before anything is sent: a start that cannot be encoded never leaves.
    if (encodeTurnStartFrame('0', request) === null) return notSent('too_large');
    const channel = this.deps.channel();
    if (channel === null) return notSent('computer_away');
    const put = await this.deps.rules.putRules(channel, start.copy);
    if (!put.ok) return notSent('rules_refused', put);
    // A stop recorded while the copy went out: the start never leaves (W16).
    if (start.stopped?.()) return notSent('stopped');
    this.sent.set(runId, this.deps.latest()?.bootId ?? null);
    this.sentBlocks.set(runId, blocks);
    start.onLeaving?.();
    const answer = await channel.sendControl(
      START_FEATURES,
      (id) => encodeTurnStartFrame(id, request),
      parseTurnStartAnswer
    );
    if (answer.ok) return { kind: 'answered', answer: answer.body as TurnStartAnswer };
    if (answer.error.code === 'needs_update') {
      this.release(runId);
      return notSent('needs_update');
    }
    // Only a start that got no answer in time, its connection still up, may arrive yet.
    const late = answer.error === RELAY_TIMED_OUT;
    return { kind: 'no_answer', error: answer.error, ...(late ? {} : { settled: true }) };
  }

  /**
   * Stop one run, or one item of it, over `turn.stop` (W16, `remote-stops.ts`):
   * the computer's receipt, or `unconfirmed` while it is away or gave no
   * answer, with what the stop still owes sent when it is back.
   *
   * @param runId - The run.
   * @param backgroundWorkId - One item the run registered, for a task stop.
   */
  stop(runId: string, backgroundWorkId?: string): Promise<InterruptReceipt> {
    return this.stops.stop(this.deps.channel(), runId, backgroundWorkId);
  }

  /**
   * Whether this process was asked to stop the whole run (W18): what its stop
   * still owes is this face's. False after the home restarted.
   *
   * @param runId - The run.
   */
  stopTried(runId: string): boolean {
    return this.stops.tried(runId);
  }

  /**
   * Send a person's answer to one native ask of a run, once, against the
   * home's own card (W16, `native-answer.ts`).
   *
   * @param runId - The run.
   * @param interactionId - The ask's id.
   * @param response - The answer; only a tool approval's yes or no crosses.
   * @returns Whether it was taken: applied, or kept to be sent when the computer is back.
   */
  answer(runId: string, interactionId: string, response: TurnAnswer): Promise<boolean> {
    return this.answers.answer(runId, interactionId, response);
  }

  /**
   * A status from the computer was applied: it is back. Send what each stop
   * still owes for a run it holds (`rules.drop` and the stop after a stop while
   * away, the stop again after one lost to a drop), every rules push it never
   * acknowledged, again at its version, and every answer kept for an ask it
   * still lists (W16, D6, D8, D13, D17, D19).
   */
  async statusApplied(): Promise<void> {
    const channel = this.deps.channel();
    const latest = this.deps.latest();
    if (channel === null || latest === null) return;
    await this.stops.back(channel, latest);
    await this.deps.rules.resendUnacknowledged(channel);
    // A background copy past its deadline on the home's clock is dropped there (W17, G13).
    await this.deps.rules.dropExpired(channel);
    await this.answers.statusApplied();
  }

  /**
   * Whether this home holds the run as sent to the computer.
   *
   * @param runId - The run.
   */
  holds(runId: string): boolean {
    return this.sent.has(runId);
  }

  /**
   * Let go of a run still waiting: never one whose start left the home.
   *
   * @param runId - The run.
   * @returns False when its start was sent; true otherwise.
   */
  withdraw(runId: string): boolean {
    return !this.sent.has(runId);
  }

  /**
   * Whether the run is live on the computer, from its latest status.
   *
   * @param runId - The run.
   * @param ownerBootId - The boot the home's record says owns it: a run of an
   *   earlier boot is awaiting its computer, even after this home restarted.
   */
  isLive(runId: string, ownerBootId?: string): RemoteLiveness {
    const latest = this.deps.latest();
    if (this.deps.channel() === null || latest === null) return 'unknown';
    if (latest.held.some((entry) => entry.runId === runId)) return 'live';
    const boot = ownerBootId ?? this.sent.get(runId);
    if (boot !== undefined && boot !== null && boot !== latest.bootId) return 'unknown';
    if (latest.owedMore || latest.owed.includes(runId)) return 'unknown';
    return 'not_live';
  }

  /**
   * The run's `ended` fact arrived, it went back in line, or its decision
   * after lost contact or a new boot was written: the home no longer holds it
   * as sent, and its next start, if any, renders fresh.
   *
   * @param runId - The run.
   */
  release(runId: string): void {
    this.sent.delete(runId);
    this.sentBlocks.delete(runId);
    this.stops.forget(runId);
  }
}

/** A start nothing of which left the home. */
function notSent(why: RemoteNotSent, detail?: RulesSendResult): RemoteStartOutcome {
  return detail === undefined ? { kind: 'not_sent', why } : { kind: 'not_sent', why, detail };
}
