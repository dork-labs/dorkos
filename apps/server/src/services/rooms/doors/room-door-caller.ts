/**
 * The room routes' own caller, as a moved room read takes it (DOR-4978): the
 * HTTP doors hand it over for every capability that declares
 * `http.roomCaller` (`routes/room-caller-pass.ts`).
 *
 * @module services/rooms/doors/room-door-caller
 */
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';

/**
 * The room routes' caller of one call: the HTTP doors always hand it over for a capability
 * that declares `http.roomCaller`. A call with none (in-process) is refused, structured, as
 * the room controls refuse it, never a guess at who is asking.
 *
 * @param context - The handler context.
 * @param _id - The capability; the refusal says the same for each.
 */
export function roomCallerOf(context: CapabilityHandlerContext, _id: string): RoomCallerFact {
  if (!context.roomCaller) {
    throw new CapabilityToolError({
      code: 'room_caller_required',
      error: 'Do this from the DorkOS app.',
    });
  }
  return context.roomCaller;
}
