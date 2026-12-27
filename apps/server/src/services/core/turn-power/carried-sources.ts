/**
 * A hold another chat's message carries names where the sender's words came from (spec
 * `fewer-asks` §8.2, Must 3 part b, Security's four conditions):
 *
 * 1. The hold carries the set of every source the sending chat ever read
 *    (`live-outsider-turns.ts`, read through `sendingChatSources` in `chat-outside-words.ts`).
 * 2. Fail closed: a source that is unknown or unrecorded, or an empty set, keeps the hold.
 * 3. A write skips its card only when every source, the receiver's own and the carried ones, is
 *    the connection written to (`marks-from.ts`): for a start a carried hold explains, everything
 *    the receiving chat ever read, its carried sources among them.
 * 4. One audit row per carried hold, naming its sources (`mark-record.ts`, kind `carried`).
 *
 * ## Who may say a start is explained
 *
 * Only the dispatcher, once, by the message id it minted for the launch ({@link noteCarriedLaunch}),
 * the same way it vouches for the owner's own clean send (`held-chat-mark.ts`). No `MessageOpts`
 * field carries sources, so a task, a tool, a route or a relay cannot claim them by what it
 * passes. A start is explained only when the carried hold is the one thing that marked it: a
 * stranger's hold, a continuation, a room turn, staged words, another mark on the same message or
 * any words delivered into the running turn leave it unexplained, and an unexplained start adds an
 * unknown source to the chat's set for good.
 *
 * In memory only. A restart forgets every set and every verdict, which reads as unrecorded.
 *
 * Whether a source blocks is decided when the hold is checked, against the trusted list then
 * (part c, §8.2.1 option 1, `source-blocks.ts`): the set keeps every source as itself, host and
 * all, and the carried row says which ones passed as trusted at the start. DorkOS reads of a chat
 * pass on the sources of what they return (§8.2.1, `chatReadSources`), so a chat that read
 * another chat carries that chat's sources here, not an unknown one.
 *
 * @module services/core/turn-power/carried-sources
 */
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { CarriedHoldRead } from '@dorkos/shared/computer-records';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import { carriesOnHeldTurn } from './turn-marks.js';
import { chatRanBefore, lastTurnHeld } from './continuation-hold.js';
import {
  addEverSources,
  noteTrustedRead,
  openEverSources,
  sourceIdentity,
  type ReadMarkSource,
} from './live-outsider-turns.js';
import { addInheritedAtStart } from './mark-record/mark-record.js';
import { carriedSourceKey, UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { readRoomTurnWords } from './outside-words.js';
import {
  isOwnRoomSource,
  ownRoomSource,
  savedOwnRoom,
  takeRoomOwnWords,
} from './mark-record/own-room-words.js';
import { trustedEntryNow } from './mark-record/source-blocks.js';

/** How many launch verdicts and chats are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

export type { CarriedHoldRead } from '@dorkos/shared/computer-records';

/** Turn starters whose words are a stranger's, whatever the hold says. */
const OUTSIDE_STARTERS: ReadonlySet<string> = new Set([
  'telegram',
  'slack',
  'webhook',
  'outside-message',
]);

/**
 * Runtime message id → the chat it launches in (first id) and the sources its carried hold named,
 * or `null` when they were not recorded or something else marks the same message.
 */
const launches = new Map<
  string,
  { chat: string; sources: readonly ReadMarkSource[] | null; receiver: string | undefined }
>();

/**
 * Chat (first id) → what its latest turn's start is explained by: `[]` for a clean start, the
 * carried sources for a start only a recorded hold marked, `null` for any other marked start.
 */
const startSources = new Map<string, readonly ReadMarkSource[] | null>();

/** Set a key as the newest, dropping the oldest past the bound. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MEMORY) map.delete(map.keys().next().value!);
}

/**
 * Note what the message about to launch carried. Called by the dispatcher alone, on every launch,
 * with the id the runtime will be handed, so a verdict never outlives the attempt it was found for.
 *
 * @param messageId - The id the launching turn is sent with.
 * @param chat - The chat it launches in, by its first id.
 * @param read - What its rows carried.
 * @param otherMark - Whether anything else marks the same launch (a kept hold, a mini app's
 *   message, a mark the turn carries on).
 * @param receiver - The chat's agent as the server holds it, which the carried row names trust
 *   for; absent, it names none.
 */
export function noteCarriedLaunch(
  messageId: string,
  chat: string,
  read: CarriedHoldRead,
  otherMark: boolean,
  receiver?: string
): void {
  launches.delete(messageId);
  if (read === false) return;
  const sources = otherMark || read === true ? null : read.sources;
  remember(launches, messageId, { chat, sources, receiver });
}

/**
 * Take sources another chat passed on with no hold into a chat's read history now (§8.2 part c):
 * every one passed as trusted for its sender and for this chat's agent when the rows were read. So
 * what the chat sends on, or writes back, is judged against the trusted list then: removing a
 * source makes the receiver hold too, not only the sender. Called when the rows behind a launch
 * are read, before its turn starts, and when a message joins a running turn, keyed by the chat
 * alone, so no launch can run without them. The chat's set opens first as its start would open
 * it, so a first turn's set stays known. Only ever adds sources.
 *
 * @param chat - The chat, by its first id.
 * @param sources - The sources the rows passed on.
 */
export function noteTrustedCarry(chat: string, sources: readonly ReadMarkSource[]): void {
  if (sources.length === 0) return;
  openEverSources(chat, chatRanBefore(chat));
  for (const source of sources) noteTrustedRead(chat, source, true);
}

/**
 * Note that something besides the carried hold marks this launch (an agent that said it reads
 * outside text), so its start is not explained by the hold alone.
 *
 * @param messageId - The id the launching turn is sent with.
 */
export function noteLaunchMarkedBeside(messageId: string | undefined): void {
  const launch = messageId === undefined ? undefined : launches.get(messageId);
  if (launch) launches.set(messageId!, { ...launch, sources: null });
}

/** The carried sources alone explain this marked start, or `null`. */
function explainStart(
  chat: string,
  opts: MessageOpts | undefined,
  carried: readonly ReadMarkSource[] | null
): readonly ReadMarkSource[] | null {
  if (carried === null || carried.length === 0) return null;
  if (opts?.carriedMarks?.outsider !== true || carriesOnHeldTurn(opts)) return null;
  if (opts.roomTurn !== undefined || OUTSIDE_STARTERS.has(opts.turnStarter ?? '')) return null;
  if (opts.permissionCeiling !== undefined && ceilingHoldsForOutsider(opts.permissionCeiling)) {
    return null;
  }
  if (opts.additionalContext?.some((entry) => entry.kind === 'staged_context')) return null;
  // A held chat is marked by its own last turn as well (`held-chat-mark.ts`): that turn's start
  // must be explained too, and its sources join.
  let sources = [...carried];
  if (lastTurnHeld(chat)) {
    const before = startSources.get(chat);
    if (!before || before.length === 0) return null;
    sources = [...sources, ...before];
  }
  // Kept apart as trust reads them: a trusted host never hides an untrusted one of the same kind.
  return sources.filter(
    (source, i) => sources.findIndex((s) => sourceIdentity(s) === sourceIdentity(source)) === i
  );
}

/**
 * The room whose own words alone started this room turn (`own-room-words.ts`), or `undefined`.
 * Takes the runner's verdict on every start, so one never outlives the launch it was found for. A
 * continuation, a stranger's message from outside the room, or staged words leave it unexplained.
 */
function ownRoomStart(opts: MessageOpts | undefined): string | undefined {
  const roomTurn = opts?.roomTurn;
  const roomId = takeRoomOwnWords(roomTurn?.turnId);
  if (roomTurn === undefined || roomId === undefined || roomId !== roomTurn.roomId)
    return undefined;
  if (carriesOnHeldTurn(opts) || OUTSIDE_STARTERS.has(opts?.turnStarter ?? '')) {
    return undefined;
  }
  if (opts?.additionalContext?.some((entry) => entry.kind === 'staged_context')) return undefined;
  return roomId;
}

/**
 * A marked room turn's start explained by its own room's words alone: only when no carried hold
 * marks it too, and, for a held chat, its last turn's start was the same room's words.
 */
function explainOwnRoomStart(
  chat: string,
  roomId: string | undefined,
  carried: boolean
): readonly ReadMarkSource[] | null {
  if (roomId === undefined || carried) return null;
  if (lastTurnHeld(chat)) {
    const before = startSources.get(chat);
    // After a restart memory has no last start: the saved record must still name this room.
    if (before === undefined) return savedOwnRoom(chat) === roomId ? [ownRoomSource(roomId)] : null;
    if (before === null || before.length === 0) return null;
    if (!before.every((source) => isOwnRoomSource(source, roomId))) return null;
  }
  return [ownRoomSource(roomId)];
}

/**
 * The carried row's names: each source's key, and for each key every source under it passed as
 * trusted for the receiving agent at the start, `<key>=<entry id>` (§8.2, condition 4). Names and
 * ids only, never what was read.
 */
function carriedRowOf(
  sources: readonly ReadMarkSource[],
  agentPath: string | undefined
): { sources: string[]; trusted: string[] } {
  const entries = new Map<string, string | null>();
  for (const source of sources) {
    const key = carriedSourceKey(source);
    const entry = trustedEntryNow(source, agentPath)?.id ?? null;
    entries.set(key, entries.has(key) && entries.get(key) !== entry ? null : entry);
  }
  return {
    sources: [...entries.keys()],
    trusted: [...entries].flatMap(([key, entry]) => (entry ? [`${key}=${entry}`] : [])),
  };
}

/**
 * Record what a turn's start is explained by, and add it to the chat's ever-read set. Called by
 * the level seam once per real start, after the level is known and before the chat's hold is
 * written, with the options the outermost wrapper handed on. Writes the carried hold's audit row.
 *
 * @param chat - The chat, by its first id.
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
export function noteCarriedStart(
  chat: string,
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel
): void {
  openEverSources(chat, chatRanBefore(sessionId));
  const ownRoom = ownRoomStart(opts);
  const messageId = opts?.messageId;
  const launch = messageId === undefined ? undefined : launches.get(messageId);
  if (messageId !== undefined) launches.delete(messageId);
  // Only in the chat it was found for: the same id sent anywhere else carried nothing here.
  const carried = launch?.chat === chat ? launch : undefined;
  if (carried) {
    const named = carried.sources ? carriedRowOf(carried.sources, carried.receiver) : {};
    addInheritedAtStart(chat, { kind: 'carried', ...named });
  }
  if (level.outsider !== true && opts?.continuationHold !== true) {
    remember(startSources, chat, []);
    // Outside words that reached it unheld (a sender's words with no hold, a room's) name no
    // source: the chat's set holds an unknown one for good, so what it says next never passes for
    // one app's words. Every writer of the note writes it before the turn it stamps starts.
    // A room turn's note is its own room's words when the runner found them so.
    const staged = opts?.additionalContext?.some((entry) => entry.kind === 'staged_context');
    const noted = readRoomTurnWords(sessionId);
    if (noted !== false || staged === true) {
      const own = noted === true && ownRoom !== undefined && carried === undefined;
      addEverSources(chat, [own ? ownRoomSource(ownRoom) : UNKNOWN_READ_SOURCE]);
    }
    return;
  }
  const explained =
    explainStart(chat, opts, carried?.sources ?? null) ??
    explainOwnRoomStart(chat, ownRoom, carried !== undefined);
  remember(startSources, chat, explained);
  addEverSources(chat, explained ?? [UNKNOWN_READ_SOURCE]);
}

/**
 * Note that words reached a chat's running turn from outside its start (a steer or a stage): its
 * start is no longer explained by what it carried.
 *
 * @param chat - The chat, by its first id.
 */
export function noteWordsJoinedTurn(chat: string): void {
  const before = startSources.get(chat);
  if (before && before.length > 0) {
    remember(startSources, chat, null);
    addEverSources(chat, [UNKNOWN_READ_SOURCE]);
  }
}

/**
 * The sources a chat's latest turn's marked start is explained by, or `undefined` when it is not
 * (spec `fewer-asks` §8.2, condition 3). Never answers for a clean start.
 *
 * @param chat - The chat, by its first id.
 */
export function startSourcesOf(chat: string): readonly ReadMarkSource[] | undefined {
  const sources = startSources.get(chat);
  return sources && sources.length > 0 ? sources : undefined;
}

/**
 * Forget every launch verdict and start.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetCarriedSources(): void {
  launches.clear();
  startSources.clear();
}
