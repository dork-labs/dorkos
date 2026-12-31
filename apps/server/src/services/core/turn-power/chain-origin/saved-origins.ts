/**
 * Who started the chain each chat's latest turn belongs to (DOR-5645), as a saved record a restart
 * keeps: `team`, `stranger` or `unknown`. It says nothing about reads: holds, ceilings and marks
 * never read it.
 *
 * Set server-side only, never from what an author or an agent passes:
 *
 * - at a turn's start ({@link noteSavedOriginAtStart}): the owner's own clean send is `team`; a
 *   message, report or spin-off start takes its sender's (`message-origins.ts`); a room turn takes
 *   what its runner worked out from what it was given; a stranger's hold is `stranger`; everything
 *   else (a schedule, a heartbeat, a relay, staged words) is `unknown`;
 * - when words join a running turn ({@link joinDeliveredOrigin}), which take the strictest of the
 *   turn's and their own;
 * - on a rename, a moved seat or a fork, which carries it (`origin-records.ts`).
 *
 * A chat a stranger's turn ever ran in stays `stranger`: its own history keeps those words. And
 * only a chat whose whole history is accounted for takes `team` from anything but the owner typing
 * into it: one recorded since its first turn, or a room seat older than the record whose room's
 * records show only the team ({@link setOlderSeatReader}).
 *
 * @module services/core/turn-power/chain-origin/saved-origins
 */
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../../lib/logger.js';
import { chatHeldStrangerWords } from '../continuation-hold.js';
import { isOwnersCleanTurn } from '../held-chat-mark.js';
import { ownerMadeAgentAt } from '../mark-record/trusted-sources.js';
import { carriesOnHeldTurn } from '../turn-marks.js';
import { takeMessageOrigin } from './message-origins.js';
import {
  historyIsKnown,
  isFirstTurnOf,
  originRecordOf,
  saveOriginRecord,
  type ChatHistory,
  type OriginRecord,
} from './origin-records.js';

/** How many room turns' notes wait at once, oldest dropped first: a dropped one is `unknown`. */
const MEMORY = 10_000;

/** What a room runner worked out for a turn it is about to hand over, by the turn's own id. */
const pendingRoom = new Map<string, ChainOrigin>();

/**
 * Whether the saved records show that only the team was ever in the room of a seat older than the
 * record, and that only the team's words reached its chat.
 */
export type OlderSeatReader = (seat: { roomId: string; sessionId: string }) => boolean;

let olderSeatReader: OlderSeatReader | undefined;

/**
 * Set how a seat older than the record is looked at, once, at its first turn since. Unset, no
 * such seat is accounted for.
 *
 * @param reader - The rooms side's reader; `undefined` clears it.
 */
export function setOlderSeatReader(reader: OlderSeatReader | undefined): void {
  olderSeatReader = reader;
}

/**
 * Note what a room turn's runner worked out from everything the turn was given, just before it
 * hands the turn over.
 *
 * @param turnId - The room turn's own id, which reaches the seam as `roomTurn.turnId`.
 * @param origin - The turn's chain origin.
 */
export function noteSavedRoomOrigin(turnId: string, origin: ChainOrigin): void {
  pendingRoom.delete(turnId);
  pendingRoom.set(turnId, origin);
  if (pendingRoom.size > MEMORY) pendingRoom.delete(pendingRoom.keys().next().value!);
}

/**
 * Record a turn's chain origin as it starts, before anything else about the turn is recorded.
 *
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
export function noteSavedOriginAtStart(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel
): void {
  const before = originRecordOf(sessionId);
  const history = historyAtStart(sessionId, opts, before);
  const given = originGiven(sessionId, opts, level, before?.origin);
  const strangerRan =
    before?.strangerRan === true || given === 'stranger' || chatHeldStrangerWords(sessionId);
  const origin = strangerRan ? 'stranger' : settled(given, history, isOwnersCleanTurn(opts));
  const forHistory = given === 'team' && origin === 'unknown';
  saveOriginRecord(sessionId, {
    origin,
    strangerRan,
    history,
    ...(forHistory ? { forHistory } : {}),
  });
}

/** `team` only for the owner typing, or in a chat whose whole history is accounted for. */
function settled(given: ChainOrigin, history: ChatHistory, ownersOwn: boolean): ChainOrigin {
  if (given !== 'team' || ownersOwn) return given;
  return historyIsKnown(history) ? 'team' : 'unknown';
}

