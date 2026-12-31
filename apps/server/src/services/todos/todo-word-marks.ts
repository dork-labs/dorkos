/**
 * Where a to-do's words came from, and the one check every to-do tool runs before it hands rows
 * back (DOR-4666, Security's rulings of 2026-11-23).
 *
 * - Every write that puts words on a to-do records their marks with it ({@link withWordMarks}):
 *   a note or a delivered link on an agent's own promise included, whatever its state does, while
 *   the promise's power stays as it was. A person's words count as outside only when nobody proved
 *   they are the person.
 * - Every to-do tool marks its caller's turn when a row it hands back carries outside words
 *   ({@link markTurnIfOutside}): the six of them (`todos.*` and `todo_promises.*`) share this one
 *   function, so no two can drift apart, and a census test fails if one is classed otherwise.
 * - Beside the marks, a to-do keeps where its writers' words came from ({@link keepWriterRecord}),
 *   for the records of the chats that read it or run it. That marks nothing.
 *
 * @module services/todos/todo-word-marks
 */
import {
  markCallerTurnOutsider,
  recordCallerReadWork,
} from '../core/capabilities/mark-caller-turn.js';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { CapabilityHandlerContext } from '../core/capabilities/index.js';
import {
  addWorkWords,
  carryWorkWords,
  mergeMarks,
  NO_MARKS,
  noteWorkWriter,
  type TurnMarks,
} from '../core/turn-power/turn-marks.js';
import {
  agentWordsMarks,
  readAuthorityMarks,
  writeAuthorityMarks,
  type TodoActor,
} from './todo-authority.js';
import { speaksAsPerson, type TodoPromiseActor } from './todo-promise-types.js';

/** What the words of the message a to-do was made from carry, as the server read it. */
export interface SourceWords {
  /** The marks its author carries: an outsider's or a teammate's words keep their mark (Must 2). */
  readonly marks: TurnMarks;
  /** Where its words came from, for the records of the chats that get them. */
  readonly passedOn: readonly ReadMarkSource[];
}

/** The outsider mark alone: words DorkOS cannot vouch for. */
const OUTSIDER: TurnMarks = Object.freeze({ outsider: true });

/**
 * The marks an actor's words carry: an agent's turn marks (and the outsider mark when its level is
 * not known), or, for a person, the outsider mark unless they proved who they are.
 *
 * @param actor - Who is writing.
 */
function wordMarksOf(actor: TodoPromiseActor): TurnMarks {
  if (actor.kind === 'agent') return agentWordsMarks(actor.level, actor.marks ?? NO_MARKS);
  return speaksAsPerson(actor) ? NO_MARKS : OUTSIDER;
}

/**
 * A stored `authority_marks` value with an actor's word marks merged in. Only ever adds.
 *
 * @param stored - The row's `authority_marks` column.
 * @param actor - Who wrote the words.
 */
export function withWordMarks(stored: string, actor: TodoPromiseActor): string {
  return writeAuthorityMarks(mergeMarks(readAuthorityMarks(stored), wordMarksOf(actor)));
}

/**
 * Keep, with a to-do, what the chat that just wrote on it passes on: nothing for the proven person,
 * and an unknown source for anyone whose chat nobody knows.
 *
 * @param id - The to-do.
 * @param actor - Who wrote, as the server established it.
 * @param source - The message it was made from, when there is one: its words came from there.
 */
export function keepWriterRecord(id: string, actor: TodoActor, source?: SourceWords): void {
  if (source) addWorkWords('todo', id, source.passedOn);
  if (actor.kind === 'person' && actor.proven) return;
  noteWorkWriter('todo', id, actor.kind === 'agent' ? actor.sessionId : undefined);
}

/**
 * A promise's actor as a to-do's: the promise rule for a person, handed on as `proven`.
 *
 * @param actor - Who wrote.
 * @param sessionId - The chat an agent acts from, when the actor does not name it.
 */
export function writerOf(actor: TodoPromiseActor, sessionId?: string): TodoActor {
  if (actor.kind === 'person') return { kind: 'person', proven: speaksAsPerson(actor) };
  const { agentId, level, marks = NO_MARKS } = actor;
  const chat = actor.sessionId ?? sessionId;
  return { kind: 'agent', agentId, level, marks, ...(chat ? { sessionId: chat } : {}) };
}

/**
 * Copy where a to-do's words came from to the record of the chat its turn runs in.
 *
 * @param id - The to-do.
 * @param chat - The chat.
 */
export function passWriterRecord(id: string, chat: string): void {
  carryWorkWords('todo', id, chat);
}

/**
 * Mark the caller's turn, before the rows reach it, when any to-do it gets back carries outside
 * words. With no way to tell, it marks. Its chat's record takes where the rows' words came from.
 *
 * @param context - The verified call.
 * @param ids - The to-dos the tool hands back.
 * @param carriesOutsideWords - Whether one to-do's words came from outside the team.
 */
export function markTurnIfOutside(
  context: CapabilityHandlerContext,
  ids: readonly string[],
  carriesOutsideWords: ((id: string) => boolean) | undefined
): void {
  if (ids.length === 0) return;
  recordCallerReadWork(context, 'todo', ids);
  if (!carriesOutsideWords || ids.some((id) => carriesOutsideWords(id))) {
    // Stored words: when they first came in is the turn that wrote them's to know (carried).
    markCallerTurnOutsider(context, { kind: 'dorkos-tool', tool: 'todos' }, { carried: true });
  }
}
