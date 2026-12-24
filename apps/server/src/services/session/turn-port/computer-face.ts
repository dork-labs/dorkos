/**
 * The computer face's shape, and the one this computer installed at startup
 * (spec `turns-survive-restarts` §3.1). A leaf: the space side reaches the face
 * through here without loading the launch path it wraps
 * (`computer-turn-port.ts`, which startup builds).
 *
 * @module services/session/turn-port/computer-face
 */
import type { BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { HandOverReceipt, HandOverRefusal } from '@dorkos/shared/turn-hand-over';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import type {
  ChatAccountOutRequest,
  ContinueChatAnswer,
  ContinueChatRequest,
  FollowChatAnswer,
  FollowChatRequest,
  TurnAccountFacts,
  TurnAccountFactsQuestion,
} from '@dorkos/shared/turn-account';
import type { TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { LaunchReservation, PreparedLaunch } from '../launch/launch-cap.js';
import type { ExtensionStartHandover } from './extension-start.js';
import type { ComputerPauseAnswer, PauseEntry } from './pause/pause-set.js';

export type { LaunchReservation } from '../launch/launch-cap.js';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';

// Staged for W15 (DOR-5163, specs/space-computer-contract step table, "new child: turn.start"):
// kept for the computer side over the wire. Remove the tags when W15 uses them.
export type {
  /** @public Staged for W15 (DOR-5163). */
  HandOverReceipt,
  /** @public Staged for W15 (DOR-5163). */
  HandOverRefusal,
} from '@dorkos/shared/turn-hand-over';

/** This computer's one-attempt boundary for an already-owned prepared launch. */
interface PreparedComputerPort {
  holdsSlot(reservation: LaunchReservation, owner: { sessionId: string; runId: string }): boolean;
  isOriginalChat(sessionId: string): boolean;
  handOver(request: TurnStartRequest, prepared: PreparedLaunch): Promise<HandOverResult>;
}

/** The computer face's answer, with what this Mac adds for a caller that waits on it. */
export interface HandOverResult {
  answer: TurnStartAnswer;
  /** With `accepted`: what the launch path said. */
  receipt?: HandOverReceipt;
  /** With a refusal at the door: its sentence. */
  refusal?: HandOverRefusal;
  /** Every launch slot filled between admission and the hand-over: the run waits for one. */
  capFull?: true;
}

/** The computer face: what the space face's `start_turn` handler calls. */
export interface ComputerTurnPort extends ComputerLaunchReads {
  /** Private receipt-aware start, only when this computer can verify its own destination. */
  extensionStart?: ExtensionStartHandover;
  /**
   * Take a run, or refuse it.
   *
   * @param request - The run, its words inline, and what admission decided.
   */
  start(request: TurnStartRequest): Promise<TurnStartAnswer>;
  /**
   * {@link start}, answering also what the launch path said: for a caller that
   * waits on the hand-over (a spin-off, the web relay; T6). Absent on a face
   * that has nothing to add.
   *
   * @param request - The run, its words inline, and what admission decided.
   */
  handOver?(request: TurnStartRequest): Promise<HandOverResult>;
  /** A private prepared launch can only use the computer holding its slot. */
  prepared?: PreparedComputerPort;
  /**
   * Let go of a run still waiting in the dispatcher, because its deadline
   * passed. A launch already under way is not touched: that launch ends it.
   *
   * @param runId - The run.
   * @returns False when its launch is under way; true when nothing here holds it now.
   */
  withdraw(runId: string): boolean;
  /**
   * Whether this computer holds the run: waiting, launching or running.
   *
   * @param runId - The run.
   */
  holds(runId: string): boolean;
  /**
   * Take a run's words off the chat's queue, as a person's Remove does: its
   * run is cancelled with the row (`removed`), unless its launch is under way.
   *
   * @param sessionId - The chat.
   * @param runId - The run, whose queue row has the same id.
   * @returns Whether a row was removed.
   */
  removeQueued(sessionId: string, runId: string): boolean;
  /**
   * Stop one run's turn, leaving the chat's queue and every other run alone
   * (§3.1, §3.6); with `backgroundWorkId`, only that one background item of
   * the run, leaving its turn alone (`turn.stop { runId, backgroundWorkId }`).
   *
   * @param runId - The run.
   * @param backgroundWorkId - The runtime's id for one item the run started.
   * @returns The runtime's receipt (ADR 260823-021312), or `undefined` when
   *   the run has nothing running on this computer.
   */
  stop(runId: string, backgroundWorkId?: string): Promise<InterruptReceipt | undefined>;
  /**
   * Give a person's answer to what one run's turn waits on, at the runtime
   * that turn runs on here (§3.1). The caller has already checked the
   * person's proof; this never does. Absent on a face that cannot, and then
   * the caller asks the chat's runtime itself.
   *
   * @param runId - The run.
   * @param interactionId - The ask: a tool call's id, or an elicitation's.
   * @param response - The answer, as plain data.
   * @returns The runtime's answer (false when nothing of that id was waiting),
   *   or `undefined` at once when the run has no turn running on this computer.
   */
  answer?(runId: string, interactionId: string, response: TurnAnswer): Promise<boolean> | undefined;
  /**
   * What this computer knows about the accounts a run could use (DOR-5190):
   * the account it would use, its room, and the accounts it could move to,
   * as plain data the space side's account rule reads. Never throws; nothing
   * known answers `ledger: false`. Absent on a face that knows nothing,
   * which reads the same.
   *
   * @param question - The run's chat, runtime, folder and hinted account.
   */
  accountFacts?(question: TurnAccountFactsQuestion): Promise<TurnAccountFacts>;
  /**
   * Make the new chat an agent's run goes on in when its chat's account cannot
   * take the turn (DOR-5190, admission's `continue`): on the same runtime, with
   * the old chat's settings, marks and saved hold, and its link with a summary
   * of the old chat as the seed. Starts no turn. A move the chat already made
   * that has not started is answered again, so a retry makes no second chat.
   * Never throws: a chat it cannot move answers `refused`. Absent on a face
   * that cannot, and then nothing continues elsewhere.
   *
   * @param request - The chat, and why its account cannot take the turn.
   */
  continueChat?(request: ContinueChatRequest): Promise<ContinueChatAnswer>;
  /**
   * Where an agent's run sent to a chat runs, when that chat's work already went
   * on in a new chat because its account was out (DOR-5190): its automatic
   * moves followed forward, bounded, to a chat the run may write into
   * (`follow-moved-chat.ts`). Never throws. Absent on a face that cannot, and
   * then every run runs where it was sent.
   *
   * @param request - The chat, and what started the run.
   */
  followChat?(request: FollowChatRequest): Promise<FollowChatAnswer>;
  /**
   * A person's own chat whose account is out (DOR-5190): admission refused
   * their turn, and the computer writes the chat's usage limit, the same record
   * a runtime writes when a turn runs into its limit, so the composer offers
   * the continue choices. Never throws.
   *
   * @param request - The chat, its account and when that account is usable again.
   */
  chatAccountOut?(request: ChatAccountOutRequest): Promise<void>;
  /**
   * Stop every background task one chat holds, whichever reply started it
   * ("Stop all background work", DOR-3844). The one per-chat verb on this
   * face. Plain data both ways; a face or runtime that cannot do it answers
   * `unsupported`, never silence and never a count.
   *
   * @param sessionId - The chat.
   */
  stopBackgroundWork(sessionId: string): Promise<BackgroundStopAnswer>;
  /**
   * Whether the chat's runtime still holds background work that may bring a
   * later turn (spec `turns-survive-restarts` §3.4.1, T17b part 2c). Answered
   * in process on this computer. A runtime that cannot say, or a read that
   * fails, answers no: that is how every caller read the runtime's own answer.
   *
   * @param sessionId - The chat.
   */
  holdsBackgroundWork(sessionId: string): Promise<boolean>;
  /**
   * Hold an agent paused on this computer, and stop the named runs it holds
   * (spec `computer-side-starts-alone` §5.6). The space has already written
   * each run's stop request and holds the pause on its own; the answer is
   * information only, keyed by the runs this computer holds. Absent on a face
   * that cannot; the space side's pause holds either way.
   *
   * @param pause - The pause the space decided: plain data, its name and time for words only.
   * @param runIds - The agent's live runs, as the space knows them.
   */
  pause?(pause: PauseEntry, runIds: readonly string[]): Promise<ComputerPauseAnswer>;
  /**
   * Stop holding an agent paused on this computer, because the space lifted it.
   *
   * @param agentId - The agent.
   */
  resume?(agentId: string): void;
}

let installed: ComputerTurnPort | undefined;

/**
 * Wire (or clear) this computer's face at startup.
 *
 * @param port - The face, or `undefined`.
 */
export function setComputerTurnPort(port: ComputerTurnPort | undefined): void {
  installed = port;
}

/** This computer's face, or `undefined` before startup wired it. */
export function getComputerTurnPort(): ComputerTurnPort | undefined {
  return installed;
}
