/**
 * What the level seam and the server's own hand-overs call to record who started a turn's chain:
 * the saved record (`saved-origins.ts`) and the narrower one this process alone keeps
 * (`live-origins.ts`), always together. Boot hands it to the seam ({@link wireChainOrigins}); the
 * computer's code never loads it.
 *
 * @module services/core/turn-power/chain-origin/origin-seam
 */
import type { Db } from '@dorkos/db';
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { setChainOriginKeeper } from '../turn-start-marks.js';
import { followTurn, noteTurnDelivery } from './turn-moment.js';
import {
  aliasLiveOrigin,
  carryLiveOrigin,
  liveChainOriginOf,
  loosenLiveOrigin,
  noteFlaggedStart,
  noteLiveOriginAtStart,
  noteLiveRoomOrigin,
  noteSeatBornHere,
  resetLiveOrigins,
  startTakesOutsideTextSwitch,
} from './live-origins.js';
import { noteMessageOrigin, resetMessageOrigins } from './message-origins.js';
import {
  aliasOriginRecord,
  carryOriginRecord,
  forgetCachedOrigins,
  noteChatMinted,
  setChainOriginDb,
} from './origin-records.js';
import {
  chainOriginOf,
  joinDeliveredOrigin,
  noteSavedOriginAtStart,
  noteSavedRoomOrigin,
  originHandedOn,
  resetSavedRoomOrigins,
} from './saved-origins.js';

/**
 * Note what a room turn's runner worked out from everything the turn answers or was shown, just
 * before it hands the turn over. The level seam takes it as that turn starts.
 *
 * @param turnId - The room turn's own id, which reaches the seam as `roomTurn.turnId`.
 * @param origin - The turn's chain origin, for the saved record; `undefined` when nobody worked one out.
 * @param live - The narrower answer for this process's own record; the same one unless given.
 */
function noteRoomChainOrigin(
  turnId: string,
  origin: ChainOrigin | undefined,
  live: ChainOrigin | undefined = origin
): void {
  noteSavedRoomOrigin(turnId, origin ?? 'unknown');
  noteLiveRoomOrigin(turnId, live ?? 'unknown');
}

/**
 * Record a turn's chain origin as it starts. Called by the level seam once per real start, with the
 * options the outermost wrapper handed on and the level the turn runs at, before the turn is
 * recorded on its chat's row.
 *
 * @param sessionId - The id the turn was sent under.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
function noteChainOriginAtStart(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel
): void {
  noteLiveOriginAtStart(sessionId, opts, level);
  noteSavedOriginAtStart(sessionId, opts, level);
}

/**
 * Join words delivered into a chat's running turn to both of its records.
 *
 * @param sessionId - The chat.
 * @param delivery - How the words are delivered, and the id they are delivered with.
 */
function joinDelivered(
  sessionId: string,
  delivery: { mode?: unknown; messageId?: string } | undefined
): void {
  loosenLiveOrigin(sessionId);
  joinDeliveredOrigin(sessionId, delivery);
}

/**
 * Carry a chat's origin to the id it goes by next (a runtime renaming a first turn's session): the
 * stricter of the two when the new id already has a record, so nothing is lifted.
 *
 * @param from - The id the turn was noted under.
 * @param to - The id the chat is known by now.
 */
function aliasChainOrigin(from: string, to: string): void {
  aliasLiveOrigin(from, to);
  aliasOriginRecord(from, to);
}

/**
 * Carry a chat's origin onto a DIFFERENT chat that replaces it (a room seat moved to a fresh
 * session): the strictest of the two, so nothing is lifted.
 *
 * @param from - The chat being replaced.
 * @param to - The chat replacing it.
 */
function carryChainOrigin(from: string, to: string): void {
  carryLiveOrigin(from, to);
  carryOriginRecord(from, to);
}

/**
 * Forget every origin this process remembers, as a restart does; the saved records stay. For tests.
 */
function resetChainOrigins(): void {
  resetLiveOrigins();
  resetSavedRoomOrigins();
  resetMessageOrigins();
  forgetCachedOrigins();
}

/** Both records, as the level seam reaches them. */
const KEEPER = {
  aliasChainOrigin,
  carryChainOrigin,
  chainOriginOf,
  followTurn,
  joinDelivered,
  liveChainOriginOf,
  noteChainOriginAtStart,
  noteChatMinted,
  noteFlaggedStart,
  noteMessageOrigin,
  noteRoomChainOrigin,
  noteSeatBornHere,
  noteTurnDelivery,
  originHandedOn,
  resetChainOrigins,
  startTakesOutsideTextSwitch,
};

/** What keeps who started each chat's chain, as `turn-start-marks.ts` calls it. */
export type ChainOriginKeeper = typeof KEEPER;

/**
 * Start keeping who started each chat's chain: the saved record's database, and the keeper the
 * level seam calls. Called at boot, before any turn; until then every chain reads as `unknown`.
 *
 * @param db - The consolidated database.
 */
export function wireChainOrigins(db: Db | undefined): void {
  setChainOriginDb(db);
  setChainOriginKeeper(KEEPER);
}
