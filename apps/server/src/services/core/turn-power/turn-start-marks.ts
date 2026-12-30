/**
 * How a conversation's latest turn STARTED (DOR-4693): with the outsider mark (a stranger's hold,
 * a network sign-in's, a mark carried on from earlier work, a continuation of a held turn) or clean.
 * A read during the turn adds the mark later (`markRunningTurnOutsider`) and never writes here, so
 * a check can tell a page the agent read from a turn somebody outside started. Written only as a
 * turn starts, under the id it was sent with and the conversation's first id; kept in memory and
 * bounded, oldest first, as the levels are.
 *
 * Fails closed: only a start recorded clean reads as clean. An id with no record, a restart or a
 * second id nobody linked, reads as started marked.
 *
 * @module services/core/turn-power/turn-start-marks
 */
import type { AgentRuntime, MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { CarriedHoldRead } from '@dorkos/shared/computer-records';
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import { carriesOnHeldTurn } from './turn-marks.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { isOwnersCleanTurn } from './held-chat-mark.js';
import { noteWordsJoinedTurn, startSourcesOf } from './carried-sources.js';
import {
  addEverSources,
  carryEverRead,
  everSourcesOf,
  readSourcesOf,
  type ReadMarkSource,
} from './live-outsider-turns.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';

/** How many conversations are remembered. */
const MEMORY = 10_000;

/** Each conversation's latest start: `true` started marked, `false` started clean. */
const starts = new Map<string, boolean>();

/**
 * Record how a turn started. Called by the level seam as each turn starts.
 *
 * @param sessionId - The id the turn was sent under.
 * @param outsider - Whether the turn started marked.
 */
export function noteTurnStart(sessionId: string, outsider: boolean): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    starts.delete(id);
    starts.set(id, outsider);
  }
  while (starts.size > MEMORY) starts.delete(starts.keys().next().value!);
}

/**
 * Carry how a turn started to the id its session goes by next. A marked start always carries;
 * a clean one only fills an id with no record of its own.
 *
 * @param from - The id the turn was noted under.
 * @param to - The id the session is known by now.
 */
export function aliasTurnStart(from: string, to: string): void {
  if (from === to || !starts.has(from)) return;
  if (starts.get(from) === true || !starts.has(to)) starts.set(to, starts.get(from)!);
}

/** How a conversation's latest turn started, as this process recorded it. */
export type TurnStart = 'marked' | 'clean' | 'unknown';

/**
 * How the conversation's latest turn started, under the id in hand or its first id. A marked
 * record under either wins; `unknown` when neither has one.
 *
 * @param sessionId - The conversation, by any id it answers to here.
 */
export function turnStart(sessionId: string): TurnStart {
  const ids = [sessionId, primaryOf(sessionId)];
  if (ids.some((id) => starts.get(id) === true)) return 'marked';
  return ids.some((id) => starts.get(id) === false) ? 'clean' : 'unknown';
}

/**
 * Every source the chat's current turn read outside text from (`live-outsider-turns.ts`), under
 * any id the chat answers to here.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatReadSources(sessionId: string): readonly ReadMarkSource[] {
  return readSourcesOf(primaryOf(sessionId));
}

/**
 * What the chat's latest turn's marked start is explained by, under any id the chat answers to
 * here: the sources only a recorded carried hold named (`carried-sources.ts`), or `undefined`.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatStartSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  return startSourcesOf(primaryOf(sessionId));
}

/**
 * Note that outside words reached a chat from a record that can land at any time, even mid-turn
 * (a computer's room-words record): they name no source, so the chat's set gains an unknown one,
 * and a start a carried hold explained is explained no more (spec `fewer-asks` §8.2).
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function noteWordsWithoutSource(sessionId: string): void {
  const chat = primaryOf(sessionId);
  noteWordsJoinedTurn(chat);
  addEverSources(chat, [UNKNOWN_READ_SOURCE]);
}

/**
 * Note that another chat's message joined this chat's running turn (a steer): the sources its rows
 * carried join the chat's ever-read set, whatever the turn started as, so what the chat sends on
 * still carries them (spec `fewer-asks` §8.2). A hold whose sources were not recorded, or outside
 * words with no hold, joins as an unknown source. A clean sender adds nothing.
 *
 * @param sessionId - The chat whose turn the message joined, by any id it answers to here.
 * @param read - What the message's rows carried (`rowsHoldOf`).
 * @param words - Whether any of its rows carried outside words (`rowsCarryWords`).
 */
