/**
 * What a room trigger's waiting run holds (T10b, spec turns-survive-restarts
 * §3.10): no words, only a saved promise that this agent owes this room a turn,
 * and the entries that asked for it. The turn is built from the room when the
 * run is let go.
 *
 * Kept in the run's `start_turn` payload (`roomTrigger`), beside the rest of its
 * start. Every field is a reference or a fact selection gave the entry when it
 * arrived; selection reads the clock and is never run again.
 *
 * @module services/runs/room-hold
 */
import { z } from 'zod';

/** The `source_ref` kind of a room trigger's run: `room-trigger:<roomId>:<agentAuthorId>`. */
export const ROOM_TRIGGER_SOURCE = 'room-trigger';

/**
 * The `source_ref` of the waiting run that this room owes this member.
 *
 * @param roomId - The room.
 * @param authorId - The agent member.
 */
export function roomTriggerRef(roomId: string, authorId: string): string {
  return `${ROOM_TRIGGER_SOURCE}:${roomId}:${authorId}`;
}

/** One entry that selected the agent, with what selection gave it. */
export const RoomTriggerSchema = z.strictObject({
  /** The room entry. */
  entryId: z.string().min(1),
  /** Why selection picked the agent (`TriggerReason`). */
  reason: z.string().min(1),
  /** The depth the guard gave the entry. */
  depth: z.number().int().nonnegative(),
  /** The engagement window the agent was in, if any, as plain data. */
  engaged: z
    .strictObject({ until: z.string().min(1), postsLeft: z.number().int().nonnegative() })
    .nullable(),
  /** Whether it arrived while this room and member's own turn was running. */
  duringTurn: z.boolean(),
  /** When it arrived, epoch ms. */
  at: z.number().int().nonnegative(),
});

/** One entry that selected the agent. See {@link RoomTriggerSchema}. */
export type RoomTrigger = z.infer<typeof RoomTriggerSchema>;

/** A room trigger's waiting run, as its start keeps it. */
export const RoomHoldSchema = z.strictObject({
  /** The room that is owed a turn. */
  roomId: z.string().min(1),
  /** The agent member that owes it. */
  authorId: z.string().min(1),
  /** The agent's folder: the agent's places are counted by it. */
  agentPath: z.string().min(1),
  /** The agent's name when the run was saved, for the lines a room writes. */
  displayName: z.string(),
  /** The first entry's id, kept for the whole wait: the held indicator is keyed on it. */
  firstEntryId: z.string().min(1),
  /** When the first entry arrived, epoch ms: the collector's maximum wait counts from it. */
  firstAt: z.number().int().nonnegative(),
  /** The entries that asked, oldest first; the newest `rooms.collectMaxEntries` once it waits on a slot. */
  triggers: z.array(RoomTriggerSchema).min(1),
  /** Saved or found while its slot was taken: it goes as soon as a slot frees. */
  parked: z.boolean(),
  /** The trigger its first build picked; a repeated build picks the same one. */
  pick: z.string().min(1).optional(),
});

/** A room trigger's waiting run. See {@link RoomHoldSchema}. */
export type RoomHold = z.infer<typeof RoomHoldSchema>;
