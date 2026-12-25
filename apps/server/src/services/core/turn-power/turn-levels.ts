/**
 * What level each conversation's latest turn ran at, and what level each room post was written
 * at, so power flows downstream and never up (spec `trusted-by-default-flip` §4).
 *
 * ## The gap this closes
 *
 * `chat_send` and `post_to_room` run without a card even in a prompting mode, so a turn a
 * Telegram stranger started can post into a room. Before this, the turn that post started on
 * another agent ran at THAT agent's own level, and nothing tied it to the poster's. Under a Full
 * autonomy default that is a path from a stranger to a shell. The rule that closes it is the one
 * `session_start` already keeps: a turn somebody's message starts runs no looser than they do.
 *
 * ## Why it is recorded rather than asked for later
 *
 * A post triggers its turns after the poster's own turn may have moved on, and the poster's NEXT
 * turn can run at a different level (a person talking to it at Full autonomy after a stranger's
 * turn ran at Default). So the level is read at the moment the post is written, from what the
 * poster's current turn ran at, and kept with the post.
 *
 * ## Fails closed
 *
 * Both maps live in memory. After a restart, or for a session this process never ran a turn on,
 * the reader gets nothing and the caller bounds the turn at the receiving runtime's default: a
 * prompt, never a widening. Both maps are bounded, oldest first.
 *
 * @module services/core/turn-power/turn-levels
 */
import { chatMarkRose, followTurnRename, lateMarksOf, marksRose } from './running-turn-marks.js';
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  agentMarksRunning,
  applyTurnMarks,
  ceilingCarrying,
  hasMarks,
  marksForTurn,
  marksHold,
  marksOfLevel,
  mergeMarks,
  NO_MARKS,
  withMarks,
  type TurnMarks,
} from './turn-marks.js';
import {
  copyCaptureMarks,
  type RecordedTurn,
  type RecordedTurnView,
} from './handoff-transfer-capture.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { noteTurnHold } from './continuation-hold.js';
import { noteChatTeammates, noteChatTurn } from './chat-row/chat-turn-record.js';
import { aliasRoomTurnWords } from './outside-words.js';
import { isOwnersCleanTurn, withHeldChatMark } from './held-chat-mark.js';
import * as turnStarts from './turn-start-marks.js';
import {
  endReadMark,
  noteReadMark,
  noteUnsourcedMark,
  sessionReadOutsideText,
  startTurnReadSources,
  type ReadMarkSource,
} from './live-outsider-turns.js';

import { advanceTurnSerial, aliasTurnSerial } from './turn-serials.js';
import { recordTurnStartMarks } from './mark-record/mark-record.js';
import { readLeavesTurnUnmarked } from './mark-record/unmarked-reads.js';
import { noteCarriedStart } from './carried-sources.js';
// What a launch's carried hold read from, which this seam reads at the turn's start (Fewer asks §8.2).
export { noteCarryJoinedTurn, noteWordsWithoutSource } from './turn-start-marks.js';

/** The room turn's outside-words note travels with its level; a room runner sets both here. */
export { noteRoomTurnWords } from './outside-words.js';
export { turnSerialOf } from './turn-serials.js';
export { chainOriginOf, noteRoomChainOrigin } from './turn-start-marks.js';
export { noteRoomOwnWords } from './mark-record/own-room-words.js';
import { ownLevelBounds } from '@dorkos/shared/turn-rules';
import { aliasChosenTurn, noteChosenTurn } from './full-autonomy.js';
import {
  ceilingHoldsForOutsider,
  levelOfMode,
  READ_ONLY_LEVEL,
  resolveCeilingLevel,
  stricterLevel,
  type DeclaredModes,
} from '@dorkos/shared/permission-semantics';

/**
 * How many conversations and posts each map remembers.
 *
 * @internal Exported for testing.
 */
export const TURN_LEVEL_MEMORY = 10_000;

/** Claude Code's Auto id, read as Default unless a launch confirmed it. */
const AUTO_MODE_ID = 'auto';
const AUTO_FALLBACK_MODE_ID = 'default';

// Existing level-map residency owns security capture. Turn serials (`turn-serials.ts`)
// deliberately keep their independent counter-guard lifetime and eviction policy.
const turnLevels = new Map<string, RecordedTurn>();
/**
 * Each conversation's latest turn's level WITHOUT a stranger's hold, kept only when the hold
 * changed it (DOR-3390): the level its hand-offs carry. A stranger's hold binds the turn it
 * started; our agent's post or message from that turn is its own words, gated by the mark.
 */
