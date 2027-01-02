/**
 * Messages waiting on an agent that is busy elsewhere: the held indicator, and
 * the room's lines when a waiting run is given up on. From T10b a held message
 * is a waiting run (`waiting-runs.ts`): its wait, its expiry and its start are
 * the turn port's, and there is no retry. Each function here is the body of a
 * {@link RoomTriggerDispatcher} method of the same name, which delegates to it
 * with itself as `self`.
 *
 * @module server/services/rooms/room-trigger/holds
 */
import type { Room, RoomHeldBehind } from '@dorkos/shared/room-schemas';
import { logger } from '../../../lib/logger.js';
import type { RoomHold } from '../../runs/index.js';
import { agentKey, type HeldRecord, type HoldEnd } from '../room-claims.js';
import { type RoomCollection } from '../room-collect.js';
import type { SlotBusy } from '../limits/room-slots.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { collectionOf } from './owed-run.js';
import { withdrawWaiting } from './waiting-runs.js';

/**
 * Record that this room's message is waiting behind a turn somewhere else, and
 * put that on the room's stream.
 *
 * **Idempotent, and the two fields it keeps are why.** An existing hold keeps
 * its `since` — the lane counts up from when the person's message actually
 * started waiting, not from the last time something re-checked — and its
 * `entryId`, because the indicator is keyed on that and a moving id would open
 * a second indicator every time the person typed again. Only `behindRoomId`
 * is re-pointed, because the room in the way genuinely changes as claims come
 * and go.
 *
 * @param roomId - The room whose message is waiting.
 * @param authorId - The agent it is waiting for.
 * @param agentPath - That agent's directory — the ceiling being waited on.
 * @param entryId - The message to key a NEW hold on. Ignored when one exists.
 * @param busy - What is in the way, from the live claim map.
 */
export function noteHold(
  self: RoomTriggerDispatcher,
  roomId: string,
  authorId: string,
  agentPath: string,
  entryId: string,
  busy: SlotBusy
): void {
  const key = agentKey(roomId, authorId);
  const open = self.held.get(key);
  const record: HeldRecord =
    open === undefined
      ? {
          roomId,
          authorId,
          agentPath,
          entryId,
          since: new Date().toISOString(),
          behindRoomId: busy.blocking.roomId,
        }
      : { ...open, behindRoomId: busy.blocking.roomId };
  self.held.set(key, record);
  self.publishHold(record, 'held');
  // Restated on the beat for as long as it waits, claim or none (T10b-2).
  self.keepBeating();
  // A NEW wait changes what every other waiting room can say: `othersWaiting`
  // is the only thing that decides whether "Answer here first" is offered, and
  // it has just become true for all of them. Restated now rather than left to
  // the ten-second republish, because a control that appears seconds after the
  // fact reads as the room having thought about it.
  if (open === undefined) self.restateSiblingHolds(record);
}

/**
 * Re-state every OTHER room waiting on the same agent.
 *
 * `heldBehind.othersWaiting` is a fact about the set of waits rather than about
 * any one of them, so it goes stale in every other room the moment this one
 * starts or stops waiting. The republish tick would fix it within ten seconds;
 * a person watching would see "Answer here first" appear, or linger after it
 * had stopped meaning anything, for that whole window.
 *
 * @param record - The hold that just opened or closed. Its own room is skipped
 *   — it has either just been published or just been cleared.
 */
export function restateSiblingHolds(self: RoomTriggerDispatcher, record: HeldRecord): void {
  for (const other of self.held.values()) {
    if (other.agentPath !== record.agentPath || other.roomId === record.roomId) continue;
    self.publishHold(other, 'held');
  }
}

/**
 * Drop a hold and publish `done` for it.
 *
 * **Called from every path that ends a collection without taking a claim**, so
 * "no hold is ever left standing" is structural rather than remembered — the
 * same shape {@link RoomTriggerDispatcher.releaseClaim} gives claims. Releasing
 * a key that holds nothing is a no-op, because most collections never had one.
 *
 * **It writes no notice, whatever the reason**, and each reason has a durable
 * sibling written by the path that caused it: `started` is the turn itself,
 * `halted` is the room-wide `halted` line, `refused` is the guard's or the
 * budget's own notice, and `expired` is the one `busy` line the waiting run's
 * ending writes (`heardRun` in `waiting-runs.ts`), because only there is the
 * dropped collection in hand to write it about.
 *
 * @param key - The `(room, agent)` key whose hold is ending.
 * @param reason - How it ended, for the log. Never rendered.
 * @param clearReceipts - Whether every 👀 under the key comes off with it. A
 *   waiting run's end ({@link endHold}) clears only its own and passes false.
 */
