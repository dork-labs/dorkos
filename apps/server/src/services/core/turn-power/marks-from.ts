/**
 * Whether a turn's outsider marks all come from reads of one connected account (DOR-4794). Two prompt
 * kinds ask it: a write back to the one app a turn read (`should-ask.ts`), and an agent's Linear
 * allowance (`agent-allowance.ts`, Security's condition 3 on switching it on, DOR-5645), so both
 * read a mark the same way.
 *
 * Fails closed: sources live in memory beside the read record only (`live-outsider-turns.ts`). A
 * mark a turn started with (a carried mark, a continuation, a network hold, a stranger's message)
 * has no source, a restart forgets every source, and a read that named no source is unknown. Each
 * of those asks. The one exception is the same-room reply rule, whose facts survive a restart in
 * `session_own_room` and `room_own_reply` (`mark-record/own-room-words.ts`).
 *
 * @module services/core/turn-power/marks-from
 */
import { sourceKey } from './live-outsider-turns.js';
import { recordTurnMarked, rowSessionOf } from './mark-record/mark-record.js';
import { carriedSourceKey } from './mark-record/mark-source.js';
import { sourceBlocksWriteTo, trustedEntryNow } from './mark-record/source-blocks.js';
import { postsSwitchReadDraft, switchReadPlaces } from './mark-record/switch-reads.js';
import { firstIdOf } from './chat-outside-words.js';
import { roomTurnReadOutsideWords } from './outside-words.js';
import { callIsMarked } from './running-turn-marks.js';
import { isOwnRoomSource } from './mark-record/own-room-words.js';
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
function markNotFrom(
  sessionId: string,
  connectionId: string,
  acceptCarried = false,
  trustFor?: string
): SameSourceDecline | undefined {
  if (lastTurnLevelOf(sessionId) === undefined) return 'no-level';
  // A call decided as marked names no source for its mark (`running-turn-marks.ts`).
  if (callIsMarked(sessionId)) return 'start-not-clean';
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

/** What a write back to connection C finds in one turn the call names. */
export type WriteBackHold = 'none' | 'passes' | SameSourceDecline;

/**
 * Whether one turn's outside text all came from connection C, for the same-source write back: its
 * marks ({@link markNotFrom}), and any read the "Outside text" switch let through, which made no
 * mark but still holds a connected-app write. `none` when nothing in the turn holds the write.
 *
 * A let-through read is judged on the chat's whole ever-read set, since this turn's own set never
 * names it: every source must be C, or one the owner trusts for this agent now, whatever the
 * switch says. A mark alone is judged as {@link markNotFrom} judges it, where Off passes a read
 * DorkOS can name. With no mark, the turn must also
 * have started clean in this process at its own level, with no outside-words note, and no read may
 * be held where this chat's sources can't speak for it (`switchReadPlaces`, a handed-off draft).
 *
 * @param sessionId - The turn's chat.
 * @param connectionId - The connection C the call writes to.
 * @param agentPath - The writing agent's home, from its verified identity.
 */
export function writeBackHold(
  sessionId: string,
  connectionId: string,
  agentPath: string | undefined
): WriteBackHold {
  const chat = firstIdOf(sessionId);
  const { own, elsewhere } = switchReadPlaces(chat, agentPath);
  const draft = [sessionId, chat].some((id) => postsSwitchReadDraft(id) !== false);
  if (turnReadOutsideWords(sessionId, agentPath)) {
    const decline = markNotFrom(sessionId, connectionId, true, agentPath);
    if (decline !== undefined) return decline;
    if (draft) return 'let-through-elsewhere';
    return own ? everSourcesHold(sessionId, connectionId, agentPath) : 'passes';
  }
  if (!own && !elsewhere && !draft) return 'none';
  if (elsewhere || draft) return 'let-through-elsewhere';
  if (lastTurnLevelOf(sessionId) === undefined) return 'no-level';
  if (turnStart(sessionId) !== 'clean') return 'start-not-clean';
  if (roomTurnReadOutsideWords(sessionId)) return 'room-note';
  return everSourcesHold(sessionId, connectionId, agentPath);
}

/** Whether every source the chat ever read is C, or one the owner trusts for the agent now. */
function everSourcesHold(
  sessionId: string,
  connectionId: string,
  agentPath: string | undefined
): WriteBackHold {
  const sources = chatEverSources(sessionId);
  if (sources === undefined || sources.length === 0) return 'sources-unrecorded';
  const other = sources.find(
    (source) =>
      !(source.kind === 'connector' && source.connectionId === connectionId) &&
      trustedEntryNow(source, agentPath) === undefined
  );
  return other ? `other-source:${other.kind}` : 'passes';
}

/** Whether the "Outside text" switch let a read through in a chat or its agent's chats. */
type LetThroughReads = (sessionId: string, agentPath: string | undefined) => boolean;

let letThroughReads: LetThroughReads | undefined;

/**
 * Set how the same-room reply rule learns that the "Outside text" switch let a read through
 * without marking the turn (spec `fewer-asks` §7.1, D9): such a read leaves the chat's known
 * sources as the room alone, so it counts as a second source here. Wired where the switch lives;
 * with none set, no read was let through.
 *
 * @param next - The check, or `undefined`.
 */
export function setLetThroughReads(next: LetThroughReads | undefined): void {
  letThroughReads = next;
}

/** Whether a read was let through; a check that throws says one was. */
function letThroughRead(sessionId: string, agentPath: string | undefined): boolean {
  try {
    return letThroughReads?.(sessionId, agentPath) === true;
  } catch {
    return true;
  }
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
 * Why a marked turn's post into room R still asks, or `undefined` when every source it ever took
 * outside words from is R's own words (spec `fewer-asks` §8.2.1, the same-room reply rule): its
 * level is its own, and the chat's whole ever-read set, its carried sources and its earlier turns
 * among them, names R and nothing else. An unrecorded or empty set, an unknown source, a room read
 * that names no room, another room, a page, an attachment, a temp file, a command or a connector
 * each keep the card. So does a read the "Outside text" switch let through without a mark
 * ({@link setLetThroughReads}). Judged at the call, from what the server recorded.
 *
 * @param sessionId - The posting chat.
 * @param roomId - The room R the post goes to.
 * @param agentPath - The posting agent's home, from its verified identity.
 */
function markNotFromRoom(
  sessionId: string,
  roomId: string,
  agentPath: string | undefined
): string | undefined {
  if (lastTurnLevelOf(sessionId) === undefined) return 'no-level';
  if (callIsMarked(sessionId)) return 'marked-call';
  if (letThroughRead(sessionId, agentPath)) return 'switch-let-read-through';
  const sources = chatEverSources(sessionId);
  if (sources === undefined) return 'unrecorded';
  if (sources.length === 0) return 'marked-by-another-chat';
  const other = [...sources, ...chatReadSources(sessionId)].find(
    (source) => !isOwnRoomSource(source, roomId)
  );
  return other ? `other-source:${other.kind}` : undefined;
}

/**
 * Whether a marked turn's post into room R may go without a card by the same-room reply rule
 * ({@link markNotFromRoom}). Read only: the rooms layer keeps the yes for the one call it was
 * given to, and the `turn.marked` row with effect `own-room-reply` (spec `fewer-asks` §5.1) is
 * written once that call's post lands (`outside-words.ts`), never before. For the seat's own post
 * and the stand-in that posts a hand-off for a busy seat alike; nothing else asks it.
 *
 * @param sessionId - The chat whose words the post carries.
 * @param roomId - The room R the post goes to.
 * @param agentPath - The posting agent's home, from its verified identity.
 */
export function allowOwnRoomReply(sessionId: string, roomId: string, agentPath?: string): boolean {
  return markNotFromRoom(sessionId, roomId, agentPath) === undefined;
}

export { isOwnRoomPost } from './mark-record/own-room-words.js';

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

/**
 * Every source a chat ever took outside words from, as names for an Activity line's details: a
 * connection's id, a web host, or the kind. Never a path or what was read. `unknown` when nothing
 * was recorded.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function everSourceKeysOf(sessionId: string): string[] {
  const sources = chatEverSources(sessionId) ?? [{ kind: 'unknown' as const }];
  return [...new Set(sources.map(carriedSourceKey))];
}
