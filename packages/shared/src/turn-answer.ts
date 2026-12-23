/**
 * The `response` of the turn port's `answer(runId, interactionId, response)`
 * (spec `turns-survive-restarts` §3.1; `space-computer-contract` §17.1 item 1,
 * W9): a person's answer to what a turn waits on, as plain data. Kept beside
 * `turn-port.ts`, whose header says `answer`'s argument schemas arrive with its
 * first callers, and which may not grow.
 *
 * Each kind carries exactly what the runtime's own answer methods take today
 * (`approveTool`, `submitAnswers`, `submitElicitation` in `agent-runtime.ts`),
 * so moving a caller onto the port changes nothing the runtime is told. The
 * proof that a person gave it never crosses: it is checked by the caller,
 * before the port is asked (spec `space-computer-contract` §6, "Answers").
 *
 * {@link answerAtRuntime} is the one mapping from an answer to the runtime's
 * call. It lives here, beside the answer it reads, so the computer face, the
 * space face's fallback and a linked Mac's approval share it without one
 * server domain importing another.
 *
 * @module shared/turn-answer
 */
import { z } from 'zod';
import type { AgentRuntime } from './agent-runtime.js';

/**
 * A label for the person who answered, printed verbatim on the receipt.
 * Display text only, never identity: no decision and no audit actor reads it,
 * so a forged one changes nothing but the words on the receipt (W9).
 */
const answeredBy = z.string().optional();

/** A yes or no to one tool call. */
export const ToolTurnAnswerSchema = z
  .object({
    kind: z.literal('tool'),
    approved: z.boolean(),
    alwaysAllow: z.boolean().optional(),
    alwaysAllowBreadth: z.enum(['tool', 'server']).optional(),
    denyReason: z.string().optional(),
    answeredBy,
  })
  .strict();

/** The answers to an AskUserQuestion, by question. */
export const QuestionTurnAnswerSchema = z
  .object({
    kind: z.literal('question'),
    answers: z.record(z.string(), z.string()),
    answeredBy,
  })
  .strict();

/** The response to an MCP server's form. */
export const ElicitationTurnAnswerSchema = z
  .object({
    kind: z.literal('elicitation'),
    action: z.enum(['accept', 'decline', 'cancel']),
    content: z.record(z.string(), z.unknown()).optional(),
    answeredBy,
  })
  .strict();

/** A person's answer to a turn's ask, by kind. */
export const TurnAnswerSchema = z.discriminatedUnion('kind', [
  ToolTurnAnswerSchema,
  QuestionTurnAnswerSchema,
  ElicitationTurnAnswerSchema,
]);

/** A person's answer to a turn's ask. See {@link TurnAnswerSchema}. */
export type TurnAnswer = z.infer<typeof TurnAnswerSchema>;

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
