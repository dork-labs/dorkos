/**
 * What a chat message carries from the chat that sent it. A message runs at its receiving agent's
 * own level (the owner 2026-10-30, DOR-3440); only a teammate's chain in a shared space rides on.
 *
 * @module services/conversations/chat-messages/chat-message-ceiling
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { joinCeilings, keyLimitOf } from '@dorkos/shared/merged-holds';
import { wordsGoAsTyped } from '@dorkos/shared/message-words';
import { READ_ONLY_LEVEL } from '@dorkos/shared/permission-semantics';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import {
  ceilingCarrying,
  marksHold,
  marksOfLevel,
  mayJoinRunningTurn,
  mergeMarks,
  NO_MARKS,
  type TurnMarks,
} from '../../core/turn-power/turn-marks.js';
import {
  marksOf,
  noteCarryJoinedTurn,
  unknownLevelMarks,
} from '../../core/turn-power/turn-levels.js';
import {
  carryEverOutside,
  chatReadOutsideWords,
  everySourcePasses,
  noteCarriedLaunch,
  noteSwitchCarry,
  noteTrustedCarry,
  readChatOutsideWords,
  sendingChatHolds,
  sendingChatSources,
  sourcesPassedUnheld,
} from '../../core/turn-power/chat-outside-words.js';
import type { CarriedHoldRead, ReadMarkSource } from '@dorkos/shared/computer-records';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import type { TurnOrigin } from '../../session/origin/turn-origin.js';
import {
  parseStoredSources,
  storedSources,
} from '../../../lib/mark-sources/stored-mark-sources.js';

/** The calling chat, as the verified turn names it. */
export interface ChatCaller {
  /** The calling chat's id. */
  sessionId: string;
  /** The calling agent's home. */
  agentPath: string;
  /** For a report, set by the server alone: the marks of the turn it speaks for, read as it ended. */
  marksAtTurnEnd?: TurnMarks;
  /** Server report snapshot: outside words read before a restart remain outside words. */
  outsideWordsAtTurnEnd?: boolean;
  /** For a report, set by the server alone: the API key's limit on the turn it speaks for. */
  keyLimitAtTurnEnd?: TurnPermissionCeiling;
  /**
   * Set by the server alone: the words came from a turn whose sources can't be named here (a
   * heartbeat's lines from a marked beat), so the message holds its receiver with an unknown source.
   */
  carriesUnknown?: true;
  /** For a report, set by the server alone: who started the chain of the turn it speaks for. */
  chainOriginAtTurnEnd?: ChainOrigin;
}

/** What a row stores when its sender's turn carried no teammate's chain. */
const NO_BOUND = 'none';

/**
 * The bound a row stores beside its teammate's chain when its sender's turn held a network hold.
 * It names the sources the sending chat ever read when they were recorded (spec `fewer-asks` §8.2,
 * condition 1), as trust matches them (`lib/mark-sources`), never what was read.
 */
const CARRIED_HOLD = { carriedOutsider: true } as const;

/** The hold a row stores: with the sender's sources when they were recorded and fit. */
function carriedHoldOf(sessionId: string): object {
  const sources = sendingChatSources(sessionId);
  const stored = sources === undefined ? undefined : storedSources(sources);
  return stored === undefined ? CARRIED_HOLD : { ...CARRIED_HOLD, sources: stored };
}

/**
 * The bound a row stores when its sender's chat had read outside words (DOR-4029): the turn it
 * starts is noted as one that read them too. A record, never a cap or a mark: it lowers nothing.
 */
const CARRIED_WORDS = { carriedWords: true } as const;

/**
 * The bound a row stores when its sender holds nothing because the owner trusts every source its
 * chat read (spec `fewer-asks` §8.2 part c): those sources, so the receiver takes them into its
 * own history and its own sends are judged against the trusted list then. Never a hold or a mark:
 * it only ever adds sources. A set too large to store keeps the hold instead.
 */