const handOffLevels = new Map<string, TurnPermissionLevel>();
/** Conversations whose latest turn a stranger's hold bound (`ceilingHoldsForOutsider`). */
const strangerHeld = new Set<string>();
const entryLevels = new Map<string, TurnPermissionLevel>();
/** Marks kept for posts whose level is unknown (`noteEntryMarks`). */
const entryMarks = new Map<string, TurnMarks>();
/** Posts whose turns are held to the runtime's default (a network sign-in's, DOR-3037); insertion-ordered. */
const heldEntries = new Set<string>();

/** Set a key as the newest, dropping the oldest past the bound. */
function remember<T>(map: Map<string, T>, key: string, level: T) {
  map.delete(key);
  map.set(key, level);
  if (map.size > TURN_LEVEL_MEMORY) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/**
 * The level the latest turn on a conversation ran at, or `undefined` when this process ran none.
 *
 * @param sessionId - The id the turn was sent under.
 */
export function lastTurnLevelOf(sessionId: string): TurnPermissionLevel | undefined {
  return turnLevels.get(sessionId)?.level;
}

/**
 * The level of the latest turn among the ids one chat answers to, by the order turns were sent:
 * a record a rename left under an older id never outranks a newer turn under another.
 *
 * @param ids - The chat's ids; on a tie the first wins.
 */
export function latestTurnLevelAmong(ids: readonly string[]): TurnPermissionLevel | undefined {
  let latest: RecordedTurn | undefined;
  for (const record of ids.map((id) => turnLevels.get(id))) {
    if (record === undefined) continue;
    if (latest === undefined || (record.capture.serial ?? -1) > (latest.capture.serial ?? -1)) {
      latest = record;
    }
  }
  return latest?.level;
}

/**
 * The level a conversation hands on to what its turn causes: a room post, a
 * chat message, a spin-off. Its latest turn's own power, without a network hold
 * or its mark: neither follows the turn's words anywhere else. Only a teammate's
 * chain rides on. `undefined` when this process ran no turn on it.
 *
 * @param sessionId - The id the turn was sent under.
 */
export function passedOnLevelOf(sessionId: string): TurnPermissionLevel | undefined {
  const level = handOffLevels.get(sessionId) ?? turnLevels.get(sessionId)?.level;
  if (level === undefined) return undefined;
  const { outsider: _kept, ...handed } = level;
  return handed;
}

/**
 * The marks a sender carries when its level is NOT known (a restart, a turn this
 * process never recorded). A named chat answers for itself, and an unknown one
 * carries none; only a caller that names no chat is read through its agent.
 *
 * @param sessionIds - The sending chats.
 * @param agentPath - The sending agent, when known.
 */
export function unknownLevelMarks(
  sessionIds: readonly (string | null | undefined)[],
  agentPath?: string
): TurnMarks {
  const named = sessionIds.filter((id): id is string => typeof id === 'string' && id !== '');
  if (named.length > 0 || agentPath === undefined) return NO_MARKS;
  const { teammate } = agentMarksRunning(agentPath);
  return teammate !== undefined ? { teammate } : NO_MARKS;
}

/**
 * The level a post written from these sessions is kept with: the stricter of
 * every session's latest turn, or `undefined` when any of them is unknown or
 * none is named. Unknown is not a level: a post that cannot be vouched for
 * keeps nothing, and the turn it starts is held to the runtime's default.
 *
 * Callers name the session that MADE the call (the in-session tool's own
 * session) and the author's turn in the room it posts into. They can differ:
 * an agent with turns in several rooms posts from one into another, and the
 * post must not borrow a looser turn's level. Never a session id a request
 * body supplied; that would let anybody name a Full autonomy conversation.
 *
 * @param sessionIds - The sessions that vouch for the post.
 */
export function postLevelFor(
  sessionIds: readonly (string | null | undefined)[]
): TurnPermissionLevel | undefined {
  const named = sessionIds.filter((id): id is string => typeof id === 'string' && id !== '');
  if (named.length === 0) return undefined;
  const levels = named.map(passedOnLevelOf);
  if (levels.some((level) => level === undefined)) return undefined;
  return (levels as TurnPermissionLevel[]).reduce(stricterLevel);
}

/**
 * The marks the caller's turn carries (DOR-3036, `turn-marks.ts`): what every
 * enforcement point reads, never the model. Read by `memory_write`, which
 * stamps the note, the permission gate and the destructive hold.
 *
 * The caller's session answers when this process recorded a turn on it. A
 * caller with no session, or one with no record, is read through its agent:
 * the marks of any of that agent's marked turns running right now. Kept wider
 * than a sender's bound ({@link unknownLevelMarks}) on purpose: these marks
 * decide the destructive hold and memory stamps, where a chat known by a
 * second, unrecorded id must not read as unmarked.
 *
 * @param sessionId - The calling session, when the surface verified one.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function marksOf(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): TurnMarks {
  const level = sessionId ? turnLevels.get(sessionId)?.level : undefined;
  const marks =
    level !== undefined
      ? marksOfLevel(level)
      : agentPath !== undefined
        ? agentMarksRunning(agentPath)
        : NO_MARKS;
  // A read that handed this turn, or the turn a continuation picked up, outside text (DOR-3969).
  return sessionId && sessionReadOutsideText(primaryOf(sessionId))
    ? { ...marks, outsider: true }
    : marks;
}

/**
 * The latest turn this process recorded under an id, with its capture record, for
 * `captureCurrentTransfer` alone. A deep-frozen copy, never the live record: nothing a reader does
 * to it can make a later capture read as current.
 *
 * @param sessionId - The id the turn was sent under.
 */
export function recordedTurnOf(sessionId: string): RecordedTurnView | undefined {
  const record = turnLevels.get(sessionId);
  return record === undefined ? undefined : deepFreeze(structuredClone(record));
}

/** Freeze a plain value and everything inside it. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * The record work a caller starts must carry because a teammate's chain started the caller's turn,
 * or `undefined` when none did. Read by `session_start`, which sends it as the new session's
 * ceiling. It lowers nothing (`ceilingCarrying`).
 *
 * @param sessionId - The calling session, when the surface verified one.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function markedBoundOf(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): TurnPermissionCeiling | undefined {
  return ceilingCarrying(marksOf(sessionId, agentPath));
}

/**
 * The network hold work a caller starts must carry, as the spread a launch takes, or empty when
 * the caller's turn holds none (DOR-3561). A mark, never a ceiling: the new turn keeps its level
 * and is refused raises, the same carry a spin-off's seat gets (`carryFrom`).
 *
 * @param sessionId - The calling session, when the surface verified one.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function carriedHoldOf(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): { carriedMarks?: { outsider: true } } {
  return marksHold(marksOf(sessionId, agentPath)) ? { carriedMarks: { outsider: true } } : {};
}

/**
 * Where a post's marks are kept across a restart (DOR-3036): the `room_entries.turn_marks`
 * column, set at startup by the rooms layer, which owns the table. `read` answers `null` for a
 * post whose author's level was never known (an unverified caller, a row from before the column),
 * so a reader can tell "unmarked" from "nobody knows".
 */
export interface EntryMarksStore {
  /** Keep the marks a post was written under. */
  write(roomId: string, entryId: string, marks: TurnMarks): void;
  /** The marks a post was written under; `null` when unknown, `undefined` when there is no row. */
  read(roomId: string, entryId: string): TurnMarks | null | undefined;
}

let entryMarksStore: EntryMarksStore | null = null;

/**
 * Set where post marks are kept, or `null` to keep them in memory only (tests).
 *
 * @param next - The store over `room_entries.turn_marks`.
 */
export function setEntryMarksStore(next: EntryMarksStore | null): void {
  entryMarksStore = next;
}

/**
 * Keep a level with a room post. Called as the post is written, before anything it triggers is
 * dispatched, so a later turn of the same author cannot change it. Its marks are also kept on the
 * row, so a restart does not read a teammate-marked post as merely an outsider's.
 *
 * @param entryId - The post's id.
 * @param level - The level from {@link postLevelFor}; `undefined` keeps nothing.
 * @param roomId - The post's room, to keep its marks on its row; absent keeps them in memory only.
 */
export function noteEntryLevel(
  entryId: string,
  level: TurnPermissionLevel | undefined,
  roomId?: string
): void {
  if (level === undefined) return;
  remember(entryLevels, entryId, level);
  try {
    if (roomId) entryMarksStore?.write(roomId, entryId, marksOfLevel(level));
  } catch {
    // The level is kept in memory; a failed write leaves the row unknown, which readers treat
    // as marked in a space room and as the runtime default everywhere else.
  }
}

/**
 * Mark a conversation's running turn with a teammate's words it read mid-turn (DOR-3398): a held
 * `post_to_room` hands the turn posts that arrived after it started. Raises the recorded level (and
 * its hand-off copy), which every enforcement point reads through {@link marksOf} on each call.
 * Only ever adds.
 *
 * @param sessionId - The conversation the turn runs on.
 * @param read - The marks the words carry; only a teammate's counts.
 */
export function markRunningTurn(sessionId: string, read: TurnMarks): void {
  if (read.teammate === undefined) return;
  const marks: TurnMarks = { teammate: read.teammate };
  const record = turnLevels.get(sessionId);
  if (record !== undefined) {
    // Capture-only alias union; public levels retain the existing per-key update behavior.
    record.capture.marks =
      record.capture.marks === null
        ? null
        : copyCaptureMarks(mergeMarks(record.capture.marks, marks));
    remember(turnLevels, sessionId, {
      level: withMarks(record.level, marks),
      capture: record.capture,
    });
  }
  const handOff = handOffLevels.get(sessionId);
  if (handOff !== undefined) remember(handOffLevels, sessionId, withMarks(handOff, marks));
  // On the chat's row too, so a wake after a restart keeps this limit (DOR-5752).
  noteChatTeammates(sessionId, turnLevels.get(sessionId)?.level.teammate ?? marks.teammate);
  chatMarkRose(primaryOf(sessionId), { marks }, mergeMarks);
}

/**
 * Mark a conversation's running turn as one that read outside text mid-turn (DOR-3969): a read
 * through a connected app, a web page, or another MCP server. Only ever adds, and every enforcement
 * point sees it on its next call, because each reads the level through {@link marksOf}. It lasts
 * until the conversation's next turn starts, which records a level of its own:
 *
 * - the outsider mark on the recorded level and its hand-off copy, under the id in hand and the
 *   conversation's first id;
 * - a read record keyed by the first id, which {@link marksOf} ORs in even when no level was
 *   recorded under the id a caller names, plus an agent-wide entry for callers that know only the
 *   agent (`live-outsider-turns`);
 * - the chat's stored hold, so a turn that picks the chat up on its own after a restart is held.
 *
 * A read from a source the owner trusts (spec `fewer-asks` §7.2), or any read while the agent's
 * "Outside text" switch is Record only or Off (§7.1), marks nothing (`unmarked-reads.ts`): it
 * writes its `turn.marked` row with what let it through as its effect, so the read still shows,
 * and joins the chat's ever-read history, where the carried-hold check judges it at that time.
 * Each read is judged alone, so a turn that also read another source is marked by that one.
 *
 * @param sessionId - The conversation, from the verified caller.
 * @param agentPath - The calling agent's home, from its verified identity.
 * @param source - Where the text came from, kept in memory with the read record (DOR-4794).
 * @param options - `mayTrust: false` when `agentPath` is not a verified home: the read then
 *   marks, whatever the trusted list says, and the path only names whose running marks to add to.
 *   `carried: true` when the source came in with another chat's words, not by this turn's read.
 */
export function markRunningTurnOutsider(
  sessionId: string,
  agentPath?: string,
  source?: ReadMarkSource,
  options?: { mayTrust?: boolean; carried?: boolean }
): void {
  // An unverified home never takes a trusted source or its switch: the read marks (`mayTrust`).
  if (
    source !== undefined &&
    options?.mayTrust !== false &&
    readLeavesTurnUnmarked(sessionId, primaryOf(sessionId), agentPath, source, options?.carried)
  ) {
    return;
  }
  const marks: TurnMarks = { outsider: true };
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    const record = turnLevels.get(id);
    if (record !== undefined) {
      record.capture.marks =
        record.capture.marks === null
          ? null
          : copyCaptureMarks(mergeMarks(record.capture.marks, marks));
      remember(turnLevels, id, { level: withMarks(record.level, marks), capture: record.capture });
    }
    const handOff = handOffLevels.get(id);
    if (handOff !== undefined) remember(handOffLevels, id, withMarks(handOff, marks));
  }
  noteReadMark(primaryOf(sessionId), agentPath, source, options?.carried);
  // Not the bridged-sender latch: that says a stranger spoke on a Telegram or Slack bridge, and
  // one inbox read in the owner's own linked chat must not make it a stranger's for good.
  noteTurnHold(sessionId, true);
  chatMarkRose(primaryOf(sessionId), { marks }, mergeMarks);
}