export function releaseHold(
  self: RoomTriggerDispatcher,
  key: string,
  reason: HoldEnd,
  clearReceipts = true
): void {
  // Nothing will answer a hold that ends any way but starting, so its 👀 goes.
  if (clearReceipts && reason !== 'started') {
    self.receipts.clearUpTo(key, Number.POSITIVE_INFINITY);
  }
  const record = self.held.get(key);
  if (record === undefined) return;
  self.held.delete(key);
  self.stopBeatingIfIdle();
  logger.info('[rooms] a message that was waiting on a busy agent stopped waiting', {
    roomId: record.roomId,
    authorId: record.authorId,
    entryId: record.entryId,
    behindRoomId: record.behindRoomId,
    heldMs: Math.max(0, Date.now() - Date.parse(record.since)),
    reason,
  });
  self.publishHold(record, 'done');
  // And the other side of it: one wait fewer can take "Answer here first" away
  // from every room that is still waiting, which it should, because there may
  // now be nothing to be answered ahead of.
  self.restateSiblingHolds(record);
}

/**
 * A slot freed somewhere for this agent: say again, for each of its rooms still
 * waiting, which room is in the way now. A room whose run now goes resolves
 * into `working` when its claim is taken.
 *
 * @param self - The dispatcher.
 * @param agentPath - The agent's folder.
 */
export function restateHolds(self: RoomTriggerDispatcher, agentPath: string): void {
  for (const record of self.held.values()) {
    if (record.agentPath !== agentPath) continue;
    const busy = self.busyWith(record.roomId, record.authorId, record.agentPath);
    if (busy === null) continue;
    record.behindRoomId = busy.blocking.roomId;
    self.publishHold(record, 'held');
  }
}

/**
 * After a restart, put back what the room shows for its waiting runs (T10b-2):
 * the 👀 on each person's message a waiting run still owes an answer to (past
 * the member's read cursor), and the held indicator for a run waiting on a turn
 * elsewhere. Boot cleared every recent agent 👀 first (`clearStaleReceipts`), so
 * the marks are exactly the owed ones. Safe to repeat: both are keyed.
 *
 * @param self - The dispatcher.
 */
export function restoreWaiting(self: RoomTriggerDispatcher): void {
  const { store, authors } = self.deps;
  for (const { hold } of self.line?.waiting() ?? []) {
    const cursor = store.getMember(hold.roomId, hold.authorId)?.lastReadSeq ?? 0;
    for (const trigger of hold.triggers) {
      const entry = store.getEntryById(hold.roomId, trigger.entryId);
      if (!entry || entry.seq <= cursor || authors.getById(entry.authorId)?.kind !== 'human') {
        continue;
      }
      self.receipts.mark(hold.roomId, entry, hold.authorId);
    }
    const busy = self.busyWith(hold.roomId, hold.authorId, hold.agentPath);
    if (busy?.where === 'elsewhere') {
      self.noteHold(hold.roomId, hold.authorId, hold.agentPath, hold.firstEntryId, busy);
    }
  }
}

/**
 * The body of {@link RoomTriggerDispatcher.abandonHolds}, which documents it.
 *
 * @param self - The dispatcher whose state this reads and writes.
 */
export function abandonHolds(self: RoomTriggerDispatcher, roomId: string, authorId?: string): void {
  const room = self.deps.store.getRoom(roomId);
  for (const hold of withdrawWaiting(self, roomId, 'left', authorId)) {
    logger.info('[rooms] a waiting message was given up on: the agent is no longer in the room', {
      roomId,
      authorId: hold.authorId,
      waiting: hold.triggers.length,
    });
    if (room) self.reportLeft(room, collectionOf(self, room, hold));
  }
  for (const [key, record] of [...self.held]) {
    if (record.roomId !== roomId) continue;
    if (authorId !== undefined && record.authorId !== authorId) continue;
    self.releaseHold(key, 'left');
  }
  for (const [key, stopped] of [...self.stoppedHere]) {
    if (stopped.roomId !== roomId) continue;
    if (authorId !== undefined && stopped.authorId !== authorId) continue;
    self.stoppedHere.delete(key);
  }
}