function carriedTrustedOf(sessionId: string): object | undefined {
  const sources = sourcesPassedUnheld(sessionId);
  if (sources === undefined) return undefined;
  const stored = storedSources(sources);
  return stored === undefined ? CARRIED_HOLD : { carriedTrusted: true, sources: stored };
}

/**
 * What a chat message row stores as its sender's bound (`ceilingJson`): a teammate's chain, the
 * sender's network hold, which the turn it starts carries as a mark (DOR-3561), never a cap, and
 * whether the sender's chat had read outside words, which the turn it starts is noted with
 * (DOR-4029). Kept on the row, so a message queued before a restart still carries them.
 *
 * A report can go long after the turn it speaks for, while the sender's latest turn is unmarked,
 * so `caller.marksAtTurnEnd` keeps that turn's marks on the row (DOR-3720), and
 * `caller.keyLimitAtTurnEnd` the limit of the API key whose work it did. Only the server's own
 * report path sets them; no tool's input reaches a caller.
 *
 * @param deps - Reads the sending chat's level (`passedOnLevelOf`).
 * @param caller - The sending chat and its agent, and for a report the marks of its turn.
 */
export function senderCeilingJson(
  deps: {
    turnLevelOf: (sessionId: string) => TurnPermissionLevel | undefined;
    scheduledOriginOf?: (sessionId: string) => ScheduledOrigin | null;
  },
  caller: ChatCaller
): string {
  const unknown = caller.carriesUnknown === true;
  const atTurnEnd = unknown
    ? mergeMarks(caller.marksAtTurnEnd ?? NO_MARKS, { outsider: true })
    : (caller.marksAtTurnEnd ?? NO_MARKS);
  const level = deps.turnLevelOf(caller.sessionId);
  const marks =
    level !== undefined
      ? marksOfLevel(level)
      : unknownLevelMarks([caller.sessionId], caller.agentPath);
  const carried = ceilingCarrying(mergeMarks(marks, atTurnEnd));
  // A hold carries the sender's outside words with it (`parseCarriedWords`); only an unheld
  // sender's words need a bound of their own. Both are read from the sending chat alone, never
  // its agent's other chats (DOR-4698).
  const levelKnown =
    level !== undefined || deps.turnLevelOf(primaryOf(caller.sessionId)) !== undefined;
  // A sender whose every read the owner trusts for it now holds nothing (§8.2 part c).
  const held =
    sendingChatHolds(caller.sessionId, levelKnown, caller.agentPath) || marksHold(atTurnEnd);
  // Words from a source nobody can name carry no source list: the receiver holds as unknown.
  const flag = unknown
    ? CARRIED_HOLD
    : held
      ? carriedHoldOf(caller.sessionId)
      : caller.outsideWordsAtTurnEnd === true || chatReadOutsideWords(caller.sessionId)
        ? CARRIED_WORDS
        : carriedTrustedOf(caller.sessionId);
  const scheduledOrigin = deps.scheduledOriginOf?.(caller.sessionId) ?? undefined;
  const keyLimit = caller.keyLimitAtTurnEnd && { keyLimit: caller.keyLimitAtTurnEnd };
  const origin = scheduledOrigin && { scheduledOrigin };
  const bounds = [carried, flag, origin, keyLimit].filter(Boolean);
  if (!flag && !origin && !keyLimit) return JSON.stringify(carried ?? NO_BOUND);
  return JSON.stringify(bounds);
}

/** The scheduled thing behind the turn that sent a message: a task's run, or a heartbeat. */
type ScheduledOrigin = 'run' | 'heartbeat';

/** The scheduled thing a row's sender was working for when it sent, as {@link senderCeilingJson} saved it. */
function rowScheduledOrigin(json: string): ScheduledOrigin | undefined {
  try {
    const value = JSON.parse(json) as unknown;
    const saved = (Array.isArray(value) ? (value as unknown[]) : [])
      .map((bound) => (bound as { scheduledOrigin?: unknown } | null)?.scheduledOrigin)
      .find((origin) => origin !== undefined);
    if (saved === undefined) return undefined;
    // A word this build does not know still counts as a run, the stricter answer.
    return saved === 'heartbeat' ? 'heartbeat' : 'run';
  } catch {
    return undefined;
  }
}