export function noteCarryJoinedTurn(
  sessionId: string,
  read: CarriedHoldRead,
  words: boolean
): void {
  if (read === false && !words) return;
  const chat = primaryOf(sessionId);
  noteWordsJoinedTurn(chat);
  addEverSources(chat, typeof read === 'object' ? read.sources : [UNKNOWN_READ_SOURCE]);
}

/**
 * Give a chat that replaces another (a moved room seat) every source the old chat ever took
 * outside words from, or an unknown one when its set was not recorded (spec `fewer-asks` §8.2.1):
 * the new chat is seeded with what the old one said. A rename within one chat shares its set.
 *
 * @param from - The chat being replaced, by any id it answers to here.
 * @param to - The chat replacing it.
 */
export function carryEverSources(from: string, to: string): void {
  const [source, target] = [primaryOf(from), primaryOf(to)];
  if (source !== target) addEverSources(target, everSourcesOf(source) ?? [UNKNOWN_READ_SOURCE]);
}

/**
 * Give a chat that starts with another's summary what the old one ever read, as `carryEverRead`
 * does by first id. Called before {@link carryEverSources}.
 *
 * @param from - The chat being continued, by any id it answers to here.
 * @param to - The chat that continues it.
 */
export function carryReadHistory(from: string, to: string): void {
  carryEverRead(primaryOf(from), primaryOf(to));
}

/**
 * Every source the chat ever took outside text from, this process (`live-outsider-turns.ts`),
 * under any id the chat answers to here, or `undefined` when its set was not recorded.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatEverSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  return everSourcesOf(primaryOf(sessionId));
}

/**
 * Whether the conversation's latest turn started marked: `false` only for a start recorded clean.
 *
 * @param sessionId - The conversation, by any id it answers to here.
 * @internal Exported for testing.
 */
export function turnStartedMarked(sessionId: string): boolean {
  return turnStart(sessionId) !== 'clean';
}

// ── Who started the chain (DOR-5645) ─────────────────────────────────────────────────────────
//
// Beside how a turn started, WHO started the chain it belongs to (`ChainOrigin`, Security's ruling
// B2): `team`, `stranger` or `unknown`. Only the Linear allowance reads it. Holds, ceilings and
// marks never read it, so it changes nothing about when an agent is held.
//
// It is separate from the outsider mark on purpose. A read of outside text marks a turn (and every
// room post it writes, DOR-4587), but a read is not a stranger starting the chain: an agent the
// owner asked to look at our own Linear posts marked, and the agent its post wakes is still on the
// owner's chain. The mark cannot tell those apart; this record can.
//
// Set server-side only, never from what an author or an agent passes:
//
// - at a turn's start, at the level seam ({@link noteChainOriginAtStart}): the owner's own clean
//   send is `team`; a room turn takes what its runner worked out from what the turn was shown
//   ({@link noteRoomChainOrigin}); a stranger's hold is `stranger`; everything else (another
//   chat's message, a task, a heartbeat, a relay, a hand-off, staged words) is `unknown`;
// - when words join a running turn (a steer or a stage), which only ever loosens `team` to
//   `unknown` ({@link loosenChainOrigin});
// - on a rename or a moved seat, which carries it ({@link aliasChainOrigin},
//   {@link carryChainOrigin}).
//
// A room post keeps its writer chat's origin in the rooms layer (`rooms/limits/chain-origin.ts`).
// Fails closed like the starts above: a restart or an id nobody linked reads as `unknown`.

/** Each chat's latest turn's chain origin, under the id it was sent with and its first id. */
const origins = new Map<string, ChainOrigin>();
/**
 * What a room runner worked out for the room turn it is about to hand over, by the turn's own id
 * (`roomTurn.turnId`), so a turn still queued on a seat can never take a later turn's verdict.
 */
