/**
 * A marked beat's room raises (spec `fewer-asks` §8.2.1). A beat that read words DorkOS can't
 * vouch for posts nothing into a room with anyone outside the team in it: each such room raise
 * goes to the manager's next report instead, and the refusal is on the record. A team-only room
 * takes the raise as before, and so does any room from a clean beat. A room that cannot be judged
 * counts as one with outsiders, and with no way to read the mark every beat counts as marked.
 *
 * The mark and the rooms are read through {@link MarkedRaisePort}, which the heartbeats wiring
 * fills, so this domain imports neither.
 *
 * @module services/heartbeats/raises/marked-room-raises
 */
import type { EndBeatInput } from '@dorkos/shared/heartbeat-schemas';

/** The beat turn ending, as the capability verified it. */
export interface BeatTurnRef {
  /** The beat chat. */
  sessionId: string;
  /** The agent's home, when DorkOS verified it. */
  agentPath?: string;
}

/** What a marked beat's room raises are judged by. */
export interface MarkedRaisePort {
  /** Whether the turn read words DorkOS can't vouch for. */
  readOutsideWords(sessionId: string, agentPath: string | undefined): boolean;
  /** Record that a room raise was sent to the report instead. */
  refused(turn: BeatTurnRef): void;
  /** Whether a room has only the team in it. */
  teamOnly(roomId: string): boolean;
}

/**
 * The raises with every room raise a marked beat may not post moved to the next report.
 *
 * @param input - The `end_beat` input.
 * @param turn - The beat turn ending.
 * @param port - How the mark and rooms are read; none counts the beat as marked.
 */
export function holdMarkedRoomRaises(
  input: EndBeatInput,
  turn: BeatTurnRef,
  port: MarkedRaisePort | undefined
): EndBeatInput {
  if (!input.raises?.some((raise) => raise.rung === 'room')) return input;
  if (port && !port.readOutsideWords(turn.sessionId, turn.agentPath)) return input;
  const raises = input.raises.map((raise) => {
    if (raise.rung !== 'room') return raise;
    if (teamOnlyRoom(raise.roomId, port)) return raise;
    port?.refused(turn);
    const { roomId: _roomId, ...rest } = raise;
    return { ...rest, rung: 'report' as const };
  });
  return { ...input, raises };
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
