/**
 * The words the to-do promise service speaks in: its refusals, who is acting, what a new promise
 * and a change carry, and what a wake hands its observers. Split from `todo-promise-service.ts` so
 * the service stays under the file-size limit; the service re-exports every one of them.
 *
 * @module services/todos/todo-promise-types
 */
import type { TodoPromise, TodoState } from '@dorkos/shared/todo-promise-schemas';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { TurnMarks } from '../core/turn-power/turn-marks.js';
import type { TodoEstimate } from './timing/todo-wake-plan.js';

/** Why a to-do change was refused. */
export type TodoPromiseErrorCode =
  | 'NOT_FOUND'
  | 'NOT_YOURS'
  | 'NOTHING_TO_CHANGE'
  | 'CONFLICT'
  | 'PAST_DUE'
  | 'NO_AGENT'
  | 'UNKNOWN_AGENT'
  | 'TOO_MANY'
  | 'HELD_DEVICE';

/**
 * The one sentence a person on a network device not let run agents reads when they try to give an
 * agent work (`requireMayGiveAgentWork`); the refusal table sends it as `person_only`.
 */
export const HELD_DEVICE_REFUSAL =
  'Give an agent work at this computer, or let this device run agents.';

/** A refusal, with a stable code and a plain sentence for whoever asked. */
export class TodoPromiseError extends Error {
  /**
   * Build a refusal.
   *
   * @param code - The stable code.
   * @param message - A plain sentence for the caller.
   */
  constructor(
    readonly code: TodoPromiseErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'TodoPromiseError';
  }
}

/** Who is changing a to-do: the agent by its Mesh id, or a person. */
export type TodoPromiseActor =
  | {
      kind: 'agent';
      agentId: string;
      /** The level of the turn it acts from, when known (DOR-3088, Security's Must 3). */
      level?: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'>;
      /** The marks of that turn. */
      marks?: TurnMarks;
      /** The chat it acts from, from the verified caller, when known. */
      sessionId?: string;
    }
  | {
      kind: 'person';
      /**
       * True only for a request carrying the owner's own session cookie and not held by the network
       * hold, or, with no owner account, the person at this computer (`personProof`). A person who
       * did not prove it writes the stranger bound, never
       * `person` authority, unless the install has no owner account (`ownerless`). The owner on a
       * held network device gets no allowance here: an agent's promise is its own ledger (DOR-5070).
       */
      proven?: boolean;
      /**
       * True when the install has no owner account, so nobody can sign in, and the request is at
       * this computer (DOR-3832). Set by the server from its own account store and
       * request classifier, never from a request body.
       */
      ownerless?: boolean;
      /**
       * True when the request is the owner's own sign-in on a network device not let run agents
       * (`heldNetworkOwner`, DOR-5070). Such a person may not change an agent's promise or answer for
       * it (`mayGiveAgentWork`). Set by the server, never from a request body.
       */
      held?: boolean;
    };

/**
 * Whether a person's words on a promise count as the person's own (DOR-3832): proven by the
 * owner's session, or at this computer on an install with no owner account, where there is nobody
 * to prove and the person there is the only person there is. Anything less is the stranger bound.
 *
 * @param actor - The person acting.
 */
export function speaksAsPerson(actor: Extract<TodoPromiseActor, { kind: 'person' }>): boolean {
  return actor.proven === true || actor.ownerless === true;
}

/** What a new to-do carries. */
export interface NewTodoPromise {
  /** What was promised. */
  what: string;
  /** To whom, or omitted. */
  to?: string;
  /** When it is due (ISO 8601), or omitted. Never in the past. */
  dueAt?: string;
  /** The chat it was made in. */
  sourceSessionId?: string;
  /** The room message it was made in. */
  sourceRoomEntryId?: string;
  /**
   * The marks of the turn it was made in (DOR-3036), from that turn's own record. The beat its
   * due date wakes reads the promise, so it carries them on.
   */
  originMarks?: TurnMarks;
  /**
   * The level of the turn it was made in, when known (DOR-3088, Must 1): the promise is held to
   * it. Unknown keeps the agent's own standing, as every promise had before to-dos.
   */
  originLevel?: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'>;
  /**
   * The agent's rough guess of how long the work takes. It is woken to start that long, plus a
   * buffer, before the due time, and once partway to check in (DOR-3034).
   */
  estimate?: TodoEstimate;
}

/** A change to a to-do. */
export interface TodoPromiseChange {
  /**
   * The state it should be in. `open` on an open promise moves its date; on a
   * closed one it reopens it (with a new `dueAt`, or keeping the old one).
   */
  state: TodoState;
  /** A new due date, or null to remove it. Only with state `open`. */
  dueAt?: string | null;
  /** A short note on how it ended or why it moved. */
  note?: string;
  /** With state `kept`: a link to what was delivered (a pull request, a message, a file). */
  delivered?: string;
  /**
   * The state the caller believes it is in now. When given and it differs,
   * the change is refused with `CONFLICT`, so an Undo never reverts a change
   * someone else made since.
   */
  from?: TodoState;
}

/** What observers hear when a to-do comes due. */
export interface TodoPromiseDueEvent {
  /** Always `todo.due`. */
  type: 'todo.due';
  /** The start wake, or the check-in partway to the due time (DOR-3034). */
  phase: 'start' | 'checkin';
  /** The to-do, as read at that moment. */
  todoPromise: TodoPromise;
}

/** Something listening for to-dos coming due. */
export type TodoPromiseObserver = (event: TodoPromiseDueEvent) => void;

/** A promise's last wake for its current date (DOR-3034). */
export interface LastTodoWake {
  /** The start wake, or the check-in. */
  phase: 'start' | 'checkin';
  /** When it came (ISO 8601): part of the beat's key, so each wake is news. */
  at: string;
  /** Whether a person's Not yet caused it. */
  notYet: boolean;
}

/** The audit action for a to-do arriving in each closed state. */
export const CLOSE_ACTION: Record<Exclude<TodoState, 'open'>, string> = {
  kept: 'todo.kept',
  missed: 'todo.missed',
  dropped: 'todo.dropped',
};