/**
 * Keep marks on a post whose author's level is not known but whose source is
 * (DOR-3107): a post from a caller DorkOS could not verify (an external `/mcp`
 * client naming no session) is kept as an outsider's, so it stays capped even
 * though an unknown post from the owner's own agent no longer is.
 *
 * @param entryId - The post's id.
 * @param marks - The marks to keep.
 * @param roomId - The post's room.
 */
export function noteEntryMarks(entryId: string, marks: TurnMarks, roomId: string): void {
  remember(entryMarks, entryId, marks);
  try {
    entryMarksStore?.write(roomId, entryId, marks);
  } catch {
    // Kept in memory; a failed write leaves the row unknown after a restart.
  }
}

/**
 * The marks a room post was written under: from its kept level, else from its row. `null` when
 * nobody knows (no level was kept and the row records none), `undefined` when the post is not
 * stored here at all.
 *
 * @param entryId - The post's id.
 * @param roomId - The post's room, to read its row; absent reads the kept level only.
 */
export function entryMarksOf(entryId: string, roomId?: string): TurnMarks | null | undefined {
  const level = entryLevels.get(entryId);
  if (level !== undefined) return marksOfLevel(level);
  const marks = entryMarks.get(entryId);
  if (marks !== undefined) return marks;
  try {
    return entryMarksStore && roomId ? entryMarksStore.read(roomId, entryId) : null;
  } catch {
    return null;
  }
}

