/**
 * The one mapping from a person's answer (`TurnAnswer`) to a runtime's own
 * answer call (spec `space-computer-contract` W9). The computer face's answer
 * (`services/session/turn-port/intents/answer-run-turn.ts`), the space face's
 * fallback for a turn the port did not start (`services/runs/intents/answer-chat-turn.ts`)
 * and a linked Mac's approval before start-up wires the port
 * (`services/core/session-relay/live-deps.ts`) all ask a runtime through it.
 *
 * Kept here, outside every service domain, so those three share it without one
 * domain importing another. Only the server reads it, so it is not in
 * `@dorkos/shared`. The W9 census (`services/runs/__tests__/turn-intents-census.test.ts`)
 * counts each call of it as a direct runtime call.
 *
 * @module lib/computer/answer-at-runtime
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';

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
