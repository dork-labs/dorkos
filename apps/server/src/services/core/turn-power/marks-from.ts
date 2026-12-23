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
import { recordTurnMarked, rowSessionOf } from './mark-record/mark-record.js';
import { sourceBlocksWriteTo } from './mark-record/source-blocks.js';
import { roomTurnReadOutsideWords } from './outside-words.js';
import { turnReadOutsideWords } from './outsider-turn.js';
import { lastTurnLevelOf } from './turn-levels.js';
import {
  chatEverSources,
  chatReadSources,
  chatStartSources,
  turnStart,
} from './turn-start-marks.js';
import type { SameSourceDecline } from './mark-record/mark-outcomes.js';

export { noteSameSourceDecline } from './mark-record/mark-outcomes.js';

/**
 * Which check keeps one turn's outsider marks from all being explained by a recorded read of
 * connection C, or `undefined` when they all are: it started clean in this process (no
 * continuation or stranger's hold), or, when the caller accepts it, marked only by holds other
 * chats' messages carried with their sources recorded (`carried-sources.ts`, spec `fewer-asks`
 * §8.2); its level is its own (not read from the agent's other running turns); its latest room
 * turn added no outside-words note that start does not explain; and every source is C. For a
 * clean start that is every source its reads recorded this turn. For a carried start it is every
 * source the chat ever read, the carried ones among them, since its earlier turns' words are still
 * in its context. An unsourced mark records an unknown source, so it fails the last check. A turn
 * with no source at all was marked by another chat. The answer names a check, never what was read
 * (spec `fewer-asks` §5.4, gap 7).
 *
 * With the writing agent named, a source the owner trusts for it now also passes the last check
 * (`source-blocks.ts`, §8.2.1 option 1): judged at this call, so a source removed from the list
 * blocks again.
 *
 * @param sessionId - The turn's chat.
 * @param connectionId - The connection C the call writes to.
 * @param acceptCarried - Whether a start a carried hold explains may pass (the same-source write
 *   back only; Security's §8.2 ruling covers nothing else).
 * @param trustFor - The writing agent's home, from its verified identity, to judge trust for (the
 *   same-source write back only); absent, only C passes.
 */
export function markNotFrom(
  sessionId: string,
  connectionId: string,
  acceptCarried = false,
  trustFor?: string
): SameSourceDecline | undefined {
  if (lastTurnLevelOf(sessionId) === undefined) return 'no-level';
  const start = turnStart(sessionId);
  // A marked start counts only when a carried hold with recorded sources alone explains it.
  const carried = start === 'marked' && acceptCarried ? chatStartSources(sessionId) : undefined;
  if (start !== 'clean' && carried === undefined) return 'start-not-clean';
  // That start's launch noted the sender's words; any earlier note put an unknown in the set.
  if (carried === undefined && roomTurnReadOutsideWords(sessionId)) return 'room-note';
  const sources = carried === undefined ? chatReadSources(sessionId) : chatEverSources(sessionId);
  if (sources === undefined) return 'start-not-clean';
  if (sources.length === 0) return 'marked-by-another-chat';
  const other = sources.find((source) =>
    trustFor === undefined
      ? source.kind !== 'connector' || source.connectionId !== connectionId
      : sourceBlocksWriteTo(source, connectionId, trustFor)
  );
  return other ? `other-source:${other.kind}` : undefined;
}

/**
 * Record a write back that passed with no card on a start a carried hold explained (spec
 * `fewer-asks` §8.2, Security's carried write-back ruling): one `turn.marked` row, effect
 * `write-back-carried`, naming connection C, once per turn. Call it only after {@link markNotFrom}
 * found no failing check with `acceptCarried`; a turn that started clean writes nothing, since no
 * hold was carried. Never throws.
 *
 * @param sessionId - The turn's chat.
 * @param agentPath - The writing agent's home, from its verified identity, when known.
 * @param connectionId - The connection C the call wrote to, as the preflight verified it.
 * @param toolkit - C's app, for the row's words.
 */
export function recordCarriedWriteBack(
  sessionId: string,
  agentPath: string | undefined,
  connectionId: string,
  toolkit: string | undefined
): void {
  if (turnStart(sessionId) !== 'marked') return;
  const source = { kind: 'connector', connectionId, ...(toolkit ? { toolkit } : {}) } as const;
  // Under the id its start rows were kept under: a carried start always wrote its `carried` row.
  recordTurnMarked(rowSessionOf(sessionId), agentPath, source, 'write-back-carried');
}

/**
 * Whether every outsider mark on one turn is explained by a recorded read of connection C
 * ({@link markNotFrom} finds no failing check). A turn with no read record does not qualify.
 *
 * @param sessionId - The turn's chat.
 * @param connectionId - The connection C the call writes to.
 */
function everyMarkFrom(sessionId: string, connectionId: string): boolean {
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