/**
 * Hold the turns a room post starts to the runtime's default: the post came
 * from somewhere DorkOS cannot vouch for, such as a network sign-in (DOR-3037).
 * Called as the post is written, before anything it triggers is dispatched.
 *
 * Kept in memory like the levels: a room's pending replies do not outlive the
 * process, so neither does the mark.
 *
 * @param entryId - The post's id.
 */
export function noteEntryHeldToDefault(entryId: string): void {
  heldEntries.delete(entryId);
  heldEntries.add(entryId);
  if (heldEntries.size > TURN_LEVEL_MEMORY) {
    const oldest = heldEntries.values().next().value;
    if (oldest !== undefined) heldEntries.delete(oldest);
  }
}

/** Reads a post's stored hold, for a post this process did not write; set by the rooms domain. */
let storedEntryHold: ((roomId: string, entryId: string) => boolean) | undefined;

/**
 * Wire (or clear) how a post's stored hold is read, so the hold outlives a
 * restart (the `held_to_default` column on `room_entries`).
 *
 * @param reader - Reads one post's hold; `undefined` clears it.
 */
export function setStoredEntryHoldReader(
  reader: ((roomId: string, entryId: string) => boolean) | undefined
): void {
  storedEntryHold = reader;
}

/**
 * Whether the turns a room post starts are held to the runtime's default:
 * noted in memory when this process wrote it, else read from the post's row
 * when its room is known.
 *
 * @param entryId - The post's id.
 * @param roomId - The post's room, so a post from before a restart is read from its row.
 */
