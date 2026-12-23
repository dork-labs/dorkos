/**
 * Who a room-side inner call acts for, and whether it may touch the room it
 * names (spec `computer-side-starts-alone` §5.11, Security's room rule).
 *
 * Every rooms capability the browser seat reaches as an inner call follows the
 * same two rules, here once so a new one cannot forget either:
 *
 * - **The author is the outer caller's own identity**, carried on the inner
 *   call's context by the tools port, never an input. A caller that could name
 *   its author could write as, or read the rooms of, anybody.
 * - **The room may be an input, but only a member reaches it.** Membership is
 *   asked of the home's roster before anything runs, and a room the caller is
 *   not in answers exactly as one that does not exist.
 *
 * @module services/rooms/seat/seat-room-caller
 */
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/context/invocation-context.js';
import type { RoomService } from '../room-service.js';
import { callerViewer } from '../service/room-caller-author.js';

/** What a caller outside a room, or with no agent behind it, is told. */
const NOT_A_ROOM_MEMBER =
  'No such room. Check the id — get_room or list_member_rooms will tell you which rooms you are in.';

/**
 * Refuse a call that did not come through the tools port's sub-call door.
 * Only the port sets `subCallOf`; no surface copies it from a request (§5.11).
 *
 * @param id - The internal capability's id, for the refusal.
 * @param context - The handler context.
 * @throws {CapabilityToolError} `INTERNAL_CAPABILITY` without `subCallOf`.
 */
export function refuseOutsideSubCall(id: string, context: CapabilityHandlerContext): void {
  if (context.subCallOf !== undefined) return;
  throw new CapabilityToolError({
    code: 'INTERNAL_CAPABILITY',
    error: `${id} is reached only from inside another DorkOS tool.`,
  });
}

/**
 * The outer caller's room author, once the home's roster says it is a member
 * of `roomId`. The author comes from the capability door's one caller ladder
 * (`callerViewer`) over the inner call's context, so a revoked or expired
 * identity, or a chat with no agent, is refused exactly as on every other room
 * tool; here it is refused like a non-member, so nothing tells them apart.
 *
 * @param rooms - The rooms service, for its author registry and roster.
 * @param roomId - The room the inner call names.
 * @param context - The inner call's context; its identity names the author.
 * @param access - What the inner call is about to do to the room.
 * @returns The author id the inner call acts as.
 * @throws {CapabilityToolError} `ROOM_NOT_FOUND` for a caller the ladder refuses or a non-member.
 */
export function requireSeatRoomMember(
  rooms: RoomService,
  roomId: string,
  context: CapabilityHandlerContext,
  access: 'read' | 'write' = 'read'
): string {
  try {
    const { author, viewer } = callerViewer(rooms, context, access);
    rooms.requireMembership(roomId, viewer);
    return author.id;
  } catch {
    throw new CapabilityToolError({
      code: 'ROOM_NOT_FOUND',
      success: false,
      reason: NOT_A_ROOM_MEMBER,
    });
  }
}