const pendingRoom = new Map<string, ChainOrigin>();
/**
 * Room seat chats a `stranger` turn ran on (Security's Must on #5197). A seat is one model session,
 * and its own history keeps a stranger's words after the room window has moved on, so every later
 * room turn on the same chat is `stranger` too. Only a fresh chat starts clean; a rename keeps it.
 * `unknown` is not kept: it means unproven, not tainted. In memory, like the rest: a restart
 * forgets it.
 */
const strangerSeats = new Map<string, true>();
/**
 * Room seat chats this process saw born: their first turn launched here, with no row before it
 * (Security's condition 1 on switching the allowance on). Only such a seat's room turn can be
 * `team`. A seat older than the process, one evicted from here, or one that ran a `stranger` turn
 * reads `unknown` at best, because its history may hold a stranger's words that
 * {@link strangerSeats} no longer remembers (a restart, an eviction). A durable flag would let an
 * older seat be `team` again; until then this fails closed.
 */
const seatsBornHere = new Map<string, true>();
/**
 * Chats whose latest turn this process saw start, from a start that can't carry a stranger's
 * words unmarked: the owner's own clean send, a room turn proven `team`, or a plain start (a
 * schedule, a heartbeat, another chat's message), never a continuation, a staged or steered turn,
 * a bridged one, or a room turn not proven `team`. Only these take the "Outside text" switch
 * (spec `fewer-asks` §7.1, bar 3): `unknown` alone may be a stranger's chain this process
 * forgot. Fails closed like the rest: a restart, an eviction or an id nobody linked reads as not
 * known.
 */
const knownStarts = new Map<string, true>();
/**
 * Chats whose next start runs a schedule a marked turn once made or edited (Security's condition
 * on the switch): that start is never plain, whoever approved the schedule since. Taken at the
 * start it was noted for.
 */
const flaggedStarts = new Map<string, true>();

/**
 * Note that the turn about to start in this chat runs a schedule a marked turn once made or
 * edited, so it never takes the "Outside text" switch. Called by the scheduler just before it
 * opens the run's turn.
 *
 * @param sessionId - The chat the run starts in.
 */
export function noteFlaggedStart(sessionId: string): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    rememberOrigin(flaggedStarts, id, true);
  }
}

/**
 * Note that a room seat chat's first turn is launching in this process, so its whole history is
 * this process's to know. Called as a room turn starts whose launch found the chat had no row yet
 * (`roomTurn.firstTurn`).
 *
 * @param sessionId - The seat chat, by the id its first turn is sent under.
 * @internal Exported for testing.
 */
export function noteSeatBornHere(sessionId: string): void {
  // A seat that already ran a stranger's turn is never clean again, however its launch read.
  if ([sessionId, primaryOf(sessionId)].some((id) => strangerSeats.has(id))) return;
  rememberOrigin(seatsBornHere, sessionId, true);
}

/** Set a key as the newest, dropping the oldest past the bound. */
function rememberOrigin<T>(map: Map<string, T>, key: string, origin: T): void {
  map.delete(key);
  map.set(key, origin);
  while (map.size > MEMORY) map.delete(map.keys().next().value!);
}

function noteChat(sessionId: string, origin: ChainOrigin): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) rememberOrigin(origins, id, origin);
}

/**
 * Note what a room turn's runner worked out from every message the turn answers or was shown,
 * just before it hands the turn over. The level seam takes it as that turn starts.
 *
 * @param turnId - The room turn's own id, which reaches the seam as `roomTurn.turnId`.
 * @param origin - The turn's chain origin.
 */
export function noteRoomChainOrigin(turnId: string, origin: ChainOrigin): void {
  rememberOrigin(pendingRoom, turnId, origin);
}

/**
 * A room turn's origin on its seat's chat: once a chat ran a `stranger` turn, it stays so; and it
 * is `team` only on a seat born in this process ({@link seatsBornHere}).
 */
