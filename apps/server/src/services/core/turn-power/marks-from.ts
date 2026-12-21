/**
 * Whether a turn's outsider marks all come from reads of one connected account (DOR-4794). Two prompt
 * kinds ask it: a write back to the one app a turn read (`should-ask.ts`), and an agent's Linear
 * allowance (`agent-allowance.ts`, Security's condition 3 on switching it on, DOR-5645), so both
 * read a mark the same way.
 *
 * Fails closed: sources live in memory beside the read record only (`live-outsider-turns.ts`). A
 * mark a turn started with (a carried mark, a continuation, a network hold, a stranger's message)
 * has no source, a restart forgets every source, and a read that named no source is unknown. Each
 * of those asks.
 *
 * @module services/core/turn-power/marks-from
 */
import { sourceKey } from './live-outsider-turns.js';
import { roomTurnReadOutsideWords } from './outside-words.js';
import { turnReadOutsideWords } from './outsider-turn.js';
import { lastTurnLevelOf } from './turn-levels.js';
import { chatReadSources, turnStart } from './turn-start-marks.js';
import type { SameSourceDecline } from './mark-record/mark-outcomes.js';

export { noteSameSourceDecline } from './mark-record/mark-outcomes.js';

/**
 * Which check keeps one turn's outsider marks from all being explained by a recorded read of
 * connection C, or `undefined` when they all are: it started clean in this process (no carried
 * mark, continuation or hold), its level is its own (not read from the agent's other running
 * turns), its latest room turn added no outside-words note, and every source its reads recorded is
 * C. An unsourced mark records an unknown source, so it fails the last check. A turn with no read
 * record of its own was marked by another chat. The answer names a check, never what was read
 * (spec `fewer-asks` §5.4, gap 7).
 *
 * @param sessionId - The turn's chat.
 * @param connectionId - The connection C the call writes to.
 */
export function markNotFrom(
  sessionId: string,
  connectionId: string
): SameSourceDecline | undefined {
  if (lastTurnLevelOf(sessionId) === undefined) return 'no-level';
  if (turnStart(sessionId) !== 'clean') return 'start-not-clean';
  if (roomTurnReadOutsideWords(sessionId)) return 'room-note';
  const sources = chatReadSources(sessionId);
  if (sources.length === 0) return 'marked-by-another-chat';
  const other = sources.find(
    (source) => source.kind !== 'connector' || source.connectionId !== connectionId
  );
  return other ? `other-source:${other.kind}` : undefined;
}

/**
 * Whether every outsider mark on one turn is explained by a recorded read of connection C
 * ({@link markNotFrom} finds no failing check). A turn with no read record does not qualify.
 *
 * @param sessionId - The turn's chat.
 * @param connectionId - The connection C the call writes to.
 */
export function everyMarkFrom(sessionId: string, connectionId: string): boolean {
  return markNotFrom(sessionId, connectionId) === undefined;
}

/**
 * Whether a turn is unmarked, or marked only by reads of connection C ({@link everyMarkFrom}).
 * Unmarked counts only for a turn this process recorded: an id with no level of its own would
 * read through the agent's running turns, which a caller with no agent path cannot see, so it
 * must pass {@link everyMarkFrom} instead.
 *
 * @param sessionId - The turn's chat.
 * @param agentPath - The calling agent's home, from its verified identity.
 * @param connectionId - The connection C the call writes to.
 */
export function unmarkedOrMarkedOnlyFrom(
  sessionId: string,
  agentPath: string | undefined,
  connectionId: string
): boolean {
  const recorded = lastTurnLevelOf(sessionId) !== undefined;
  if (recorded && !turnReadOutsideWords(sessionId, agentPath)) return true;
  return everyMarkFrom(sessionId, connectionId);
}

/**
 * The sources of a chat's outsider marks this turn, as keys for an audit line (`connector:<id>`,
 * or the kind): never an argument, never what was read.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function markSourceKeysOf(sessionId: string): string[] {
  return chatReadSources(sessionId).map(sourceKey);
}
