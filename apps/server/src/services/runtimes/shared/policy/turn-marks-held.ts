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
import type { TurnRules } from '@dorkos/shared/turn-rules';
import { heldRulesOf } from './turn-chosen-mode.js';

/** A turn, as a gate knows it: every id its chat may go by, and its run. */
export interface MarkedTurn {
  /** The ids the chat may be known by: the runtime's own once known, and the one it was sent under. */
  readonly ids: readonly (string | undefined)[];
  /** The turn's run record (`MessageOpts.runId`). */
  readonly runId: string | undefined;
  /** Set for a launch that only stages a note, which has no run: read this instead of a held object. */
  readonly staged?: StagedLaunch;
}

/** What the space says of a launch with no run ({@link stagedLaunch}). */
export interface StagedLaunch {
  /** The rules the chat's next turn would start with; none when the space could not say. */
  readonly rules: TurnRules | undefined;
}

/**
 * The rules one turn, or one launch that only stages a note, is read from right now.
 *
 * @param turn - The turn.
 */
export function rulesOfTurn(turn: MarkedTurn): TurnRules | undefined {
  return turn.staged ? turn.staged.rules : heldRulesOf(turn.ids, turn.runId);
}

/**
 * Whether the turn carries the outsider mark, the one mark that holds.
 *
 * @param turn - The turn.
 */
export function turnIsMarked(turn: MarkedTurn): boolean {
  return rulesOfTurn(turn)?.marks.outsider !== false;
}

/**
 * Whether the turn's chat read words from outside the team by the wider test the status reads use:
 * its mark, a room turn's note, or a launch from a chat binding, an outside sender or an app's event.
 *
 * @param turn - The turn.
 */
export function turnChatReadOutsideWords(turn: MarkedTurn): boolean {
  const rules = rulesOfTurn(turn);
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
  const rules = rulesOfTurn(turn);
  if (rules === undefined || rules.marks.outsider) return 'mark';
  if (rules.outsideText.note) return 'note';
  return rules.outsideText.letThrough ? 'mark' : undefined;
}

/** A process started only to stage a note, as the space is asked about it. */
export interface StagedLaunchRequest {
  /** Every id the chat may go by; the one it was addressed by is last. */
  readonly ids: readonly (string | undefined)[];
  /** Where the chat stands, for whose identity its tools carry. */
  readonly cwd: string;
}

/** What the turn port's holder and the space answer about a chat, handed in at boot. */
interface TurnMarkReads {
  /** Hears a chat's object take the outsider mark; answers how to stop. */
  watch: (sessionId: string, onMarked: () => void) => () => void;
  /** Whether a chat's words are a marked turn's now: what it holds, else what it last held. */
  chatMarked: (sessionId: string) => boolean;
  /** The rules the chat's next turn would start with, for a launch with no run. */
  staged: (launch: StagedLaunchRequest) => Promise<TurnRules | undefined>;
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
 * What a process started only to stage a note is launched with. It has no run, so it holds no
 * object; but the chat's next message runs in it, and a launch one relaunch pin apart from that
 * message's replaces the process and loses the note (NOTES.md, `toolSurface`). So the space builds
 * the rules that message would start with. Used for the launch only: nothing holds them, and the
 * next turn's gates read its own object. With no answer the launch shows no tool and is held.
 *
 * @param launch - The chat and where it stands.
 */
export async function stagedLaunch(launch: StagedLaunchRequest): Promise<StagedLaunch> {
  return { rules: await reads?.staged(launch).catch(() => undefined) };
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