/**
 * Say that a member left before the turn it was owed ever ran.
 *
 * The one place the two abandonment gates agree — {@link
 * RoomTriggerDispatcher.abandonHolds}, which runs inside the operator's own
 * roster write, and the last-moment re-check in `claimCollected` for a roster
 * that changed without going through the service. One event, one sentence,
 * whichever path notices it.
 *
 * **Silent for an archived room, and that is structural rather than a
 * choice.** `postNotice` refuses one, because archiving promises the room stops
 * gaining entries. Checked here rather than left to fail inside the writer, so
 * the reason is written down where somebody looking for the missing line will
 * find it.
 *
 * The notice is ABOUT the oldest message in the batch, which is the one the
 * person has been waiting on longest and the id the hold was keyed to.
 *
 * @param room - The room as it stands NOW, or `null` if it has been deleted
 *   out from under this call.
 * @param collection - The batch that will never become a turn.
 */
export function reportLeft(
  self: RoomTriggerDispatcher,
  room: Room | null,
  collection: RoomCollection
): void {
  if (room === null || room.archived) return;
  const entry = collection.entries[0]?.entry;
  if (entry === undefined) return;
  self.notices.reportSilence(
    room,
    entry,
    {
      authorId: collection.authorId,
      displayName:
        self.deps.authors.getById(collection.authorId)?.displayName ?? collection.displayName,
    },
    'left',
    // No dispatch id: this batch never reached the half of `claimCollected`
    // that mints one. Left null rather than borrowed from the ambient scope,
    // which would file a drop about this agent under whichever turn happened
    // to be running when the roster changed.
    null
  );
}

/**
 * Put one hold's state on its room's ephemeral stream.
 *
 * `since` is the hold's own start on every publish, for the reason
 * {@link RoomTriggerDispatcher.publishPresence} carries the claim's: an event
 * that said "now" would reset the wait every ten seconds, and a client that
 * connected mid-wait could never learn how long it has been.
 *
 * @param record - The hold this is about.
 * @param state - `'held'` while it waits, `'done'` once it stops.
 */
export function publishHold(
  self: RoomTriggerDispatcher,
  record: HeldRecord,
  state: 'held' | 'done'
): void {
  self.deps.publishPresence(record.roomId, record.authorId, {
    state,
    entryId: record.entryId,
    since: record.since,
    // Only on the `held` frame. A `done` clears an indicator by its key and
    // says nothing else; carrying a room id on it would be a last disclosure
    // for no reader's benefit.
    ...(state === 'held' ? { heldBehind: self.heldBehind(record) } : {}),
  });
}

/**
 * What one hold is waiting behind, as the wire carries it.
 *
 * An id and two booleans, and no more: the reader may not be a member of the
 * room in the way, so the name is resolved on the client against the rooms it
 * can already see. `othersWaiting` is a boolean rather than a count because it
 * exists only to decide whether "Answer here first" would change anything —
 * a count would let a reader enumerate rooms it cannot see.
 *
 * `severalInTheWay` is the same shape for the same reason. Once an agent may
 * work in more than one conversation at once (`rooms.maxConcurrentTurnsPerAgent`),
 * the room named is only the turn that has run longest, and whichever of its
 * turns finishes first can be the one that lets this message start — so the
 * sentence must not promise the named one (DOR-2104).
 *
 * @param record - The hold being described.
 */
export function heldBehind(self: RoomTriggerDispatcher, record: HeldRecord): RoomHeldBehind {
  let othersWaiting = false;
  for (const other of self.held.values()) {
    if (other.agentPath !== record.agentPath || other.roomId === record.roomId) continue;
    othersWaiting = true;
    break;
  }
  const running = self.slots.heldBy(record.agentPath);
  return { roomId: record.behindRoomId, othersWaiting, severalInTheWay: running > 1 };
}

/**
 * A waiting run is over, however it ended: its 👀 receipts come down and its
 * held indicator resolves. Only its own: a message after its newest belongs
 * to a newer waiting run of the same member (one opened while this one's turn
 * ran), which keeps its 👀 and its held indicator.
 *
 * @param self - The dispatcher.
 * @param hold - What the run held.
 * @param reason - How the wait ended.
 */
export function endHold(self: RoomTriggerDispatcher, hold: RoomHold, reason: HoldEnd): void {
  const key = agentKey(hold.roomId, hold.authorId);
  const room = self.deps.store.getRoom(hold.roomId);
  const newest = room ? collectionOf(self, room, hold).entries.at(-1)?.entry.seq : undefined;
  self.receipts.clearUpTo(key, newest ?? Number.POSITIVE_INFINITY);
  const record = self.held.get(key);
  const recordSeq = record && room ? self.deps.store.getEntryById(room.id, record.entryId)?.seq : 0;
  if (newest !== undefined && recordSeq !== undefined && recordSeq > newest) return;
  releaseHold(self, key, reason, false);
}
