/**
 * What a chat message carries from the chat that sent it. A message runs at its receiving agent's
 * own level (Dorian 2026-10-30, DOR-3440); only a teammate's chain in a shared space rides on.
 *
 * @module services/conversations/chat-messages/chat-message-ceiling
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import {
  ceilingCarrying,
  marksHold,
  marksOfLevel,
  mayJoinRunningTurn,
  mergeMarks,
  NO_MARKS,
  type TurnMarks,
} from '../../core/turn-power/turn-marks.js';
import { marksOf, unknownLevelMarks } from '../../core/turn-power/turn-levels.js';
import {
  chatReadOutsideWords,
  readChatOutsideWords,
  sendingChatHolds,
  sendingChatSources,
} from '../../core/turn-power/chat-outside-words.js';
import type { CarriedHoldRead, ReadMarkSource } from '@dorkos/shared/computer-records';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import type { TurnOrigin } from '../../session/origin/turn-origin.js';

/** What a row stores when its sender's turn carried no teammate's chain. */
const NO_BOUND = 'none';

/**
 * The bound a row stores beside its teammate's chain when its sender's turn held a network hold.
 * It names the sources the sending chat ever read when they were recorded (spec `fewer-asks` §8.2,
 * condition 1): a connection by its id, any other source by its kind, never what was read.
 */
const CARRIED_HOLD = { carriedOutsider: true } as const;

/** The most sources one row stores; a sender past it stores none, which keeps the hold. */
const MAX_CARRIED_SOURCES = 64;

/** A connection id, as a row may store it. */
const CONNECTION_ID = /^[\w:.-]{1,200}$/;

/** A source kind a row may store, besides a connector. */
const STORED_KINDS: ReadonlySet<string> = new Set([
  'shell-network',
  'web',
  'mcp',
  'file-place',
  'room',
  'chat',
  'memory',
  'dorkos-tool',
  'unknown',
]);

/** A source as a row stores it: its kind, and a connector's connection id. */
function storedSource(source: ReadMarkSource): { kind: string; connectionId?: string } {
  return source.kind === 'connector'
    ? { kind: 'connector', connectionId: source.connectionId }
    : { kind: source.kind };
}

/** The hold a row stores: with the sender's sources when they were recorded and fit. */
function carriedHoldOf(sessionId: string): object {
  const sources = sendingChatSources(sessionId);
  if (sources === undefined) return CARRIED_HOLD;
  // As a row stores them: seventy hosts read are one `web` source, never a bare hold.
  const stored = [
    ...new Map(sources.map(storedSource).map((one) => [JSON.stringify(one), one])).values(),
  ];
  if (stored.length > MAX_CARRIED_SOURCES) return CARRIED_HOLD;
  return { ...CARRIED_HOLD, sources: stored };
}

/**
 * The bound a row stores when its sender's chat had read outside words (DOR-4029): the turn it
 * starts is noted as one that read them too. A record, never a cap or a mark: it lowers nothing.
 */
const CARRIED_WORDS = { carriedWords: true } as const;

/**
 * What a chat message row stores as its sender's bound (`ceilingJson`): a teammate's chain, the
 * sender's network hold, which the turn it starts carries as a mark (DOR-3561), never a cap, and
 * whether the sender's chat had read outside words, which the turn it starts is noted with
 * (DOR-4029). Kept on the row, so a message queued before a restart still carries them.
 *
 * A report can go long after the turn it speaks for, while the sender's latest turn is unmarked,
 * so `caller.marksAtTurnEnd` keeps that turn's marks on the row (DOR-3720). Only the server's own
 * report path sets it; no tool's input reaches a caller.
 *
 * @param deps - Reads the sending chat's level (`passedOnLevelOf`).
 * @param caller - The sending chat and its agent, and for a report the marks of its turn.
 */
export function senderCeilingJson(
  deps: { turnLevelOf: (sessionId: string) => TurnPermissionLevel | undefined },
  caller: {
    sessionId: string;
    agentPath: string;
    marksAtTurnEnd?: TurnMarks;
    outsideWordsAtTurnEnd?: boolean;
  }
): string {
  const atTurnEnd = caller.marksAtTurnEnd ?? NO_MARKS;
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
  const held = sendingChatHolds(caller.sessionId, levelKnown) || marksHold(atTurnEnd);
  const flag = held
    ? carriedHoldOf(caller.sessionId)
    : caller.outsideWordsAtTurnEnd === true || chatReadOutsideWords(caller.sessionId)
      ? CARRIED_WORDS
      : undefined;
  if (flag === undefined) return JSON.stringify(carried ?? NO_BOUND);
  return JSON.stringify(carried === undefined ? [flag] : [carried, flag]);
}