export function entryHeldToDefault(entryId: string, roomId?: string): boolean {
  if (heldEntries.has(entryId)) return true;
  if (roomId === undefined || !storedEntryHold) return false;
  try {
    return storedEntryHold(roomId, entryId);
  } catch {
    // An unreadable row holds the turn: the strict answer.
    return true;
  }
}

/**
 * Carry a conversation's level to the id a runtime renamed it to mid-turn, so
 * a post made under the new id finds the turn it belongs to.
 *
 * @param from - The id the turn was sent under.
 * @param to - The id the runtime renamed the session to.
 */
export function aliasTurnLevel(from: string, to: string): void {
  const record = turnLevels.get(from);
  const target = turnLevels.get(to);
  if (record !== undefined && from !== to) {
    if (target !== undefined && target.capture !== record.capture) {
      // Any distinct target needs positive ownership equivalence; ineligible/absent
      // serial is not proof. Capture only: legacy alias/counter behavior is unchanged.
      target.capture.eligible = false;
      record.capture.eligible = false;
    }
    // Only ever stricter: a rename never lifts a limit or a mark the new id holds (Security B3).
    const level = target ? stricterLevel(target.level, record.level) : record.level;
    remember(turnLevels, to, { level, capture: record.capture });
  }
  noteCarriedOutsider(from, to, record?.level);
  turnStarts.aliasTurnStart(from, to);
  turnStarts.aliasChainOrigin(from, to);
  const handOff = handOffLevels.get(from);
  if (handOff !== undefined && from !== to) {
    const theirs = handOffLevels.get(to);
    remember(handOffLevels, to, theirs ? stricterLevel(theirs, handOff) : handOff);
  }
  if (strangerHeld.has(from) && from !== to) strangerHeld.add(to);
  aliasTurnSerial(from, to);
  // Like the level: only a turn this process recorded under `from` replaces what `to` holds.
  if (record !== undefined) aliasChosenTurn(from, to);
  // The room turn's outside words go with it, or every check reading the new id sees none (DOR-4023).
  aliasRoomTurnWords(from, to);
  followTurnRename(from, to);
  marksRose();
}

