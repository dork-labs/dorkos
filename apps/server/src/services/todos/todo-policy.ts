/**
 * Who may write each field of a to-do, and who may make each kind of change (DOR-3088, Security's
 * Must 6). Enforced from the stored row, on the server, never from what a caller sends.
 *
 * "The person" always means a PROVEN person (`personProof`). On an install with no owner account,
 * the person at this computer is proven with no sign-in (`ownerlessPersonHere`, the owner 2026-12-15).
 * Any other request that only passed this computer's open gate may make a to-do, at the stranger
 * bound. With no owner account it may do one more thing: finish, reopen, note or reorder a to-do
 * assigned to the person, which never starts an agent turn (Security, #3460). With an owner
 * account it may not. It never reassigns, retitles or redates anything, and every change it makes
 * lowers the row to the stranger bound.
 *
 * The owner's sign-in on a network device not let run agents (`held`, DOR-5070) gets that allowance
 * too, but may never give an agent work ({@link mayGiveAgentWork}): otherwise anyone on the
 * network could hand an agent a task (Security, 2026-11-25).
 *
 * A to-do's folder, where its turn works, is set only when it is made, and only by a maker whose
 * to-do carries no mark: the proven person, or an agent in a turn DorkOS can vouch for
 * ({@link mayNameFolder}, DOR-5704). Its brief anyone who may make it may write: the turn reads the
 * person's own as an instruction and anyone else's fenced, as data.
 *
 * @module services/todos/todo-policy
 */
import { isAbsolute } from 'node:path';
import type { TodoRow } from '@dorkos/db';
import { TODO_BRIEF_MAX, TODO_FOLDER_MAX } from '@dorkos/shared/todo-schemas';
import type { TurnMarks } from '../core/turn-power/turn-marks.js';
import { isVouchedAgent, mayNameFolder, type TodoActor } from './todo-authority.js';
import { HELD_DEVICE_REFUSAL, TodoPromiseError } from './todo-promise-types.js';

/**
 * Who may write a field:
 *
 * - `server`: DorkOS sets it from its own records. No caller, person or agent, can send it.
 * - `once`: set when the to-do is made, from what the creator chose, and never changed (except
 *   that a reassignment clears the folder).
 * - `editor`: the person, the assignee, or the agent that made it (`mayEdit`).
 * - `assignee`: the person, or the agent it is assigned to (`mayChangeState`, `mayRank`); the
 *   agent that gave it to another agent may also close it, from a turn DorkOS can vouch for.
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
  // Set when it is made (DOR-5704); a folder only by a maker {@link mayNameFolder} allows, and a
  // reassignment clears it.
  folder: 'once',
  brief: 'once',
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
 * The agent that gave another agent a to-do may also close it, kept or dropped, from a turn DorkOS
 * can vouch for: that is its answer when the to-do's run ends with it still open (DOR-5703). It
 * could already do as much by taking the to-do back and closing it as its own; it may never
 * reopen one, and a marked turn may not close one.
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 * @param to - The state asked for, when the change sets one.
 */
export function mayChangeState(row: TodoRow, actor: TodoActor, to?: TodoRow['state']): boolean {
  if (actor.kind === 'person') {
    return actor.proven || (actor.ownerless === true && assigneeAgent(row) === null);
  }
  if (actor.kind !== 'agent') return false;
  if (assigneeAgent(row) === actor.agentId) return true;
  return (
    (to === 'kept' || to === 'dropped') &&
    assigneeAgent(row) !== null &&
    madeBy(row, actor.agentId) &&
    isVouchedAgent(actor)
  );
}

/**
 * Whether an actor may run a to-do again after its run ended with it still open (DOR-5703): the
 * proven person, for any to-do, or the agent that gave it to another agent, from a turn DorkOS can
 * vouch for, as for closing it. An outsider never may: the person answers for an outsider's to-do,
 * and for one whose agent is gone.
 *
 * @param row - The stored row.
 * @param actor - Who is asking.
 */
export function mayRunAgain(row: TodoRow, actor: TodoActor): boolean {
  if (actor.kind === 'person') return actor.proven;
  return (
    actor.kind === 'agent' &&
    madeBy(row, actor.agentId) &&
    assigneeAgent(row) !== actor.agentId &&
    isVouchedAgent(actor)
  );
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

/**
 * Why a person's request may not pick a folder: it did not carry the owner's own sign-in (a window
 * not signed in, or a held network device), so nothing proves the person sent it.
 */
const FOLDER_NEEDS_SIGN_IN = 'Open DorkOS as the owner on this device to pick a folder.';

/** What a new to-do's folder and brief are checked against: who it is for, and its source's marks. */
interface NewTodoFields {
  readonly assignee:
    { readonly kind: 'agent'; readonly agentId: string } | { readonly kind: 'person' };
  readonly folder?: string;
  readonly brief?: string;
  readonly source?: { readonly marks: TurnMarks };
}

/**
 * A new to-do's folder and brief, checked: a folder only on a to-do an agent works on, only from a
 * maker {@link mayNameFolder} allows, and only as a full path; a brief trimmed, empty read as none.
 * The turn's start checks the folder again, as the agent.
 *
 * @param actor - Who is making it.
 * @param input - What they sent.
 * @throws {TodoPromiseError} `NOT_YOURS` for a folder this maker may not name, or
 *   `NOTHING_TO_CHANGE` for one that is not a full path or a brief that is too long.
 */
export function newTodoFields(
  actor: TodoActor,
  input: NewTodoFields
): { folder: string | null; brief: string | null } {
  const folder = input.folder?.trim() || null;
  const brief = input.brief?.trim() || null;
  if (brief && brief.length > TODO_BRIEF_MAX) {
    throw new TodoPromiseError('NOTHING_TO_CHANGE', 'A brief can be at most 20,000 characters.');
  }
  if (folder === null) return { folder, brief };
  if (input.assignee.kind !== 'agent') {
    throw new TodoPromiseError(
      'NOTHING_TO_CHANGE',
      'A folder is only for a to-do an agent works on.'
    );
  }
  if (!mayNameFolder(actor, input.source?.marks)) {
    throw new TodoPromiseError(
      'NOT_YOURS',
      // A person who did not prove it is told what would let them; anyone else, who may not.
      actor.kind === 'person' && !actor.proven
        ? FOLDER_NEEDS_SIGN_IN
        : 'Only the person, or an agent in a turn DorkOS can vouch for, can set a folder.'
    );
  }
  if (!isAbsolute(folder) || folder.length > TODO_FOLDER_MAX || folder.includes('\0')) {
    throw new TodoPromiseError('NOTHING_TO_CHANGE', 'A folder must be a full path.');
  }
  return { folder, brief };
}

/**
 * Why the agent can't work in a new to-do's folder, asked with its start's own check when the
 * to-do is made, so a bad folder is refused then rather than at every start. Asked only for a maker
 * who may name one and a full path, so nobody else learns anything about a folder by asking.
 *
 * @param check - The start's folder check, by agent id; absent, nothing is asked here.
 * @param actor - Who is making it.
 * @param input - What they sent.
 * @returns The reason, or undefined when the folder passes or was not asked about.
 */
export async function earlyFolderRefusal(
  check: ((agentId: string, folder: string) => Promise<string | undefined>) | undefined,
  actor: TodoActor,
  input: Omit<NewTodoFields, 'brief'>
): Promise<string | undefined> {
  const folder = input.folder?.trim();
  if (!check || !folder || !isAbsolute(folder) || input.assignee.kind !== 'agent') return undefined;
  if (!mayNameFolder(actor, input.source?.marks)) return undefined;
  return check(input.assignee.agentId, folder);
}