/** Whether one stored bound (or list of them) holds an object with `key` set to `true`. */
function storedFlag(json: string, key: 'carriedOutsider' | 'carriedWords'): boolean {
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

/** A stored source back as a source, or `undefined` for anything a row could not have stored. */
function parsedSource(value: unknown): ReadMarkSource | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, connectionId } = value as { kind?: unknown; connectionId?: unknown };
  if (kind === 'connector') {
    return typeof connectionId === 'string' && CONNECTION_ID.test(connectionId)
      ? { kind: 'connector', connectionId }
      : undefined;
  }
  return typeof kind === 'string' && STORED_KINDS.has(kind)
    ? ({ kind } as ReadMarkSource)
    : undefined;
}

/**
 * The sources a stored hold names, or `undefined` when it names none that can be read: a row from
 * before they were stored, a sender whose set was not recorded, an empty set, or any entry that
 * does not parse (spec `fewer-asks` §8.2, condition 2).
 */
function storedSources(json: string): readonly ReadMarkSource[] | undefined {
  try {
    const value = JSON.parse(json) as unknown;
    const hold = (Array.isArray(value) ? value : [value]).find(
      (bound) =>
        typeof bound === 'object' &&
        bound !== null &&
        (bound as Record<string, unknown>).carriedOutsider === true
    ) as { sources?: unknown } | undefined;
    const stored = hold?.sources;
    if (!Array.isArray(stored) || stored.length === 0 || stored.length > MAX_CARRIED_SOURCES) {
      return undefined;
    }
    const sources = stored.map(parsedSource);
    return sources.every((source) => source !== undefined) ? sources : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the sending rows behind a queue row carried (spec `fewer-asks` §8.2): no hold, a hold with
 * no recorded set, or a hold and every source the carrying rows named. A row that carries its
 * sender's hold or outside words without a set leaves the whole launch unrecorded.
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsHoldOf(rows: readonly { ceilingJson: string }[]): CarriedHoldRead {
  if (!rowsCarryHold(rows)) return false;
  const sources: ReadMarkSource[] = [];
  for (const row of rows) {
    if (!parseCarriedWords(row.ceilingJson)) continue;
    const stored = parseCarriedHold(row.ceilingJson) ? storedSources(row.ceilingJson) : undefined;
    if (stored === undefined) return true;
    sources.push(...stored);
  }
  return { sources };
}

/** The source of words a row carries without naming where they came from. */
const UNNAMED: ReadMarkSource = Object.freeze({ kind: 'unknown' });

/**
 * Where the words one row carries came from (spec `fewer-asks` §8.2.1): the sources its hold
 * names, an unknown source for a hold that names none or for outside words carried unheld, and
 * nothing for a row that carries no outside words.
 *
 * @param json - The row's `ceilingJson`.
 */
export function rowCarriedSources(json: string): readonly ReadMarkSource[] {
  if (parseCarriedHold(json)) return storedSources(json) ?? [UNNAMED];
  return parseCarriedWords(json) ? [UNNAMED] : [];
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
 * The teammate's chain a stored bound holds, as a record that lowers nothing, or `undefined` for any
 * other row. An earlier build stored the chain in a list beside its cap, so what it stored lowers
 * nothing either.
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
    if (carrier === undefined) return undefined;
    return ceilingCarrying({ teammate: carrier.teammate as TurnPermissionLevel['teammate'] });
  } catch {
    return undefined;
  }
}

/**
 * The ceiling a queue row launches under, from every sending row behind it: a teammate's chain any
 * sender carried, or nothing.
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
function rowsCarryHold(rows: readonly { ceilingJson: string }[]): boolean {
  return rows.some((row) => parseCarriedHold(row.ceilingJson));
}

/**
 * Whether any sending row behind a queue row carries its sender's outside words on (DOR-4029).
 *
 * @param rows - The chat message rows joined behind the queue row.
 */
export function rowsCarryWords(rows: readonly { ceilingJson: string }[]): boolean {
  return rows.some((row) => parseCarriedWords(row.ceilingJson));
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
