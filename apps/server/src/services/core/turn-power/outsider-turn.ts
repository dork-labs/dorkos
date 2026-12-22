/**
 * Whether a turn is held as one that read words from outside the team, for the gates that keep
 * an outsider's words from reaching people or doing what cannot be undone (DOR-4587): the
 * permission gate (sends, the held actions, permission raises), the destructive cancel window,
 * and the access-grant gate.
 *
 * Two records answer it. The outsider mark rides the turn's level (a network hold, a carried mark,
 * a stranger on a bridged chat, a mini app's post a room turn read). The outside-words note is set
 * on the turn without a mark: a room turn that answered an agent's post relaying outside words,
 * or a chat another chat's words reached after that chat read some (`outside-words.ts`). The note
 * lowers nothing, but these gates hold what the mark holds. Reading the mark alone let a turn
 * woken by a mini app's reply send mail at Full with no card.
 *
 * Unlike `chatReadOutsideWords`, it never reads the launch origin: a chat the owner's own linked
 * Telegram or Slack account started is the owner's, and must not ask before every send.
 *
 * Read from what the server keeps, never from the model.
 *
 * @module services/core/turn-power/outsider-turn
 */
import { roomTurnReadOutsideWords } from './outside-words.js';
import { marksOf } from './turn-levels.js';
import { turnLetOutsideTextThrough } from './chat-outside-words.js';
import type { TurnMarks } from './turn-marks.js';

export { onRunningTurnOutsider } from './running-turn-marks.js';
// What a mark cost, on the record (spec `fewer-asks` §5.2–§5.3): every gate that reads the mark
// here writes its refusal or card through these.
export { recordMarkCard, recordMarkRefused } from './mark-record/mark-outcomes.js';
// What a kept gate's marks are held by (`keptMarksOf`), beside it for the gates that ask it.
export { marksHold } from './turn-marks.js';

/**
 * Whether the turn read words from outside the team: its outsider mark, or the outside-words
 * note on the chat's latest room turn.
 *
 * @param sessionId - The calling chat, from the verified caller; none reads its agent's running marks.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function turnReadOutsideWords(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): boolean {
  if (marksOf(sessionId, agentPath).outsider === true) return true;
  return typeof sessionId === 'string' && sessionId !== '' && roomTurnReadOutsideWords(sessionId);
}

/**
 * Which record says the turn read words from outside the team: its outsider mark, the
 * outside-words note, or neither. For a refusal's audit line, which names the hold (DOR-5023).
 *
 * @param sessionId - The calling chat, from the verified caller.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function outsideWordsHold(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): 'mark' | 'note' | undefined {
  if (marksOf(sessionId, agentPath).outsider === true) return 'mark';
  if (typeof sessionId === 'string' && sessionId !== '' && roomTurnReadOutsideWords(sessionId)) {
    return 'note';
  }
  return undefined;
}

// ── The gates the "Outside text" switch never lifts (spec `fewer-asks` §4, D9) ─────────────
//
// Changes to other agents' schedules or config, writes to setup and extensions folders,
// unattended connector writes, outside sends, and spending stay as they are whatever the switch
// says: a read it let through at Record only or Off counts as marked for them. Every other gate
// follows the switch. `mark-record/__tests__/kept-gates-census.test.ts` names each gate on one
// side or the other.

/**
 * A turn's marks for a gate the switch never lifts: its own, with the outsider mark added when the
 * switch let a read through in it.
 *
 * @param sessionId - The calling chat, from the verified caller; none reads its agent's running marks.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function keptMarksOf(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): TurnMarks {
  const marks = marksOf(sessionId ?? undefined, agentPath);
  if (marks.outsider === true || !turnLetOutsideTextThrough(sessionId, agentPath)) return marks;
  return { ...marks, outsider: true };
}

/**
 * Whether the turn read outside text, for a gate the switch never lifts: its mark, its
 * outside-words note, or a read the switch let through.
 *
 * @param sessionId - The calling chat, from the verified caller; none reads its agent's running marks.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function keptGateHolds(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): boolean {
  return (
    turnReadOutsideWords(sessionId, agentPath) || turnLetOutsideTextThrough(sessionId, agentPath)
  );
}

/**
 * Which record holds the turn, for a gate the switch never lifts: the mark, the outside-words note,
 * a read the switch let through (named as the mark), or none.
 *
 * @param sessionId - The calling chat, from the verified caller.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function keptOutsideWordsHold(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): 'mark' | 'note' | undefined {
  const held = outsideWordsHold(sessionId, agentPath);
  if (held !== undefined) return held;
  return turnLetOutsideTextThrough(sessionId, agentPath) ? 'mark' : undefined;
}
