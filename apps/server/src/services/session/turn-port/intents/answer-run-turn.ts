/**
 * The computer face's `answer` (spec `turns-survive-restarts` §3.1,
 * `space-computer-contract` W9): a person's answer to what a run's turn waits
 * on, given to the runtime that turn runs on here. Kept beside
 * `computer-turn-port.ts` (which may not grow), in its own folder.
 *
 * The runtime is asked through `answerAtRuntime` (`lib/computer/answer-at-runtime.ts`),
 * which the space face's fallback for a turn the port did not start asks too,
 * so the mapping from an answer to the runtime's call is written once. Nothing
 * here checks who answered: every caller has already checked the person's
 * proof before it asks the port.
 *
 * @module services/session/turn-port/intents/answer-run-turn
 */
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { answerAtRuntime, type AnswerRuntime } from '../../../../lib/computer/answer-at-runtime.js';
import { runTurnChatOf } from '../run-events.js';

/**
 * The computer face's `answer`, over the runtimes startup hands it.
 *
 * @param runtimeOf - The runtime a chat runs on; without it the face answers nothing.
 * @returns The face's `answer`: `undefined` at once when the run has no turn
 *   running here, so the caller can ask its own runtime without a pause.
 */
export function answerRunTurnWith(
  runtimeOf: ((sessionId: string) => Promise<AnswerRuntime>) | undefined
): (runId: string, interactionId: string, response: TurnAnswer) => Promise<boolean> | undefined {
  return (runId, interactionId, response) => {
    const sessionId = runTurnChatOf(runId);
    if (sessionId === undefined || !runtimeOf) return undefined;
    return runtimeOf(sessionId).then((runtime) =>
      answerAtRuntime(runtime, sessionId, interactionId, response)
    );
  };
}