/**
 * What a turn telling the sender about its own message carries from that message: its marks, its
 * teammate's chain, and the scheduled run it was sent for. Read from the row, so a later turn of
 * either chat changes none of it.
 *
 * @param row - The message's row.
 */
export function carriedBackToSender(row: SentRow & { fromSessionId: string }): {
  outsider: boolean;
  permissionCeiling?: TurnPermissionCeiling;
  scheduledOrigin?: ScheduledOrigin;
} {
  // Its own agent and chat read it back, so trust is judged for that agent alone.
  const own = { ceilingJson: row.ceilingJson, fromAgentPath: row.fromAgentPath };
  const sources = boundSources(row.ceilingJson, 'carriedTrusted');
  const passes =
    parseCarriedTrusted(own.ceilingJson) &&
    sources !== undefined &&
    everySourcePasses(sources, own.fromAgentPath);
  if (passes) noteTrustedCarry(primaryOf(row.fromSessionId), sources);
  const permissionCeiling = parseCeiling(row.ceilingJson);
  const scheduledOrigin = rowScheduledOrigin(row.ceilingJson);
  return {
    outsider:
      parseCarriedWords(row.ceilingJson) || (parseCarriedTrusted(row.ceilingJson) && !passes),
    ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    ...(scheduledOrigin ? { scheduledOrigin } : {}),
  };
}

/** Whether one stored bound (or list of them) holds an object with `key` set to `true`. */
function storedFlag(
  json: string,
  key: 'carriedOutsider' | 'carriedWords' | 'carriedTrusted'
): boolean {
  try {
    const value = JSON.parse(json) as unknown;
    return (Array.isArray(value) ? value : [value]).some(
      (bound) =>
        typeof bound === 'object' &&
        bound !== null &&
        (bound as Record<string, unknown>)[key] === true
    );
  } catch {
    return false;
  }
}

/**
 * The sources a stored bound names (a hold's, or a trusted sender's), or `undefined` when it names
 * none that can be read: a row from before they were stored, a sender whose set was not recorded,
 * an empty set, or any entry that does not parse (spec `fewer-asks` §8.2, condition 2).
 */
function boundSources(
  json: string,
  key: 'carriedOutsider' | 'carriedTrusted'
): readonly ReadMarkSource[] | undefined {
  try {
    const value = JSON.parse(json) as unknown;
    const bound = (Array.isArray(value) ? value : [value]).find(
      (one) =>
        typeof one === 'object' && one !== null && (one as Record<string, unknown>)[key] === true
    ) as { sources?: unknown } | undefined;
    return parseStoredSources(bound?.sources);
  } catch {
    return undefined;
  }
}

/**
 * A stored row, and the sending agent and the two chats it names, when it has them. The server
 * names `toAgentPath` itself for a receiving chat with no record yet (a new heartbeat chat).
 */
export type SentRow = {
  ceilingJson: string;
  fromAgentPath?: string;
  fromSessionId?: string;
  toSessionId?: string;
  toAgentPath?: string;
};

/** The agent a chat belongs to, as the server holds it; wired with the launch note. */
type ChatAgentLookup = (sessionId: string) => string | undefined;

/** The receiving chat's agent, for judging a trusted-only row (§7.3); unwired, nobody's. */
let agentOfChat: ChatAgentLookup | undefined;

