/**
 * The computer face's `answer` (spec `turns-survive-restarts` §3.1,
 * `space-computer-contract` W9): a person's answer to what a run's turn waits
 * on, given to the runtime that turn runs on here. Kept beside
 * `computer-turn-port.ts` (which may not grow), in its own folder.
 *
 * This is where a runtime's answer methods are meant to be called: the space
 * face's fallback for a turn the port did not start asks
 * {@link answerAtRuntime} too, so the mapping from an answer to the runtime's
 * call is written once. Nothing here checks who answered: every caller has
 * already checked the person's proof before it asks the port.
 *
 * @module services/session/turn-port/intents/answer-run-turn
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { runTurnChatOf } from '../run-events.js';

/** A runtime's three answer methods. */
export type AnswerRuntime = Pick<
  AgentRuntime,
  'approveTool' | 'submitAnswers' | 'submitElicitation'
>;

/**
 * Give an answer to a chat's runtime, with exactly the options the caller
 * would have passed it itself.
 *
 * @param runtime - The chat's runtime.
 * @param sessionId - The chat, by the id the runtime knows it by.
 * @param interactionId - The ask: a tool call's id, or an elicitation's.
 * @param response - The answer.
 * @returns The runtime's answer: false when nothing of that id was waiting.
 */
export function answerAtRuntime(
  runtime: AnswerRuntime,
  sessionId: string,
  interactionId: string,
  response: TurnAnswer
): boolean {
  switch (response.kind) {
    case 'tool': {
      const { kind: _kind, approved, ...options } = response;
      return runtime.approveTool(sessionId, interactionId, approved, options);
    }
    case 'question': {
      const { kind: _kind, answers, ...options } = response;
      return runtime.submitAnswers(sessionId, interactionId, answers, options);
    }
    case 'elicitation': {
      const { kind: _kind, action, content, ...options } = response;
      return runtime.submitElicitation(sessionId, interactionId, action, content, options);
    }
  }
}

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
