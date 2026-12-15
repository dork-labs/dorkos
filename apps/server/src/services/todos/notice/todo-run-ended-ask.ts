/**
 * Ask whoever gave a to-do what happens next, once its run ended with the to-do still open
 * (ADR `261214-165920`, DOR-5703): mark it kept, run it again, or drop it. When to ask, and the
 * once-per-run claim, are `turns/todo-run-ended.ts`.
 *
 * This is not the "was it kept?" ask (`todo-confirm.ts`): that one asks the person a promise was
 * made to, after its agent marked it kept. This one comes when a run ends and nobody closed it.
 *
 * - An agent that gave it, still on the team, hears it as a message from the run's own chat, told
 *   to answer with the tools and not by replying: nothing sends an agent a message a reply can't
 *   answer, and a reply would start a turn in the run's chat outside the to-do queue.
 * - The person hears it in the Inbox (`todo.changed`, `run-ended`), for their own to-do, for an
 *   outsider's (the person answers for those), for one whose agent is gone or cannot be reached,
 *   and for one whose words or run carry outside text, which that agent could not answer.
 *
 * The words are DorkOS's own. The to-do is named by its id, never its title: a title can be an
 * outsider's words, and `todos_list` reads it.
 *
 * @module services/todos/notice/todo-run-ended-ask
 */
import type { TodoRow, TodoTurnRow } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import { rowCarriesOutsideWords } from '../todo-authority.js';
import type { TodoChangePayloads } from './todo-change-notifications.js';

/** Who answers an ended run's ask. */
type RunEndedAsked = { kind: 'person' } | { kind: 'agent'; agentId: string };

/** What the ask is built from. */
export interface TodoRunEndedAskDeps {
  /** Whether an id is an agent on this team. */
  isAgent: (id: string) => boolean;
  /** An agent's name, or undefined when the team does not know it. */
  agentName: (id: string) => string | undefined;
  /** An agent's home folder, or undefined when the team does not know it. */
  agentPath: (id: string) => string | undefined;
  /**
   * Whether a message sent from this chat carries a hold on: the chat read outside words, its last
   * turn was held, or nothing vouches for it. Its message would wake the agent in a marked turn,
   * which can neither run the to-do again nor close it.
   */
  chatHolds: (sessionId: string) => boolean;
  /** Raise the Inbox event for the person. */
  notifyPerson: (payload: TodoChangePayloads['todo.changed']) => Promise<void> | void;
  /** Send one message from the run's chat to the agent that gave the to-do. */
  sendToAgent: (
    from: { sessionId: string; agentPath: string },
    toAgentId: string,
    text: string
  ) => Promise<void>;
  /** The clock. Defaults to the system clock. */
  now?: () => Date;
}

/**
 * Who answers: the agent that gave the to-do while it is on the team and can answer, and the
 * person for everything else: their own, an outsider's, one whose agent is gone, and one whose
 * words or run carry outside text. That agent would read the ask in a marked turn, where
 * `todo_run_again` refuses and closing needs a turn DorkOS can vouch for, so nobody would answer.
 *
 * @param todo - The stored to-do.
 * @param turn - The run that ended, by its chat.
 * @param deps - Whether an id is an agent on this team, its home, and whether a chat's message holds.
 */
export function runEndedAsked(
  todo: Pick<TodoRow, 'assignedByKind' | 'assignedBy' | 'agentId' | 'authorityMarks'>,
  turn: Pick<TodoTurnRow, 'sessionId'>,
  deps: Pick<TodoRunEndedAskDeps, 'isAgent' | 'chatHolds' | 'agentPath'>
): RunEndedAsked {
  if (
    todo.assignedByKind === 'agent' &&
    todo.assignedBy !== todo.agentId &&
    deps.isAgent(todo.assignedBy) &&
    !rowCarriesOutsideWords(todo) &&
    turn.sessionId !== null &&
    // The message is sent from the run's agent's home; with none known, nothing can send it.
    todo.agentId !== null &&
    deps.agentPath(todo.agentId) !== undefined &&
    !deps.chatHolds(turn.sessionId)
  ) {
    return { kind: 'agent', agentId: todo.assignedBy };
  }
  return { kind: 'person' };
}

/**
 * The message the agent that gave the to-do reads.
 *
 * @param agentName - The name of the agent that ran it.
 * @param todoId - The to-do.
 * @internal Exported for testing.
 */
export function runEndedAgentText(agentName: string, todoId: string): string {
  return (
    `${agentName} finished a run on the to-do you gave it (${todoId}), and it is still open. ` +
    'It will not run again until you answer. If it is done, mark it kept with todo_update. ' +
    'To have it run again, call todo_run_again. If it is no longer needed, mark it dropped ' +
    'with todo_update and a note saying why. Answer only with those tools, not by replying ' +
    'to this message.'
  );
}

/**
 * Build the ask.
 *
 * @param deps - How to reach the person and an agent.
 * @returns A function that asks about one ended run. It never throws: an ask that fails is logged.
 */
export function createTodoRunEndedAsk(
  deps: TodoRunEndedAskDeps
): (todo: TodoRow, turn: TodoTurnRow) => Promise<void> {
  const now = deps.now ?? (() => new Date());
  const tellPerson = async (todo: TodoRow, agentName: string) => {
    await deps.notifyPerson({
      todoId: todo.id,
      agentId: todo.agentId ?? '',
      agentName,
      change: 'run-ended',
      note: null,
      newDue: null,
      at: now().toISOString(),
    });
  };
  return async (todo, turn) => {
    const agentName = (todo.agentId && deps.agentName(todo.agentId)) || todo.agentId || 'An agent';
    try {
      const asked = runEndedAsked(todo, turn, deps);
      const from = turn.sessionId && todo.agentId ? deps.agentPath(todo.agentId) : undefined;
      if (asked.kind === 'agent' && turn.sessionId && from) {
        try {
          await deps.sendToAgent(
            { sessionId: turn.sessionId, agentPath: from },
            asked.agentId,
            runEndedAgentText(agentName, todo.id)
          );
          return;
        } catch (err) {
          // The ask must reach someone: the person answers when the agent can't be told.
          logger.warn('[todos] could not ask the agent that gave a to-do; asking the person', {
            todoId: todo.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      await tellPerson(todo, agentName);
    } catch (err) {
      logger.warn('[todos] could not ask about a to-do whose run ended', {
        todoId: todo.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