/** The agent of a row's receiving chat, from the server's record, or `undefined`. */
function receiverOf(row: SentRow): string | undefined {
  if (row.toAgentPath !== undefined) return row.toAgentPath;
  try {
    return row.toSessionId ? agentOfChat?.(row.toSessionId) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A row a trusted-only sender wrote, judged again now, against the trusted list as it is when the
 * row is read (§8.2.1 option 1), for BOTH agents: every source must pass for its sender and for
 * the receiving chat's agent, so an agent the owner did not make never takes the list through
 * another agent's words (§7.3). `passes` when they do; its sources once any does not (read as a
 * hold with them); `unreadable` when they don't read back (a hold with none); `undefined` for any
 * other row.
 */
function trustedRowNow(
  row: SentRow
): 'passes' | 'unreadable' | readonly ReadMarkSource[] | undefined {
  if (!storedFlag(row.ceilingJson, 'carriedTrusted')) return undefined;
  const sources = boundSources(row.ceilingJson, 'carriedTrusted');
  if (sources === undefined) return 'unreadable';
  const passes =
    everySourcePasses(sources, row.fromAgentPath) && everySourcePasses(sources, receiverOf(row));
  return passes ? 'passes' : sources;
}

/** Whether a row carries a hold now: stored, or a trusted-only row that no longer passes. */
function rowHoldsNow(row: SentRow): boolean {
  if (parseCarriedHold(row.ceilingJson)) return true;
  const trusted = trustedRowNow(row);
  return trusted !== undefined && trusted !== 'passes';
}

/**
 * Take each trusted-only row that still passes into its receiving chat's read history (§8.2 part
 * c), keyed by the chat, before anything reads that chat again. A row that no longer passes is
 * read as a hold instead ({@link rowsHoldOf}).
 *
 * @param rows - The chat message rows.
 */
function takeTrustedSources(rows: readonly SentRow[]): void {
  for (const row of rows) {
    if (trustedRowNow(row) !== 'passes') continue;
    const target = row.toSessionId;
    const sources = boundSources(row.ceilingJson, 'carriedTrusted');
    if (target === undefined || sources === undefined) continue;
    noteTrustedCarry(primaryOf(target), sources);
    // Passed only because the receiver is Off: its kept checks still count them (D9).
    noteSwitchCarry(target, receiverOf(row), sources);
  }
}

/**
 * Copy each sending chat's saved record of where it took outside words from to the receiving
 * chat's: the message may quote any of them, whatever bound its row stored. A record only.
 */
function copySendersRecords(rows: readonly SentRow[]): void {
  for (const { fromSessionId, toSessionId } of rows) {
    if (fromSessionId && toSessionId) carryEverOutside(fromSessionId, toSessionId);
  }
}

/**
 * The dispatcher's launch note (spec `fewer-asks` §8.2): what the launch's carried hold read from,
 * with trust named for the receiving chat's own agent. Wires how a receiving chat's agent is read,
 * which every read of a trusted-only row here uses; until then such a row holds.
 *
 * @param agentOf - The agent a chat belongs to, as the server holds it.
 */
export function carriedLaunchNoteFrom(
  agentOf: ChatAgentLookup
): (runtimeMessageId: string, chat: string, read: CarriedHoldRead, besideHold: boolean) => void {
  agentOfChat = agentOf;
  return (runtimeMessageId, chat, read, besideHold) =>
    // The carried row names trust for the chat's own agent, never the folder a turn stands in.
    noteCarriedLaunch(runtimeMessageId, chat, read, besideHold, safeAgentOf(agentOf, chat));
}

/**
 * Note what the rows of a message that joined a chat's running turn carried (a steer): their hold
 * or outside words, and the sources they passed on with no hold (§8.2).
 *
 * @param sessionId - The chat whose turn the message joined.
 * @param rows - The message's chat message rows.
 */
export function noteRowsJoinedTurn(sessionId: string, rows: readonly SentRow[]): void {
  noteCarryJoinedTurn(sessionId, rowsHoldOf(rows), rowsCarryWords(rows));
}

/**
 * What the sending rows behind a queue row carried (spec `fewer-asks` §8.2): no hold, a hold with
 * no recorded set, or a hold and every source the carrying rows named. A row that carries its
 * sender's hold or outside words without a set leaves the whole launch unrecorded.
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsHoldOf(rows: readonly SentRow[]): CarriedHoldRead {
  // The one read every launch and steer makes of its rows: a trusted-only row that still passes
  // holds nothing, and its sources join the receiving chat's history here, before its turn reads
  // anything, so no path runs the words without them (§8.2 part c).
  takeTrustedSources(rows);
  copySendersRecords(rows);
  if (!rowsCarryHold(rows)) return false;
  const sources: ReadMarkSource[] = [];
  for (const row of rows) {
    // A trusted-only row whose sources no longer all pass holds with them (§8.2.1 option 1).
    const trusted = trustedRowNow(row);
    if (trusted === 'unreadable') return true;
    if (trusted !== undefined && trusted !== 'passes') {
      sources.push(...trusted);
      continue;
    }
    if (!parseCarriedWords(row.ceilingJson)) continue;
    const stored = parseCarriedHold(row.ceilingJson)
      ? boundSources(row.ceilingJson, 'carriedOutsider')
      : undefined;
    if (stored === undefined) return true;
    sources.push(...stored);
  }
  return { sources };
}

/** The source of words a row carries without naming where they came from. */
const UNNAMED: ReadMarkSource = Object.freeze({ kind: 'unknown' });

/**
 * Where the words one row carries came from (spec `fewer-asks` §8.2.1): the sources its hold
 * names, or a trusted-only sender's (§8.2 part c, judged by the reader's check at its own time),
 * an unknown source for a set that names none or for outside words carried unheld, and nothing
 * for a row that carries no outside words.
 *
 * @param json - The row's `ceilingJson`.
 */
export function rowCarriedSources(json: string): readonly ReadMarkSource[] {
  if (parseCarriedHold(json)) return boundSources(json, 'carriedOutsider') ?? [UNNAMED];
  if (parseCarriedTrusted(json)) return boundSources(json, 'carriedTrusted') ?? [UNNAMED];
  return parseCarriedWords(json) ? [UNNAMED] : [];
}

/**
 * Whether a stored bound names sources a trusted-only sender passed on with no hold (§8.2 part
 * c). A route that cannot take them into the receiver's history reads such a row as a hold.
 *
 * @param json - The row's `ceilingJson`.
 */
export function parseCarriedTrusted(json: string): boolean {
  return storedFlag(json, 'carriedTrusted');
}

/**
 * Whether a stored bound carries its sender's network hold on (DOR-3561). A row from before the
 * hold was stored carries none.
 *
 * @param json - The row's `ceilingJson`.
 */
export function parseCarriedHold(json: string): boolean {
  return storedFlag(json, 'carriedOutsider');
}

/**
 * Whether a stored bound carries its sender's outside words on (DOR-4029). A held sender's row
 * carries them too; a row from before they were stored carries its hold alone, and that counts.
 *
 * @param json - The row's `ceilingJson`.
 */
export function parseCarriedWords(json: string): boolean {
  return storedFlag(json, 'carriedWords') || storedFlag(json, 'carriedOutsider');
}

/** A ceiling as the list of bounds that all hold. */
export function boundsOf(ceiling: TurnPermissionCeiling): readonly TurnPermissionBound[] {
  return Array.isArray(ceiling)
    ? (ceiling as readonly TurnPermissionBound[])
    : [ceiling as TurnPermissionBound];
}

/**
 * The API key's limit a row's bounds name, or `undefined` for none. One that does not read back is
 * the lowest there is.
 */
function storedKeyLimit(bounds: readonly object[]): TurnPermissionCeiling | undefined {
  const named = bounds.find((bound) => bound !== null && 'keyLimit' in Object(bound));
  if (named === undefined) return undefined;
  const limit = keyLimitOf(JSON.stringify((named as { keyLimit: unknown }).keyLimit));
  return limit ?? { ...READ_ONLY_LEVEL, byKey: true };
}

/**
 * What a stored bound holds the turn it starts to: an API key's limit, and a teammate's chain, as a
 * record that lowers nothing. `undefined` for any other row. An earlier build stored the chain in a
 * list beside its cap, so what it stored lowers nothing either.
 *
 * @param json - The row's `ceilingJson`.
 */
export function parseCeiling(json: string): TurnPermissionCeiling | undefined {
  try {
    const value = JSON.parse(json) as unknown;
    const bounds = (Array.isArray(value) ? value : [value]) as { teammate?: unknown }[];
    const carrier = bounds.find(
      (bound) => typeof bound === 'object' && bound !== null && Array.isArray(bound.teammate)
    );
    const chain = carrier && { teammate: carrier.teammate as TurnPermissionLevel['teammate'] };
    return joinCeilings(chain && ceilingCarrying(chain), storedKeyLimit(bounds));
  } catch {
    return undefined;
  }
}

/**
 * The ceiling a queue row launches under, from every sending row behind it: a teammate's chain or an
 * API key's limit any of them carried, or nothing.
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsCeiling(
  rows: readonly { ceilingJson: string }[]
): TurnPermissionCeiling | undefined {
  const bounds = rows.flatMap((row) => {
    const ceiling = parseCeiling(row.ceilingJson);
    return ceiling === undefined ? [] : boundsOf(ceiling);
  });
  return bounds.length === 0 ? undefined : bounds;
}

/**
 * Whether any sending row behind a queue row carries its sender's network hold on (DOR-3561).
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
function rowsCarryHold(rows: readonly SentRow[]): boolean {
  return rows.some(rowHoldsNow);
}

/**
 * Whether any sending row behind a queue row carries its sender's outside words on (DOR-4029).
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsCarryWords(rows: readonly SentRow[]): boolean {
  return rows.some((row) => parseCarriedWords(row.ceilingJson) || rowHoldsNow(row));
}

/**
 * Whether the sending rows' words go to the model as typed: none carries a key's limit or outside
 * words. No row says nothing of who sent it, so its words go as words only.
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsGoAsTyped(rows: readonly SentRow[]): boolean {
  return (
    rows.length > 0 &&
    !rowsCarryWords(rows) &&
    wordsGoAsTyped({ permissionCeiling: rowsCeiling(rows) })
  );
}

/**
 * Whether a sender's network hold, or the outside words its chat read, keep its words out of another
 * chat's running turn: the running turn holds no hold (a running turn cannot be marked, DOR-3561)
 * or read none (DOR-4029). They wait for the next turn, which the row marks and notes at launch.
 *
 * @param fromSessionId - The sending chat.
 * @param toSessionId - The chat whose turn is running.
 * @internal Exported for testing.
 */
export function holdBlocksSteer(fromSessionId: string, toSessionId: string): boolean {
  if (marksHold(marksOf(fromSessionId, undefined)) && !marksHold(marksOf(toSessionId, undefined))) {
    return true;
  }
  // A running turn whose record cannot be read is not known to be noted, so it is kept out of too.
  return chatReadOutsideWords(fromSessionId) && readChatOutsideWords(toSessionId) !== true;
}

/**
 * Whether one chat's words may join another chat's running turn.
 *
 * Unknown levels fail closed. The running turn must already be at least as
 * strict as the sender and carry every one of its marks, because neither can
 * be added after a turn starts.
 *
 * @param deps - Reads the level each chat's current turn hands on.
 * @param fromSessionId - The sending chat.
 * @param toSessionId - The chat whose turn is running.
 */
export function mayChatSteer(
  deps: { turnLevelOf: (sessionId: string) => TurnPermissionLevel | undefined },
  fromSessionId: string,
  toSessionId: string
): boolean {
  const sender = deps.turnLevelOf(fromSessionId);
  const receiver = deps.turnLevelOf(toSessionId);
  if (holdBlocksSteer(fromSessionId, toSessionId)) return false;
  return sender !== undefined && receiver !== undefined && mayJoinRunningTurn(sender, receiver);
}

/**
 * The origin of the turn a chat message starts.
 */
export const CHAT_MESSAGE_ORIGIN: TurnOrigin = { kind: 'chat-message' };

/** A chat's agent from the lookup, or `undefined` when it throws. */
function safeAgentOf(agentOf: ChatAgentLookup, chat: string): string | undefined {
  try {
    return agentOf(chat);
  } catch {
    return undefined;
  }
}