/**
 * Carry a conversation's level onto a DIFFERENT conversation that replaces it (a room seat moved
 * to a fresh session). Unlike {@link aliasTurnLevel}, the target may already have a level of its
 * own, so the two are merged by `stricterLevel`: the lower power and every mark of both. Nothing
 * is lifted.
 *
 * @param from - The conversation being replaced.
 * @param to - The conversation replacing it.
 */
export function carryTurnLevel(from: string, to: string): void {
  // A moved seat keeps outside words its old turn read (DOR-4023) and its chain's origin (DOR-5645).
  aliasRoomTurnWords(from, to);
  turnStarts.carryChainOrigin(from, to);
  const source = turnLevels.get(from);
  const level = source?.level;
  if (level === undefined || from === to) return;
  const previous = turnLevels.get(to);
  const existing = previous?.level;
  if (previous) previous.capture.eligible = false;
  const carried = existing === undefined ? level : stricterLevel(existing, level);
  remember(turnLevels, to, {
    level: carried,
    capture: { serial: undefined, eligible: false, marks: copyCaptureMarks(marksOfLevel(carried)) },
  });
  noteCarriedOutsider(from, to, level);
  if (handOffLevels.has(from) || handOffLevels.has(to)) {
    const theirs = handOffLevels.get(from) ?? level;
    const ours = handOffLevels.get(to) ?? existing;
    remember(handOffLevels, to, ours === undefined ? theirs : stricterLevel(ours, theirs));
  }
  if (strangerHeld.has(from)) strangerHeld.add(to);
  marksRose();
}

/**
 * An outsider mark carried onto another conversation's level has no source that conversation's
 * reads name (DOR-4794), so it is recorded as unknown there. A rename within one conversation
 * shares its first id, and so its sources, and is left alone.
 */
function noteCarriedOutsider(from: string, to: string, level?: TurnPermissionLevel): void {
  const target = primaryOf(to);
  if (primaryOf(from) === target) return;
  if (level?.outsider === true || sessionReadOutsideText(primaryOf(from))) {
    noteUnsourcedMark(target);
    // With no level to carry the mark, the read record holds it for the new id.
    if (level === undefined) noteReadMark(target, undefined, { kind: 'unknown' });
  }
}

/**
 * The level a room post was written at, or `undefined` when nothing was kept.
 *
 * @param entryId - The post's id.
 * @internal Exported for testing.
 */
export function entryLevelOf(entryId: string): TurnPermissionLevel | undefined {
  return entryLevels.get(entryId);
}

/**
 * The level one turn runs at, marked when a network hold or a teammate's chain bound it. A
 * continuation's hold bounds the power and marks nothing (`marksForTurn`, DOR-3203).
 */
function levelForTurn(
  runtime: AgentRuntime,
  stored: string | null | undefined,
  opts: MessageOpts | undefined
): TurnPermissionLevel {
  return withMarks(powerForTurn(runtime, stored, opts), marksForTurn(opts));
}

/**
 * Record the level one turn runs at, and the level its hand-offs carry when a stranger's hold
 * bound it (DOR-3390): the same turn's power with only that hold taken out.
 */
function recordTurn(
  runtime: AgentRuntime,
  sessionId: string,
  stored: string | null | undefined,
  opts: MessageOpts | undefined
): TurnPermissionLevel {
  const level = levelForTurn(runtime, stored, opts);
  const previous = turnLevels.get(sessionId);
  if (previous) previous.capture.eligible = false;
  // recordRefused calls this too: only the real start below may certify a new serial.
  remember(turnLevels, sessionId, {
    level,
    capture: { serial: undefined, eligible: false, marks: copyCaptureMarks(marksOfLevel(level)) },
  });
  // A continuation picks up a held turn, so it is still that turn: started marked (DOR-4693).
  turnStarts.noteTurnStart(sessionId, level.outsider === true || opts?.continuationHold === true);
  // What the chat is set to, with no ceiling, and whether anybody can be asked in it (DOR-3394):
  // a chat set to Full asks nobody, whatever the ceiling holds the turn's power to.
  noteChosenTurn(
    sessionId,
    chosenLevelOf(runtime, stored, opts),
    opts?.unattended === true || opts?.unattendedApprovals === true
  );
  const ceiling = opts?.continuationHold === true ? undefined : opts?.permissionCeiling;
  if (ceiling !== undefined && ceilingHoldsForOutsider(ceiling)) {
    strangerHeld.add(sessionId);
    const own = withoutStrangerHold(ceiling);
    const { permissionCeiling: _held, ...rest } = opts ?? {};
    const handOff = withMarks(
      powerForTurn(runtime, stored, own === undefined ? rest : { ...rest, permissionCeiling: own }),
      marksOfLevel(level)
    );
    remember(handOffLevels, sessionId, handOff);
  } else {
    strangerHeld.delete(sessionId);
    handOffLevels.delete(sessionId);
  }
  if (strangerHeld.size > TURN_LEVEL_MEMORY) {
    strangerHeld.delete(strangerHeld.values().next().value!);
  }
  return level;
}

