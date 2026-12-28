/**
 * The one permission action for bringing work into a room, `rooms.merge`: its row on the
 * Permissions page and the card it raises. The `merge_to_room_main` tool declares it
 * (`../room-capabilities.ts`), and an agent's call to the app's own merge path is decided as it
 * (`room-merge-door.ts`), so one choice covers both.
 *
 * @module services/rooms/doors/room-merge-action
 */

/** What the gate decides and cards a merge as. */
export const ROOM_MERGE_ACTION = {
  id: 'rooms.merge',
  title: 'Merge your work into the room',
  tier: 'act',
  area: 'rooms',
  // A person may set Rooms to Ask, so this can raise a card: these are
  // the arguments it shows (spec `agent-permissions` D2).
  approvalDisplayFields: ['roomId', 'summary'],
  approvalSubject: { field: 'roomId', kind: 'room' },
} as const;
