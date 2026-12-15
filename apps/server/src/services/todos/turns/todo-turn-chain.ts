/**
 * The chain a to-do made from a chat continues (Must 5, Security's PR 4 G1), read from the
 * server's own records, never from the caller. Kept out of `todo-turns.ts`, which starts the turns.
 *
 * @module services/todos/turns/todo-turn-chain
 */
import {
  and,
  chatMessages,
  eq,
  sessionStartedBy,
  todoTurns,
  type Db,
  type TodoRow,
} from '@dorkos/db';
import { todoTurnPower, TODO_TURN_MAX_DEPTH } from '../todo-turn-power.js';
import type { TodoParent } from '../todo-service.js';

/**
 * How many hops back {@link todoParentOf} looks for the to-do a chat descends from. A chain longer
 * than this through spin-offs and messages is deeper than any cap lets a to-do go.
 */
const TODO_CHAIN_HOPS = 8;

/** How many chats {@link todoParentOf} reads in all, so a chat many others messaged stays cheap. */
const TODO_CHAIN_CHATS = 64;

/**
 * Read a to-do's stored chain. An unreadable chain is refused rather than read as empty: an empty
 * chain would let the to-do go back to an agent already in it.
 *
 * @param stored - The row's `chain_agents` column.
 */
export function readChain(stored: string): string[] {
  const value: unknown = JSON.parse(stored);
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error('todos.chain_agents is not a list of agent ids');
  }
  return value;
}

/** The chats a chat descends from, with the to-do turns among them. */
interface Ancestry {
  turns: Map<string, { row: TodoRow; agentId: string }>;
  parents: Map<string, { from: string; agentId: string | null }[]>;
  /** True when a limit stopped the walk with chats still unread. */
  cut: boolean;
}

/**
 * The chain a to-do made from a chat continues: the to-do turns that chat descends from. It walks
 * back through every hop a chain can take to reach another agent: a spin-off (`session_start`, via
 * `session_started_by`) and a message one chat sent another (`chat_send`, via `chat_messages`).
 *
 * Every to-do turn found contributes its depth and chain. An agent that sent a message on the way
 * joins the chain only when the chat it sent from itself descends from a to-do turn, so
 * A → B → (a chat B messaged) → A is refused like A → B → A, while an unrelated message into the
 * same chat adds nobody. Undefined for a chat no to-do turn led to.
 *
 * At most {@link TODO_CHAIN_HOPS} hops back and {@link TODO_CHAIN_CHATS} chats in all. A walk cut
 * short by either limit answers the deepest chain, capped, so nothing past the limit can start a
 * fresh one.
 *
 * @param db - The DorkOS database.
 * @param sessionId - The calling chat.
 * @param readTodo - Read a to-do's current row.
 */
export function todoParentOf(
  db: Db,
  sessionId: string,
  readTodo: (id: string) => TodoRow | undefined
): TodoParent | undefined {
  const graph = ancestry(db, sessionId, readTodo);
  if (graph.cut) {
    // The walk ran out before it saw every chat this one descends from, so a to-do turn may lie
    // beyond it. Fail closed (Security's #3460 M1): the deepest chain, and capped.
    const agents = new Set<string>();
    for (const { row, agentId } of graph.turns.values()) {
      for (const id of JSON.parse(row.chainAgents) as string[]) agents.add(id);
      agents.add(agentId);
    }
    return { depth: TODO_TURN_MAX_DEPTH, agents: [...agents], capped: true };
  }
  if (graph.turns.size === 0) return undefined;
  const reaches = new Map<string, boolean>();
  const reachesTurn = (chat: string, path: Set<string>): boolean => {
    const known = reaches.get(chat);
    if (known !== undefined) return known;
    if (graph.turns.has(chat)) return reaches.set(chat, true).get(chat)!;
    if (path.has(chat)) return false;
    path.add(chat);
    const found = (graph.parents.get(chat) ?? []).some((edge) => reachesTurn(edge.from, path));
    path.delete(chat);
    reaches.set(chat, found);
    return found;
  };
  let depth = -1;
  let capped = false;
  const agents = new Set<string>();
  for (const { row, agentId } of graph.turns.values()) {
    depth = Math.max(depth, row.chainDepth);
    for (const id of JSON.parse(row.chainAgents) as string[]) agents.add(id);
    agents.add(agentId);
    const power = todoTurnPower(row);
    if (power.ceiling !== undefined || power.carriedMarks !== undefined) capped = true;
  }
  for (const edges of graph.parents.values()) {
    for (const edge of edges) {
      if (edge.agentId && reachesTurn(edge.from, new Set())) agents.add(edge.agentId);
    }
  }
  return { depth, agents: [...agents], capped };
}

/** The chats a chat descends from, with the to-do turns among them, read from the ledger. */
function ancestry(
  db: Db,
  sessionId: string,
  readTodo: (id: string) => TodoRow | undefined
): Ancestry {
  const turns: Ancestry['turns'] = new Map();
  const parents: Ancestry['parents'] = new Map();
  const seen = new Set<string>([sessionId]);
  let frontier = [sessionId];
  let cut = false;
  for (let hop = 0; hop < TODO_CHAIN_HOPS && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const chat of frontier) {
      const turn = db
        .select({ todoId: todoTurns.todoId, agentId: todoTurns.agentId })
        .from(todoTurns)
        .where(and(eq(todoTurns.sessionId, chat), eq(todoTurns.status, 'started')))
        .get();
      const row = turn ? readTodo(turn.todoId) : undefined;
      if (turn && row) turns.set(chat, { row, agentId: turn.agentId });
      const edges = parentEdges(db, chat);
      parents.set(chat, edges);
      for (const edge of edges) {
        if (seen.has(edge.from)) continue;
        if (seen.size >= TODO_CHAIN_CHATS) {
          cut = true;
          continue;
        }
        seen.add(edge.from);
        next.push(edge.from);
      }
    }
    frontier = next;
  }
  return { turns, parents, cut: cut || frontier.length > 0 };
}

/** The chats one chat came from: the chat that spun it off, and every chat that messaged it. */
function parentEdges(db: Db, chat: string): { from: string; agentId: string | null }[] {
  const spawner = db
    .select({ from: sessionStartedBy.startedBySessionId })
    .from(sessionStartedBy)
    .where(eq(sessionStartedBy.sessionId, chat))
    .get();
  const senders = db
    .select({ from: chatMessages.fromSessionId, agentId: chatMessages.fromAgentId })
    .from(chatMessages)
    .where(eq(chatMessages.toSessionId, chat))
    .all();
  return [
    ...(spawner?.from ? [{ from: spawner.from, agentId: null }] : []),
    ...senders.flatMap((sender) =>
      sender.from ? [{ from: sender.from, agentId: sender.agentId ?? null }] : []
    ),
  ];
}