function roomOriginOnSeat(sessionId: string, origin: ChainOrigin): ChainOrigin {
  const ids = [...new Set([sessionId, primaryOf(sessionId)])];
  if (origin === 'stranger') {
    rememberOrigin(strangerSeats, sessionId, true);
    // Never clean again, even once the stranger note is evicted.
    for (const id of ids) seatsBornHere.delete(id);
  }
  if (ids.some((id) => strangerSeats.has(id))) return 'stranger';
  if (origin === 'team' && !ids.some((id) => seatsBornHere.has(id))) return 'unknown';
  return origin;
}

/**
 * Note that words from somewhere other than the turn's own start reached the chat: another chat's
 * steer or stage into its running turn. A `team` record becomes `unknown`; nothing ever becomes
 * cleaner.
 *
 * @param sessionId - The chat.
 */
function loosenChainOrigin(sessionId: string): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    if (origins.get(id) === 'team') rememberOrigin(origins, id, 'unknown');
    knownStarts.delete(id);
  }
}

/**
 * Wrap a runtime so words delivered into a running turn ({@link AgentRuntime.deliverIntoTurn}, the
 * one ingress for a steer and a stage) loosen that chat's origin first: another chat's words
 * joining a turn the owner started do not keep it `team`, and a start a carried hold explained
 * is explained no more (`carried-sources.ts`).
 *
 * @param runtime - The runtime the level seam wraps.
 */
export function loosenOriginOnDelivery(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== 'deliverIntoTurn' || typeof value !== 'function') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (sessionId: string, ...rest: unknown[]) => {
        loosenChainOrigin(sessionId);
        // Nor does what its start carried explain it any more (Fewer asks §8.2).
        noteWordsJoinedTurn(primaryOf(sessionId));
        return (value as (...args: unknown[]) => unknown).call(target, sessionId, ...rest);
      };
    },
  });
}

/**
 * Record a turn's chain origin as it starts. Called by the level seam once per real start, with the
 * options the outermost wrapper handed on and the level the turn runs at.
 *
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
export function noteChainOriginAtStart(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel
): void {
  const turnId = opts?.roomTurn?.turnId;
  const pending = turnId === undefined ? undefined : pendingRoom.get(turnId);
  if (turnId !== undefined) pendingRoom.delete(turnId);
  let origin = originAtStart(sessionId, opts, level, pending);
  if (opts?.roomTurn?.firstTurn === true) noteSeatBornHere(sessionId);
  if (opts?.roomTurn !== undefined) origin = roomOriginOnSeat(sessionId, origin);
  // Words another chat staged ride this turn as context: not the owner's alone, whoever sent it.
  const staged = opts?.additionalContext?.some((entry) => entry.kind === 'staged_context');
  const final = origin === 'team' && staged === true ? 'unknown' : origin;
  noteChat(sessionId, final);
  const ids = [...new Set([sessionId, primaryOf(sessionId)])];
  const flagged = ids.some((id) => flaggedStarts.has(id));
  for (const id of ids) flaggedStarts.delete(id);
  noteKnownStart(
    sessionId,
    !flagged && (final === 'team' || (final === 'unknown' && plainStart(opts, staged)))
  );
}

/**
 * A start nothing about it can tie to a stranger: not resumed, steered, staged, a room's, or
 * started from outside (a bridged message, a webhook, a message from outside), as
 * `mark-record.ts` names stranger starts.
 */
function plainStart(opts: MessageOpts | undefined, staged: boolean | undefined): boolean {
  if (carriesOnHeldTurn(opts) || opts?.roomTurn !== undefined || staged === true) {
    return false;
  }
  const starter = opts?.turnStarter;
  return (
    starter !== 'telegram' &&
    starter !== 'slack' &&
    starter !== 'webhook' &&
    starter !== 'outside-message'
  );
}

function noteKnownStart(sessionId: string, known: boolean): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    if (known) rememberOrigin(knownStarts, id, true);
    else knownStarts.delete(id);
  }
}

