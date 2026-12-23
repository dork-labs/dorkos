/**
 * The room routes' own caller, as a moved room read takes it (DOR-4978): the
 * HTTP doors hand it over for every capability that declares
 * `http.roomCaller` (`routes/room-caller-pass.ts`).
 *
 * @module services/rooms/doors/room-door-caller
 */
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';

/**
 * The room routes' caller of one call: the HTTP doors always hand it over for a capability
 * that declares `http.roomCaller`. A call with none (in-process) is a wiring fault, never a
 * guess at who is asking.
 *
 * @param context - The handler context.
 * @param id - The capability, for the fault's words.
 */
export function roomCallerOf(context: CapabilityHandlerContext, id: string): RoomCallerFact {
  if (!context.roomCaller) {
    throw new Error(
      `${id} was invoked without the room routes' caller; only its HTTP doors call it.`
    );
  }
  return context.roomCaller;
}
