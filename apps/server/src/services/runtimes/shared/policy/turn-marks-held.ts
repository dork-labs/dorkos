/**
 * What outside words a turn holds, read by the computer side's gates from the turn's rules object
 * (C23b part 3, Security's ruling A). The space keeps the marks and adds each one to the held object
 * as it lands, so a gate that reads here at each call sees a mark placed a moment ago.
 *
 * Read at call time, never kept from the launch. A turn with no object held (a run that lapsed, a
 * caller that names none) counts as marked by everything: these checks only ever hold back.
 *
 * @module services/runtimes/shared/policy/turn-marks-held
 */
import { heldRulesOf } from './turn-chosen-mode.js';

/** A turn, as a gate knows it: every id its chat may go by, and its run. */
export interface MarkedTurn {
  /** The ids the chat may be known by: the runtime's own once known, and the one it was sent under. */
  readonly ids: readonly (string | undefined)[];
  /** The turn's run record (`MessageOpts.runId`). */
  readonly runId: string | undefined;
}

/**
 * Whether the turn carries the outsider mark, the one mark that holds.
 *
 * @param turn - The turn.
 */
export function turnIsMarked(turn: MarkedTurn): boolean {
  return heldRulesOf(turn.ids, turn.runId)?.marks.outsider !== false;
}

/**
 * Whether the turn's chat read words from outside the team by the wider test the status reads use:
 * its mark, a room turn's note, or a launch from a chat binding, an outside sender or an app's event.
 *
 * @param turn - The turn.
 */
export function turnChatReadOutsideWords(turn: MarkedTurn): boolean {
  const rules = heldRulesOf(turn.ids, turn.runId);
  return rules === undefined || rules.marks.outsider || rules.outsideText.chatRead;
}

/**
 * What holds a turn back from a gate the "Outside text" switch never lifts (setup and mini app
 * folders): its mark, the outside-words note, a read the switch let through (named as the mark), or
 * nothing.
 *
 * @param turn - The turn.
 */
export function turnSetupHold(turn: MarkedTurn): 'mark' | 'note' | undefined {
  const rules = heldRulesOf(turn.ids, turn.runId);
  if (rules === undefined || rules.marks.outsider) return 'mark';
  if (rules.outsideText.note) return 'note';
  return rules.outsideText.letThrough ? 'mark' : undefined;
}

/**
 * Whether a process launched now is launched as a marked turn's. A turn is read from its object
 * ({@link turnIsMarked}). A process started only to stage a note has no run, so its chat answers
 * ({@link chatIsMarkedNow}); the gates of the turn that runs in it later read that turn's own object.
 *
 * @param turn - The launch's turn.
 * @param sessionId - The chat.
 */
export function launchIsMarked(turn: MarkedTurn, sessionId: string): boolean {
  return turn.runId === undefined ? chatIsMarkedNow(sessionId) : turnIsMarked(turn);
}

/** What the turn port's holder answers about a chat, handed in at boot. */
interface TurnMarkReads {
  /** Hears a chat's object take the outsider mark; answers how to stop. */
  watch: (sessionId: string, onMarked: () => void) => () => void;
  /** Whether a chat's words are a marked turn's now: what it holds, else what it last held. */
  chatMarked: (sessionId: string) => boolean;
}

let reads: TurnMarkReads | undefined;

/**
 * Hand in the holder's reads. Called once at boot.
 *
 * @param next - The turn port holder's watch and chat read, or `undefined` for none.
 */
export function setTurnMarkReads(next: TurnMarkReads | undefined): void {
  reads = next;
}

/**
 * Whether words joining a chat now join a marked turn, for a steer or a message staged between two
 * turns, which names no run. Unknown counts as marked.
 *
 * @param sessionId - The chat, by any id it goes by.
 */
export function chatIsMarkedNow(sessionId: string): boolean {
  return reads?.chatMarked(sessionId) ?? true;
}

/**
 * Call `onMarked` when the running turn of a chat takes the outsider mark, for a runtime whose folder
 * rules are fixed when the turn launches (Codex, DOR-5023).
 *
 * @param sessionId - The turn's chat.
 * @param onMarked - Called after the mark is in the turn's rules object.
 * @returns Stops watching.
 * @throws When boot wired no watch: a turn nothing can stop must not start.
 */
export function watchTurnMark(sessionId: string, onMarked: () => void): () => void {
  if (!reads) throw new Error('No watch for a turn’s marks is wired.');
  return reads.watch(sessionId, onMarked);
}
