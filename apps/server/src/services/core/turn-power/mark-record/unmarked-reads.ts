/**
 * Which reads of outside text leave the running turn unmarked (spec `fewer-asks` §7.1, §7.2): the
 * one place the mark asks, before {@link markRunningTurnOutsider} places it.
 *
 * - A read from a source the owner trusts (`trusted-sources.ts`), in any turn.
 * - Any other read when the agent's "Outside text" switch is Record only or Off
 *   (`outside-text-switch.ts`), only in a turn whose start this process can place as not a
 *   stranger's (`startTakesOutsideTextSwitch`). A turn a stranger started marks as it always did:
 *   it has its own row, "Turns a stranger starts". So does one nobody can place.
 *
 * Such a read still writes its `turn.marked` row, with what let it through as its effect, and
 * joins the chat's ever-read set as itself, where the carried-hold check judges it at check time
 * (§8.2.1). At Record only, what the turn sends on (room posts, hand-offs, reports, spin-offs)
 * also carries its words, as a marked turn's would (`chatCarriesOutsideWords`). Each read is judged alone, so a turn that also read something else is marked by that.
 *
 * @module services/core/turn-power/mark-record/unmarked-reads
 */
import { noteTrustedRead, type CarriedIn, type ReadMarkSource } from '../live-outsider-turns.js';
import { recordTurnMarked } from './mark-record.js';
import { outsideTextStopFor } from './outside-text-switch.js';
import { noteSwitchRead } from './switch-reads.js';
import { trustedSourceFor } from './trusted-sources.js';
import { startTakesOutsideTextSwitch } from '../turn-start-marks.js';

/**
 * Record a read that leaves the turn unmarked, and say so; `false` when the read marks the turn,
 * which the caller then places.
 *
 * @param sessionId - The conversation, from the verified caller.
 * @param chat - The conversation's first id, where its read record and rows are kept.
 * @param agentPath - The calling agent's home, from its verified identity.
 * @param source - What the read read.
 * @param carried - Whether the words came from another chat's or turn's store, so the read leaves
 *   the chat's first outside time unknown (`live-outsider-turns.ts`).
 */
export function readLeavesTurnUnmarked(
  sessionId: string,
  chat: string,
  agentPath: string | undefined,
  source: ReadMarkSource,
  carried: CarriedIn = false
): boolean {
  const trusted = trustedSourceFor(source, { agentPath });
  if (trusted) {
    recordTurnMarked(chat, agentPath, source, 'trusted', trusted);
    noteTrustedRead(chat, source, carried);
    return true;
  }
  // A stranger's turn follows its own row, never this switch (spec `fewer-asks` §7.1, bar 3), and
  // so does one this process can't place: after a restart, or an id nobody linked.
  if (!startTakesOutsideTextSwitch(sessionId)) return false;
  const stop = outsideTextStopFor(agentPath);
  if (stop === 'ask') return false;
  recordTurnMarked(chat, agentPath, source, stop);
  noteTrustedRead(chat, source, carried);
  // Not a clean turn either way, and saved so a restart can't make it one: the kept gates and
  // what must never trust such a turn ask `turnLetOutsideTextThrough`. At Record only, what the
  // turn sends on still carries it.
  noteSwitchRead(chat, agentPath, stop);
  return true;
}
