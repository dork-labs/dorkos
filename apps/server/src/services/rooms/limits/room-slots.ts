/**
 * The two ceilings a room keeps, as slots (T10b, spec turns-survive-restarts
 * §3.10): one turn for each room and member (the hold), and
 * `rooms.maxConcurrentTurnsPerAgent` turns for one agent across its rooms (its
 * places, counted by its folder).
 *
 * A slot belongs to what holds it, by id: a room trigger's run takes one at
 * admission's `go` (by its run id, through the seat `runs/room-admission.ts`
 * reads), and a holder that is not a trigger's run (an aside, a hand-off seat
 * turn, a re-seat while it moves the seat) takes one when it claims the room
 * (by its dispatch id). Taking one twice is one slot. A trigger's slot is held
 * until its run's turn is over or it is back in line; the record lets it go
 * (`releaseRoomSlotOnMove`) and rebuilds the slots at boot from the live room
 * runs, before the worker's first pass. Freeing one wakes the runs waiting on a
 * slot, at once.
 *
 * The in-memory claim map (`RoomTriggerDispatcher.claimed`) stays a view for its
 * other readers: who is working, a mid-turn post's root and depth, presence.
 *
 * @module services/rooms/limits/room-slots
 */
import type { RoomHold, RoomSlotHolder, RoomSlotSeat, TurnRun } from '../../runs/index.js';
import { agentKey } from '../room-claims.js';

/** One slot and what holds it. */
interface Slot extends RoomSlotHolder {
  /** When it was taken, epoch ms: the oldest names who is in the way. */
  since: number;
}

/** Why a member cannot start a turn now, and whose slot is in the way. */
export interface SlotBusy {
  /** `here`: this room and member's own hold; `elsewhere`: every place of the agent's is taken. */
  where: 'here' | 'elsewhere';
  /** The slot in the way: the hold here, or the agent's oldest place elsewhere. */
  blocking: RoomSlotHolder;
}

/** The rooms domain's slots. */
export class RoomSlots implements RoomSlotSeat {
  private readonly slots = new Map<string, Slot>();

  constructor(
    private readonly opts: {
      /** The live `rooms.maxConcurrentTurnsPerAgent`. */
      places: () => number;
      /** A slot was let go: wake what waits on one. */
      freed: (holder: RoomSlotHolder) => void;
      /** A slot was taken: the rooms still waiting on this agent are behind it now. */
      taken?: (holder: RoomSlotHolder) => void;
      /** A trigger's run was made to wait on a slot. */
      waiting?: (run: TurnRun, hold: RoomHold, reason: 'chat_busy' | 'agent_busy') => void;
      /** The slots were made again after a restart: what the room shows can be restored. */
      rebuilt?: () => void;
      now?: () => number;
    }
  ) {}

  /** @inheritdoc */
  holdTaken(roomId: string, authorId: string, id: string): boolean {
    const key = agentKey(roomId, authorId);
    for (const [holder, slot] of this.slots) {
      if (holder !== id && agentKey(slot.roomId, slot.authorId) === key) return true;
    }
    return false;
  }

  /** @inheritdoc */
  placesLeft(agentPath: string, id: string): number {
    let taken = 0;
    for (const [holder, slot] of this.slots) {
      if (holder !== id && slot.agentPath === agentPath) taken += 1;
    }
    return this.ceiling() - taken;
  }

  /** @inheritdoc */
  holds(id: string): boolean {
    return this.slots.has(id);
  }

  /** @inheritdoc */
  take(id: string, holder: RoomSlotHolder): void {
    if (this.slots.has(id)) return;
    this.slots.set(id, {
      roomId: holder.roomId,
      authorId: holder.authorId,
      agentPath: holder.agentPath,
      since: (this.opts.now ?? Date.now)(),
    });
    this.opts.taken?.(holder);
  }

  /** @inheritdoc */
  handOn(from: string, to: string): void {
    const slot = this.slots.get(from);
    if (!slot || from === to) return;
    this.slots.delete(from);
    this.slots.set(to, slot);
  }

  /** @inheritdoc */
  release(id: string): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    this.slots.delete(id);
    this.opts.freed(slot);
  }

  /** @inheritdoc */
  rebuild(holders: ReadonlyArray<RoomSlotHolder & { runId: string }>): void {
    for (const { runId, ...holder } of holders) this.take(runId, holder);
    this.opts.rebuilt?.();
  }

  /** @inheritdoc */
  waiting(run: TurnRun, hold: RoomHold, reason: 'chat_busy' | 'agent_busy'): void {
    this.opts.waiting?.(run, hold, reason);
  }

  /**
   * Whether this member may start a turn here now, and if not, whose slot is in
   * the way: its own hold here, or every place of the agent's elsewhere.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   * @param agentPath - The agent's folder.
   * @param id - A holder that asks for itself; its own slot does not count.
   */
  busyWith(roomId: string, authorId: string, agentPath: string, id = ''): SlotBusy | null {
    const key = agentKey(roomId, authorId);
    let oldest: Slot | undefined;
    let taken = 0;
    for (const [holder, slot] of this.slots) {
      if (holder === id) continue;
      if (agentKey(slot.roomId, slot.authorId) === key) return { where: 'here', blocking: slot };
      if (slot.agentPath !== agentPath) continue;
      if (!oldest || slot.since < oldest.since) oldest = slot;
      taken += 1;
    }
    if (oldest === undefined || taken < this.ceiling()) return null;
    return { where: 'elsewhere', blocking: oldest };
  }

  /** How many places an agent holds now, across its rooms. */
  heldBy(agentPath: string): number {
    let taken = 0;
    for (const slot of this.slots.values()) if (slot.agentPath === agentPath) taken += 1;
    return taken;
  }

  private ceiling(): number {
    const limit = this.opts.places();
    return Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  }
}
