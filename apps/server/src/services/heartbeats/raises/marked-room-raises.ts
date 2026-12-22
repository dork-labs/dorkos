/**
 * A marked beat's room raises (spec `fewer-asks` §8.2.1). A beat that read words DorkOS can't
 * vouch for posts nothing into a room with anyone outside the team in it: each such room raise
 * is left out, and the refusal is on the record. It is not moved to a report or a message, where
 * a later turn that carries no mark would read the words. A team-only room
 * takes the raise as before, and so does any room from a clean beat. A room that cannot be judged
 * counts as one with outsiders, and with no way to read the mark every beat counts as marked.
 *
 * The mark and the rooms are read through {@link MarkedRaisePort}, which the heartbeats wiring
 * fills, so this domain imports neither.
 *
 * @module services/heartbeats/raises/marked-room-raises
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { EndBeatInput } from '@dorkos/shared/heartbeat-schemas';

/** The beat turn ending, as the capability verified it. */
export interface BeatTurnRef {
  /** The beat chat. */
  sessionId: string;
  /** The agent's home, when DorkOS verified it. */
  agentPath?: string;
}

/** How a held raise from a marked beat was dealt with when it came due. */
export interface HeldRaiseOutcome {
  /** `room` raises are refused; a `note` goes to the owner's DorkOS DM instead. */
  rung: 'room' | 'note';
  outcome: 'refused' | 'rerouted';
}

/** What a marked beat's room raises are judged by. */
export interface MarkedRaisePort {
  /** Whether the turn read words DorkOS can't vouch for. */
  readOutsideWords(sessionId: string, agentPath: string | undefined): boolean;
  /** Record that a room raise was left out, or, with `held`, what became of a held raise. */
  refused(turn: BeatTurnRef, held?: HeldRaiseOutcome): void;
  /** Whether a room has only the team in it. */
  teamOnly(roomId: string): boolean;
  /** Note why a beat's turn in this chat will start marked, for the mark record. */
  beatStartSources?(sessionId: string, sources: readonly ReadMarkSource[]): void;
}

/**
 * Whether a beat counts as marked: it read outside words. Unknown is never clean, so with no port,
 * or no chat to read the mark from, it counts as marked. No switch lifts it: these are kept gates.
 *
 * @param turn - The beat turn.
 * @param port - How the mark is read.
 */
export function beatTurnMarked(turn: BeatTurnRef, port: MarkedRaisePort | undefined): boolean {
  if (!port || turn.sessionId === '') return true;
  return port.readOutsideWords(turn.sessionId, turn.agentPath);
}

/**
 * The raises without any room raise a marked beat may not post, how many were left out, and
 * whether the beat counts as marked. The caller records each one left out once `end_beat` is
 * accepted (`port.refused`), and keeps the mark on the beat's row for what it raised.
 *
 * @param input - The `end_beat` input.
 * @param turn - The beat turn ending.
 * @param port - How the mark and rooms are read; none counts the beat as marked.
 */
export function holdMarkedRoomRaises(
  input: EndBeatInput,
  turn: BeatTurnRef,
  port: MarkedRaisePort | undefined
): { input: EndBeatInput; leftOut: number; marked: boolean } {
  const marked = beatTurnMarked(turn, port);
  if (!marked || !input.raises?.some((raise) => raise.rung === 'room')) {
    return { input, leftOut: 0, marked };
  }
  const raises = input.raises.filter(
    (raise) => raise.rung !== 'room' || teamOnlyRoom(raise.roomId, port)
  );
  return { input: { ...input, raises }, leftOut: input.raises.length - raises.length, marked };
}

/** Whether a room is judged team-only; a room that cannot be judged is not. */
function teamOnlyRoom(roomId: string | undefined, port: MarkedRaisePort | undefined): boolean {
  if (roomId === undefined || port === undefined) return false;
  try {
    return port.teamOnly(roomId);
  } catch {
    return false;
  }
}
