/**
 * Who may write each field of a to-do, and who may make each kind of change (DOR-3088, Security's
 * Must 6). Enforced from the stored row, on the server, never from what a caller sends.
 *
 * "The person" always means a PROVEN person (`personProof`). A request that only passed this
 * computer's open gate (any program here could have sent it) may make a to-do, at the stranger
 * bound. On an install with no owner account, where nobody can ever prove the person, it may do
 * one more thing: finish, reopen, note or reorder a to-do assigned to the person, which never
 * starts an agent turn (Security, #3460). With an owner account it may not. It never reassigns,
 * retitles or redates anything, and every change it makes lowers the row to the stranger bound.
 *
 * The owner's sign-in on a network device not let run agents (`held`, DOR-5070) gets that allowance
 * too, but may never give an agent work ({@link mayGiveAgentWork}): otherwise anyone on the
 * network could hand an agent a task (Security, 2026-11-25).
 *
 * @module services/todos/todo-policy
 */
import type { TodoRow } from '@dorkos/db';
import type { TodoActor } from './todo-authority.js';
import { HELD_DEVICE_REFUSAL, TodoPromiseError } from './todo-promise-types.js';

/**
 * Who may write a field:
 *
 * - `server`: DorkOS sets it from its own records. No caller, person or agent, can send it.
 * - `once`: set when the to-do is made, from what the creator chose, and never changed.
 * - `editor`: the person, the assignee, or the agent that made it (`mayEdit`).
 * - `assignee`: the person, or the agent it is assigned to (`mayChangeState`, `mayRank`).
 * - `creator`: the person, or the agent that made it (`mayReassign`).
 */
export type FieldWriter = 'server' | 'once' | 'editor' | 'assignee' | 'creator';

/** A write-policy verdict for every column. A new column without one fails its test. */
export const TODO_FIELD_POLICY: Record<keyof TodoRow, FieldWriter> = {
  id: 'server',
  createdAt: 'server',
  assignedByKind: 'server',
  assignedBy: 'server',
  authority: 'server',
  authorityMarks: 'server',
  originMarks: 'server',
  chainDepth: 'server',
  chainAgents: 'server',
  titleFromSource: 'server',
  sourceAuthor: 'server',
  sourceSessionId: 'server',
  dueNotifiedAt: 'server',
  checkinNotifiedAt: 'server',
  dueSetAt: 'server',
  confirmState: 'server',
  delivered: 'assignee',
  closedAt: 'server',
  sourceRoomEntryId: 'once',
  roomId: 'once',
  toAccount: 'once',
  estimateMinutes: 'once',
  what: 'editor',
  notes: 'editor',
  dueAt: 'editor',
  originalDueAt: 'server',
  scoreDueAt: 'server',
  moveCount: 'server',
  agentId: 'creator',
  ownerAccount: 'creator',
  state: 'assignee',
  note: 'assignee',
  rank: 'assignee',
  // Written only by the move of a work-queue item into a to-do (DOR-5704): a folder is where a
  // turn works, so no caller sets it until a rule says who may.
  folder: 'server',
  brief: 'server',
};

/** The agent a to-do is assigned to, or undefined when a person owns it. */
function assigneeAgent(row: Pick<TodoRow, 'agentId'>): string | null {
  return row.agentId;
}

/** Whether an agent made this to-do. */
function madeBy(row: Pick<TodoRow, 'assignedByKind' | 'assignedBy'>, agentId: string) {
  return row.assignedByKind === 'agent' && row.assignedBy === agentId;
}

/**
 * Whether an actor may change a to-do's state or how it ended: the person, or the agent it is
 * assigned to. An unproven person may only on an install with no owner account,
 * and only on a to-do assigned to the person.
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 */
export function mayChangeState(row: TodoRow, actor: TodoActor): boolean {
  if (actor.kind === 'person') {
    return actor.proven || (actor.ownerless === true && assigneeAgent(row) === null);
  }
  return actor.kind === 'agent' && assigneeAgent(row) === actor.agentId;
}

/**
 * Whether an actor may reassign a to-do: the person, or the agent that made it.
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 */
export function mayReassign(row: TodoRow, actor: TodoActor): boolean {
  if (actor.kind === 'person') return actor.proven;
  return actor.kind === 'agent' && madeBy(row, actor.agentId);
}

/**
 * Whether an actor may edit a to-do's title, notes or due date: the person, the assignee, the
 * agent that made it, or an outsider who made it. An outsider's edit lowers the to-do to the
 * stranger bound (Must 3).
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 */
export function mayEdit(row: TodoRow, actor: TodoActor): boolean {
  if (actor.kind === 'person') return actor.proven;
  if (actor.kind === 'outsider') {
    return row.assignedByKind === 'outsider' && row.assignedBy === actor.id;
  }
  return assigneeAgent(row) === actor.agentId || madeBy(row, actor.agentId);
}

/**
 * Whether an actor may move a to-do in its owner's order: the person, or the agent that owns it,
 * with the same reach for an unproven person as {@link mayChangeState}.
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 */
export function mayRank(row: TodoRow, actor: TodoActor): boolean {
  return mayChangeState(row, actor);
}

/**
 * Whether an actor may give an agent work: make a to-do assigned to an agent, or change or answer
 * for an agent's promise, any of which can wake it. Everyone may but a person on a network device
 * not let run agents (`held`); that person may still make and finish their own to-dos.
 *
 * @param actor - Who is asking.
 */
function mayGiveAgentWork(actor: { readonly kind: string; readonly held?: boolean }): boolean {
  return !(actor.kind === 'person' && actor.held === true);
}

/**
 * Refuse with `HELD_DEVICE` unless {@link mayGiveAgentWork}. Every service that gives an agent work
 * asks here, so the HTTP doors and anything later share one rule and one sentence.
 *
 * @param actor - Who is asking.
 * @throws {TodoPromiseError} `HELD_DEVICE` for a person on a held network device.
 */
export function requireMayGiveAgentWork(actor: {
  readonly kind: string;
  readonly held?: boolean;
}): void {
  if (mayGiveAgentWork(actor)) return;
  throw new TodoPromiseError('HELD_DEVICE', HELD_DEVICE_REFUSAL);
}