/**
 * The level the chat a turn runs in is SET to (DOR-3394): its power under every bound that says
 * what it may be (its agent's own level, DOR-3175, and another of the owner's agents' unmarked
 * level), with the marks and a stranger's hold set aside (`ownLevelBounds`). So a schedule stored
 * at Full on an agent a person set to Ask is not Full.
 */
function chosenLevelOf(
  runtime: AgentRuntime,
  stored: string | null | undefined,
  opts: MessageOpts | undefined
): TurnPermissionLevel {
  const { permissionCeiling, ...unbounded } = opts ?? {};
  const own = ownLevelBounds(permissionCeiling);
  const kept = own === undefined ? unbounded : { ...unbounded, permissionCeiling: own };
  return powerForTurn(runtime, stored, kept);
}

/** A ceiling with every stranger's hold (`'runtime-default'`, an empty list) taken out. */
function withoutStrangerHold(ceiling: TurnPermissionCeiling): TurnPermissionCeiling | undefined {
  if (!Array.isArray(ceiling)) return ceiling === 'runtime-default' ? undefined : ceiling;
  const kept = (ceiling as readonly TurnPermissionBound[]).filter(
    (bound) => bound !== 'runtime-default'
  );
  return kept.length === 0 ? undefined : kept.length === 1 ? kept[0]! : kept;
}

/**
 * The power one turn runs at, as well as this process can tell without asking
 * the runtime: the stricter of the stored mode and a per-send mode, else the
 * runtime's default, then held to the turn's ceiling. Errs strict, because what
 * it feeds is a ceiling for somebody else: a runtime that cannot describe its
 * modes records {@link READ_ONLY_LEVEL}.
 */
function powerForTurn(
  runtime: AgentRuntime,
  stored: string | null | undefined,
  opts: MessageOpts | undefined
): TurnPermissionLevel {
  let declared: DeclaredModes;
  try {
    declared = runtime.getCapabilities().permissionModes;
  } catch {
    return READ_ONLY_LEVEL;
  }
  const read = (id: string | null | undefined) =>
    levelOfMode(declared, id === AUTO_MODE_ID ? AUTO_FALLBACK_MODE_ID : id);
  // A chat that follows its agent up starts from the agent's level in place of
  // the stored mode (DOR-3175), which is then what it runs at.
  const starts =
    opts?.levelPermissionMode !== undefined
      ? [read(opts.levelPermissionMode)]
      : [read(stored), read(opts?.permissionMode)];
  const known = starts.filter((level): level is TurnPermissionLevel => level !== undefined);
  const base =
    known.length > 0
      ? known.reduce(stricterLevel)
      : (levelOfMode(declared, declared.default) ?? READ_ONLY_LEVEL);
  return opts?.permissionCeiling !== undefined
    ? stricterLevel(base, resolveCeilingLevel(declared, opts.permissionCeiling))
    : base;
}

/**
 * Wrap a runtime so every turn sent through it records the level it runs at. Applied once, at the
 * registry's registration seam, which every turn passes through (the composer, a room reply, a
 * scheduled run, a relay delivery).
 *
 * Synchronous on purpose, like the other decorators at that seam: it records at the call and hands
 * back the runtime's own generator untouched, so it adds no step between a dispatch and the turn
 * it starts.
 *
 * Returned wrapped in {@link applyTurnMarks} (DOR-3036), so the marks each turn carries take
 * effect after its level is recorded, on every runtime this record is on: the two cannot be
 * applied in the wrong order or one without the other.
 *
 * @param runtime - The runtime to wrap.
 * @param storedModeOf - Reads a session's stored permission mode; a failure reads as none.
 */
export function recordTurnLevels(
  runtime: AgentRuntime,
  storedModeOf: (sessionId: string) => string | null | undefined
): AgentRuntime {
  const storedOf = (sessionId: string): string | null | undefined => {
    try {
      return storedModeOf(sessionId);
    } catch {
      return undefined;
    }
  };
  // Words delivered into a running turn loosen who started its chain (DOR-5645).
  return turnStarts.loosenOriginOnDelivery(
    markHeldChats(
      applyTurnMarks(
        recordLevels(runtime, storedModeOf),
        (sessionId) => marksOfLevel(turnLevels.get(sessionId)?.level),
        (sessionId, opts) => {
          recordTurn(runtime, sessionId, storedOf(sessionId), opts);
        }
      )
    )
  );
}

