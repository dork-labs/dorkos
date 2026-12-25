/**
 * The space face's `answer(runId, interactionId, response)` for a chat's live
 * turn, whoever started it (spec `turns-survive-restarts` §3.1;
 * `space-computer-contract` §17.1 item 1, W9). Kept beside `turn-port.ts`,
 * which may not grow, as `stop-chat-turn.ts` is.
 *
 * **The person's proof is the caller's, and comes first.** Every caller checks
 * that a person gave this answer (the answers door's bar and network rules, a
 * linked Mac's passkey) before it asks here; nothing here checks it, and
 * nothing here may be reached without it (`space-computer-contract` §6,
 * "Answers": the port never carries an answer weaker than the home would
 * accept itself).
 *
 * A run the port started is answered through the computer face, at the
 * runtime its turn runs on. A turn the port did not start (one its runtime
 * opened by itself) has nothing there to answer, so the caller's own runtime
 * is asked instead, with exactly the call it made before (§3.6 item 3, as for
 * a stop). A run another computer owns is answered there, over `turn.answer`,
 * against the home's own card (W16, `remote-run-face.ts`). Nothing is written on the run: the turn's own `resumed_from_person`
 * fact records that its ask closed.
 *
 * @module services/runs/intents/answer-chat-turn
 */
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { answerAtRuntime, type AnswerRuntime } from '../../../lib/computer/answer-at-runtime.js';
import { getRunRecord } from '../index.js';
import { answerRemoteRun, isRemoteRun } from '../remote-runs/remote-run-face.js';

/**
 * Answer what a chat's live turn waits on, through the turn port, falling back
 * to the chat's runtime for a turn the port did not start. When the fallback is
 * taken the runtime is asked before this returns, with no pause between the
 * caller's last check and the answer.
 *
 * @param sessionId - The chat, by the id its caller knows it by.
 * @param interactionId - The ask: a tool call's id, or an elicitation's.
 * @param response - The answer.
 * @param runtime - The chat's runtime, for a turn the port did not start.
 * @returns The runtime's answer: false when nothing of that id was waiting.
 */
export function answerChatTurn(
  sessionId: string,
  interactionId: string,
  response: TurnAnswer,
  runtime: AnswerRuntime
): Promise<boolean> | boolean {
  // The store reads the chat by any id it has had, and the record hands its
  // runs to the computer face startup wired (`RunRecord.computer`).
  const record = getRunRecord();
  const live = record?.store.liveRunOf(sessionId);
  // A run another computer owns is answered there, against the home's card (W16).
  if (record && live && isRemoteRun(record.store, live.id)) {
    return answerRemoteRun(record.store, live.id, interactionId, response).then((ok) => !!ok);
  }
  const viaPort = live ? record?.computer()?.answer?.(live.id, interactionId, response) : undefined;
  return viaPort ?? answerAtRuntime(runtime, sessionId, interactionId, response);
}

/**
 * Whether a chat's live turn runs on another computer, so its asks are that
 * computer's native asks: a standing yes never crosses to it, and an answer
 * there is a one-time yes or no (W16).
 *
 * @param sessionId - The chat, by the id its caller knows it by.
 */
export function answersOnAnotherComputer(sessionId: string): boolean {
  const record = getRunRecord();
  const live = record?.store.liveRunOf(sessionId);
  return !!(record && live && isRemoteRun(record.store, live.id));
}
