/**
 * Agents you made (spec `fewer-asks` §7.3): the list, a person's mark on one
 * agent, and the answer to the one-time question. A slice of the `Transport`
 * (`transport-slices.ts`).
 *
 * @module shared/transport-owner-made
 */
import type {
  AnswerOwnerMadeMovedBody,
  AnswerOwnerMadePromptBody,
  OwnerMadeListResponse,
  OwnerMadeMovedResponse,
  OwnerMadeWriteResponse,
  SetOwnerMadeBody,
} from './permissions/owner-made-api-schemas.js';

/** Read and mark the agents a person made. Only a person can write. */
export interface OwnerMadeTransport {
  /**
   * Every agent, where it came from, whether it counts as made by the owner,
   * and whether to ask the one-time question (`GET /api/permissions/owner-made`,
   * every page joined; `nextCursor` is always null).
   */
  listOwnerMade(): Promise<OwnerMadeListResponse>;

  /**
   * Mark one agent as made by the owner, or not (`PUT /api/agents/:agentId/owner-made`).
   * Marking is a raise, so the owner confirms it first; the request waits on that.
   *
   * @param agentId - The agent's id.
   * @param body - `made`, and the surface it came from.
   */
  setOwnerMade(agentId: string, body: SetOwnerMadeBody): Promise<OwnerMadeWriteResponse>;

  /**
   * Answer "Which of these agents did you make?" once (`POST /api/permissions/owner-made/answer`).
   * Confirming with ticked agents is a raise, so the owner confirms it first.
   *
   * @param body - The answer and the ticked agents.
   */
  answerOwnerMadePrompt(body: AnswerOwnerMadePromptBody): Promise<OwnerMadeWriteResponse>;

  /**
   * Answer the Inbox notice for marked agents that moved (`POST /api/permissions/owner-made/moved`):
   * mark some again, leave the rest. Marking is a raise, so the owner confirms it first.
   *
   * @param body - The agents to mark again, and the agents to leave.
   */
  answerOwnerMadeMoved(body: AnswerOwnerMadeMovedBody): Promise<OwnerMadeMovedResponse>;
}