/** The strictest origin of everything the turn was started with. */
function originGiven(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel,
  before: ChainOrigin | undefined
): ChainOrigin {
  // Both taken whatever the turn turns out to be, so neither is left for a later one.
  const message = takeMessageOrigin(opts?.messageId, sessionId);
  const turnId = opts?.roomTurn?.turnId;
  const room = turnId === undefined ? undefined : pendingRoom.get(turnId);
  if (turnId !== undefined) pendingRoom.delete(turnId);

  const ceiling = opts?.permissionCeiling;
  const strangers = ceiling !== undefined && ceilingHoldsForOutsider(ceiling);
  if (carriesOnHeldTurn(opts)) {
    // A continuation's hold is the turn's before it, not its own; any other bound is its own.
    if (strangers && opts?.continuationHold !== true) return 'stranger';
    // Still the held turn's chain, never a cleaner one; a room also says whose posts it answers.
    return strictestOrigin(['unknown', message ?? 'unknown', room ?? 'unknown']);
  }
  if (strangers) return 'stranger';
  const bridged = opts?.turnStarter === 'telegram' || opts?.turnStarter === 'slack';
  if (bridged && level.outsider === true) return 'stranger';

  const all: ChainOrigin[] = [];
  if (isOwnersCleanTurn(opts)) all.push('team');
  // It picks up the turn before it, with every word steered into that one still in the chat.
  if (opts?.continues === true) all.push(before ?? 'unknown');
  if (message !== undefined) all.push(message);
  if (opts?.roomTurn !== undefined) all.push(room ?? 'unknown');
  // Words another chat staged ride this turn as context, and no record says whose they are.
  if (opts?.additionalContext?.some((entry) => entry.kind === 'staged_context'))
    all.push('unknown');
  return strictestOrigin(all);
}

/** What is known of everything the chat ran before this turn, settled the first time it is asked. */
function historyAtStart(
  sessionId: string,
  opts: MessageOpts | undefined,
  before: OriginRecord | undefined
): ChatHistory {
  const roomTurn = opts?.roomTurn;
  if (before?.history === 'older') {
    // Still a seat's to settle: a turn of another kind in it settles nothing.
    if (roomTurn === undefined) return 'older';
    return olderSeatIsTeams(roomTurn.roomId, sessionId) ? 'inferred' : 'unproven';
  }
  if (before !== undefined && before.history !== 'carried') return before.history;
  const first = roomTurn === undefined ? isFirstTurnOf(sessionId) : roomTurn.firstTurn === true;
  return first ? 'born' : 'unproven';
}

function olderSeatIsTeams(roomId: string, sessionId: string): boolean {
  try {
    return olderSeatReader?.({ roomId, sessionId }) === true;
  } catch (err) {
    logger.warn('[chain-origin] could not read what an older seat was shown', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Join words delivered into a chat's running turn to its record: the strictest of the turn's origin
 * and theirs. Words nobody noted an origin for, and staged words, are `unknown`.
 *
 * @param sessionId - The chat.
 * @param delivery - How the words are delivered, and the id they are delivered with.
 */
export function joinDeliveredOrigin(
  sessionId: string,
  delivery: { mode?: unknown; messageId?: string } | undefined
): void {
  const noted = takeMessageOrigin(delivery?.messageId, sessionId);
  const theirs = delivery?.mode === 'steer' || noted === 'stranger' ? noted : undefined;
  const before = originRecordOf(sessionId);
  const origin = strictestOrigin([before?.origin ?? 'unknown', theirs ?? 'unknown']);
  saveOriginRecord(sessionId, {
    origin,
    strangerRan: before?.strangerRan === true || origin === 'stranger',
    history: before?.history ?? 'unproven',
    ...(before?.forHistory && theirs === 'team' ? { forHistory: true } : {}),
  });
}

/**
 * Who started the chain the chat's latest turn belongs to. `unknown` when nothing was recorded, or
 * when the record cannot be read.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chainOriginOf(sessionId: string): ChainOrigin {
  const record = originRecordOf(sessionId);
  if (record === undefined) return 'unknown';
  return record.strangerRan ? 'stranger' : record.origin;
}

/**
 * A chat's origin as what its agent writes hands it on: `team` only from an agent the owner made.
 *
 * @param origin - The origin of the turn that wrote the words; `undefined` when nobody recorded it.
 * @param agentPath - The writing agent's home, from its verified identity.
 */
export function originHandedOn(
  origin: ChainOrigin | undefined,
  agentPath: string | undefined
): ChainOrigin {
  if (origin !== 'team') return origin ?? 'unknown';
  return ownerMadeAgentAt(agentPath) ? 'team' : 'unknown';
}

/** Forget every room turn's note, as a restart does. */
export function resetSavedRoomOrigins(): void {
  pendingRoom.clear();
}