/**
 * Outermost at the seam, so the level record and the marks both see it: a turn in a chat that
 * took in words DorkOS cannot vouch for carries the outsider mark until the owner's own clean
 * turn (`held-chat-mark.ts`, DOR-4515).
 */
function markHeldChats(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (
        (prop === 'sendMessage' || prop === 'executeCommandIntent') &&
        typeof target[prop] === 'function'
      ) {
        const start = (
          target[prop] as (
            id: string,
            input: unknown,
            opts?: MessageOpts
          ) => AsyncGenerator<StreamEvent>
        ).bind(target);
        return (sessionId: string, input: unknown, opts?: MessageOpts) =>
          start(sessionId, input, withLateMarks(sessionId, withHeldChatMark(sessionId, opts)));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * The options a turn is started with once a mark landed on its chat after the last turn let go of
 * its rules object: this turn carries it, whoever sent it, so the late mark is never lost
 * (Security's ruling A). A new options object, so it is not the owner's clean turn either.
 */
function withLateMarks(sessionId: string, opts: MessageOpts | undefined): MessageOpts | undefined {
  const late = lateMarksOf(primaryOf(sessionId))?.marks;
  if (late === undefined || !hasMarks(late)) return opts;
  const teammate = ceilingCarrying(late);
  return {
    ...opts,
    ...(late.outsider === true
      ? { carriedMarks: { ...opts?.carriedMarks, outsider: true as const } }
      : {}),
    // A record that lowers nothing, joined to whatever bound the turn was sent with.
    ...(teammate !== undefined
      ? { permissionCeiling: bothBounds(opts?.permissionCeiling, teammate) }
      : {}),
  };
}

/** Two ceilings as one list, every bound of which holds. */
function bothBounds(
  a: TurnPermissionCeiling | undefined,
  b: TurnPermissionCeiling
): TurnPermissionCeiling {
  if (a === undefined) return b;
  const list = (c: TurnPermissionCeiling) =>
    (Array.isArray(c) ? c : [c]) as readonly TurnPermissionBound[];
  return [...list(a), ...list(b)] as TurnPermissionCeiling;
}

/** The level record alone, which {@link recordTurnLevels} wraps in the marks. */
function recordLevels(
  runtime: AgentRuntime,
  storedModeOf: (sessionId: string) => string | null | undefined
): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      // A command intent is a turn too (`CommandIntentOpts` extends `MessageOpts`), recorded alike.
      if (
        (prop === 'sendMessage' || prop === 'executeCommandIntent') &&
        typeof target[prop] === 'function'
      ) {
        const start = (
          target[prop] as (
            id: string,
            input: unknown,
            opts?: MessageOpts
          ) => AsyncGenerator<StreamEvent>
        ).bind(target);
        return (
          sessionId: string,
          content: unknown,
          opts?: MessageOpts
        ): AsyncGenerator<StreamEvent> => {
          let stored: string | null | undefined;
          try {
            stored = storedModeOf(sessionId);
          } catch {
            stored = undefined;
          }
          // A read's agent-wide mark from this chat's last turn ends only as the owner's own clean
          // turn starts (DOR-3969, DOR-4515): any other turn re-reads the same words. A room turn
          // works out its own marks from the posts it answers, so it still ends it.
          const roomTurn = opts?.roomTurn !== undefined && opts.continuationHold !== true;
          if (isOwnersCleanTurn(opts) || roomTurn) endReadMark(primaryOf(sessionId));
          // What an earlier turn's read came from is not this turn's to claim (DOR-4794).
          startTurnReadSources(primaryOf(sessionId));
          const level = recordTurn(target, sessionId, stored, opts);
          turnStarts.noteChainOriginAtStart(sessionId, opts, level); // DOR-5645
          noteCarriedStart(primaryOf(sessionId), sessionId, opts, level); // Fewer asks §8.2
          // Kept on the chat's row, for the turns that later pick it up on their own: the hold,
          // whose words a bridged chat holds, and the turn's teammates (DOR-5752).
          noteChatTurn(sessionId, level, opts);
          const serial = advanceTurnSerial([sessionId, primaryOf(sessionId)]);
          // Now the turn has its id: write why it started marked, if it did (Fewer asks §5.1).
          recordTurnStartMarks(primaryOf(sessionId), opts, level);
          const recorded = turnLevels.get(sessionId);
          if (recorded?.level === level) {
            recorded.capture.serial = serial;
            recorded.capture.eligible = recorded.capture.marks !== null;
          }
          return start(sessionId, content, opts);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
