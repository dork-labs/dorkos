/**
 * Where a capability may declare the room routes' own caller
 * (`http.roomCaller`, DOR-4978).
 *
 * The HTTP doors resolve it from the request, so an MCP or in-process call has
 * none. The room tools already answer "who is this in a room" there, through
 * the room capability door (`callerViewer` in
 * `services/rooms/service/room-caller-author.ts`). So a capability with an MCP
 * surface may declare `http.roomCaller` only when its handler is listed below
 * as asking that door when the fact is absent; any other is refused at compose.
 *
 * @module services/core/capabilities/declarations/room-caller
 */
import type { CapabilityDefinition } from '../capability-definition.js';

/**
 * The capabilities with an MCP surface whose handler asks the room capability
 * door when `context.roomCaller` is absent, as every room tool does.
 *
 * @internal Exported for testing.
 */
export const ROOM_CALLER_MCP_IDS: ReadonlySet<string> = new Set([
  'rooms.reseat_options',
  'rooms.repo_status',
]);

/**
 * Refuse `http.roomCaller` where it would mean less: beside an MCP surface on
 * a capability not in {@link ROOM_CALLER_MCP_IDS}, or beside `roomAuthorAccess`,
 * a second answer to who the caller is in the rooms store.
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration may not have.
 */
export function assertRoomCaller(
  capability: Pick<CapabilityDefinition, 'id' | 'surfaces' | 'roomAuthorAccess'>
): void {
  const { id, surfaces } = capability;
  if (surfaces.http?.roomCaller === undefined) return;
  if (surfaces.mcp !== undefined && !ROOM_CALLER_MCP_IDS.has(id)) {
    throw new Error(
      `Capability registry: "${id}" takes the room routes' caller, which an MCP call has none of.`
    );
  }
  if (capability.roomAuthorAccess !== undefined) {
    throw new Error(
      `Capability registry: "${id}" takes the room routes' caller, so it declares no room author access.`
    );
  }
}
