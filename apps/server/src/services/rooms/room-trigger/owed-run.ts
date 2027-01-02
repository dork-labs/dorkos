/**
 * What a waiting run still owes its room: the entries it holds, and whether its
 * turn may be built now. Asked when the run is let go, and again after anything
 * that was waited for before its turn is built.
 *
 * @module services/rooms/room-trigger/owed-run
 */
import { logger } from '../../../lib/logger.js';
import type { Room } from '@dorkos/shared/room-schemas';
import type { BuiltTurn, RoomHold, TurnRun } from '../../runs/index.js';
import type { TriggerReason } from '../addressing.js';
import { agentKey } from '../room-claims.js';
import type { CollectedTrigger, RoomCollection } from '../room-collect.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';

/** A run and what it holds, as saved now. */
export interface OwedRun {
  readonly run: TurnRun;
  readonly hold: RoomHold;
}

/**
 * The entries a waiting run holds, as a collection: the room's entries now,
 * with the ones since deleted left out.
 *
 * @param self - The dispatcher.
 * @param room - The room.
 * @param hold - What the run holds.
 */
export function collectionOf(
  self: RoomTriggerDispatcher,
  room: Room,
  hold: RoomHold
): RoomCollection {
  const entries: CollectedTrigger[] = [];
  for (const trigger of hold.triggers) {
    const entry = self.deps.store.getEntryById(room.id, trigger.entryId);
    if (!entry) continue;
    entries.push({
      entry,
      depth: trigger.depth,
      engaged: trigger.engaged
        ? { until: new Date(trigger.engaged.until), postsLeft: trigger.engaged.postsLeft }
        : null,
      arrivedDuringTurn: trigger.duringTurn,
      reason: trigger.reason as TriggerReason,
    });
  }
  return {
    room,
    authorId: hold.authorId,
    agentPath: hold.agentPath,
    displayName: self.deps.authors.getById(hold.authorId)?.displayName ?? hold.displayName,
    entries,
  };
}

/**
 * The run's answer when nothing is owed for it now, or its member's last turn
 * here still holds the claim; `undefined` while its turn may be built.
 *
 * @param self - The dispatcher.
 * @param owed - The run.
 */
export function notNow(self: RoomTriggerDispatcher, { run, hold }: OwedRun): BuiltTurn | undefined {
  const { store } = self.deps;
  // Stop reached this run once (its saved stop request), and it came back in line
  // since (a turn the runtime opened put it back, or a restart did): it starts nothing.
  if (run.endingDetail.stopRequests?.some((request) => request.via === 'stop')) {
    return { kind: 'nothing', why: 'halted' };
  }
  // Its frame wrote the line already, and a restart came before the room took the
  // run back: the turn is over for the room, so nothing starts (T10b-2).
  if (store.turnAnswers.settled(run.chainId)) return { kind: 'nothing', why: 'line_written' };
  const room = store.getRoom(hold.roomId);
  if (!room || room.archived || store.getMember(room.id, hold.authorId) === null) {
    logger.info('[rooms] a waiting message never ran: the agent is no longer in the room', {
      roomId: hold.roomId,
      authorId: hold.authorId,
      archived: room?.archived ?? null,
    });
    if (room) self.reportLeft(room, collectionOf(self, room, hold));
    return { kind: 'nothing', why: 'left' };
  }
  // The member's last turn here can free its slot (its run ended) a moment
  // before its frame has finished and dropped its claim: wait for that claim,
  // so two frames never share one member's claim (its marks, root and depth).
  if (self.claimed.has(holdKey(hold))) {
    self.bounced.add(holdKey(hold));
    return { kind: 'busy' };
  }
  return undefined;
}

/**
 * The room key of a hold, as the dispatcher's maps are keyed.
 *
 * @param hold - What a run holds.
 */
export function holdKey(hold: Pick<RoomHold, 'roomId' | 'authorId'>): string {
  return agentKey(hold.roomId, hold.authorId);
}