/**
 * Whether the "Outside text" switch may let a read through in this chat's turn: its chain is
 * `team`, or this process saw its latest turn start plainly ({@link knownStarts}). Never for a
 * `stranger` chain, nor one this process can't place.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function startTakesOutsideTextSwitch(sessionId: string): boolean {
  const origin = chainOriginOf(sessionId);
  if (origin === 'team') return true;
  if (origin === 'stranger') return false;
  const ids = [...new Set([sessionId, primaryOf(sessionId)])];
  // Some id says known, and no id holds a record that isn't.
  return (
    ids.some((id) => knownStarts.has(id)) &&
    ids.every((id) => knownStarts.has(id) || !origins.has(id))
  );
}

function originAtStart(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel,
  pending: ChainOrigin | undefined
): ChainOrigin {
  // A continuation picks up the held turn before it: still that turn's chain, never a cleaner one.
  const ceiling = opts?.permissionCeiling;
  const strangers = ceiling !== undefined && ceilingHoldsForOutsider(ceiling);
  if (carriesOnHeldTurn(opts)) {
    if (strangers && opts?.continuationHold !== true) return 'stranger';
    // A room builds its cut turn again, so it also says whose posts the turn answers.
    const stranger = pending === 'stranger' || chainOriginOf(sessionId) === 'stranger';
    return stranger ? 'stranger' : 'unknown';
  }
  if (isOwnersCleanTurn(opts)) return 'team';
  if (strangers) return 'stranger';
  const bridged = opts?.turnStarter === 'telegram' || opts?.turnStarter === 'slack';
  if (bridged && level.outsider === true) return 'stranger';
  if (opts?.roomTurn !== undefined) return pending ?? 'unknown';
  return 'unknown';
}

/**
 * Who started the chain the chat's latest turn belongs to: the reader the Linear allowance asks. A
 * `stranger` record under either the id in hand or the chat's first id wins; `team` only when one
 * says so and neither says stranger; `unknown` when this process recorded nothing.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chainOriginOf(sessionId: string): ChainOrigin {
  const found = [sessionId, primaryOf(sessionId)].flatMap((id) => origins.get(id) ?? []);
  return found.length === 0 ? 'unknown' : strictestOrigin(found);
}

/**
 * Carry a chat's origin to the id it goes by next (a runtime renaming a first turn's session): the
 * stricter of the two when the new id already has a record, so nothing is lifted.
 *
 * @param from - The id the turn was noted under.
 * @param to - The id the chat is known by now.
 */
export function aliasChainOrigin(from: string, to: string): void {
  // The same chat under a new id keeps a stranger's words.
  if (from !== to && strangerSeats.has(from)) rememberOrigin(strangerSeats, to, true);
  // A renamed seat born here is still that seat, unless the new id ran a stranger's turn.
  if (from !== to && seatsBornHere.has(from) && !strangerSeats.has(to)) {
    rememberOrigin(seatsBornHere, to, true);
  }
  const origin = origins.get(from);
  if (from === to || origin === undefined) return;
  const existing = origins.get(to);
  carryKnownStart(from, to, existing === undefined);
  rememberOrigin(
    origins,
    to,
    existing === undefined ? origin : strictestOrigin([existing, origin])
  );
}

/** The new id is a known start only when the old one was and the new one held no other record. */
function carryKnownStart(from: string, to: string, toWasEmpty: boolean): void {
  if (knownStarts.has(from) && (toWasEmpty || knownStarts.has(to))) {
    rememberOrigin(knownStarts, to, true);
  } else knownStarts.delete(to);
}

/**
 * Carry a chat's origin onto a DIFFERENT chat that replaces it (a room seat moved to a fresh
 * session): the strictest of the two, so nothing is lifted.
 *
 * @param from - The chat being replaced.
 * @param to - The chat replacing it.
 */
export function carryChainOrigin(from: string, to: string): void {
  const origin = origins.get(from);
  if (from === to || origin === undefined) return;
  const existing = origins.get(to);
  carryKnownStart(from, to, existing === undefined);
  rememberOrigin(
    origins,
    to,
    existing === undefined ? origin : strictestOrigin([existing, origin])
  );
}

/**
 * Forget every chain origin, stranger seat, seat born here and pending room note, as a restart
 * does. For tests.
 *
 * @internal Exported for testing.
 */
export function resetChainOrigins(): void {
  origins.clear();
  pendingRoom.clear();
  strangerSeats.clear();
  seatsBornHere.clear();
  knownStarts.clear();
  flaggedStarts.clear();
}
