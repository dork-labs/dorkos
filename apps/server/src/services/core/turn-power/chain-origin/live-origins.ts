/**
 * Who started the chain each chat's latest turn belongs to, as THIS process alone saw it
 * (DOR-5645): kept in memory and bounded, oldest first. Every hop between direct chats is
 * `unknown` here, and a restart forgets everything.
 *
 * The saved record (`saved-origins.ts`) answers in more cases. The Linear allowance and the
 * "Outside text" switch were ruled on with these narrower answers, so they read this one
 * ({@link liveChainOriginOf}, {@link startTakesOutsideTextSwitch}) until they are ruled on again.
 *
 * It is separate from the outsider mark on purpose. A read of outside text marks a turn (and every
 * room post it writes, DOR-4587), but a read is not a stranger starting the chain: an agent the
 * owner asked to look at our own Linear posts marked, and the agent its post wakes is still on the
 * owner's chain. Holds, ceilings and marks never read it.
 *
 * Set server-side only, never from what an author or an agent passes:
 *
 * - at a turn's start ({@link noteLiveOriginAtStart}): the owner's own clean send is `team`; a room
 *   turn takes what its runner worked out from what the turn was shown
 *   ({@link noteLiveRoomOrigin}); a stranger's hold is `stranger`; everything else is `unknown`;
 * - when words join a running turn, which only ever loosens `team` to `unknown`
 *   ({@link loosenLiveOrigin});
 * - on a rename or a moved seat, which carries it ({@link aliasLiveOrigin},
 *   {@link carryLiveOrigin}).
 *
 * @module services/core/turn-power/chain-origin/live-origins
 */
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { primaryOf } from '../continuation-hold.js';
import { isOwnersCleanTurn } from '../held-chat-mark.js';
import { carriesOnHeldTurn } from '../turn-marks.js';

/** How many conversations are remembered. */
const MEMORY = 10_000;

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
export function noteLiveRoomOrigin(turnId: string, origin: ChainOrigin): void {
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
export function loosenLiveOrigin(sessionId: string): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    if (origins.get(id) === 'team') rememberOrigin(origins, id, 'unknown');
    knownStarts.delete(id);
  }
}

/**
 * Record a turn's chain origin as it starts. Called by the level seam once per real start, with the
 * options the outermost wrapper handed on and the level the turn runs at.
 *
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
export function noteLiveOriginAtStart(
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
  const origin = liveChainOriginOf(sessionId);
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
    const stranger = pending === 'stranger' || liveChainOriginOf(sessionId) === 'stranger';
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
 * Who started the chain the chat's latest turn belongs to, as this process alone saw it: the reader
 * the Linear allowance and the "Outside text" switch ask. A `stranger` record under either the id
 * in hand or the chat's first id wins; `team` only when one says so and neither says stranger;
 * `unknown` when this process recorded nothing.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function liveChainOriginOf(sessionId: string): ChainOrigin {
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
export function aliasLiveOrigin(from: string, to: string): void {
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
export function carryLiveOrigin(from: string, to: string): void {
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
 */
export function resetLiveOrigins(): void {
  origins.clear();
  pendingRoom.clear();
  strangerSeats.clear();
  seatsBornHere.clear();
  knownStarts.clear();
  flaggedStarts.clear();
}
