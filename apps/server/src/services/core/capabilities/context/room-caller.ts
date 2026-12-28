/**
 * The room routes' own caller, handed to a capability that declares
 * `http.roomCaller` (DOR-4978).
 *
 * A hand room route asks `resolveCallerViewer` (`routes/room-caller.ts`) who
 * the request is in a room: a member, an agent's seat, the owner, or an
 * outsider. A route that moves onto the mount must ask the same resolver on
 * the same request, so this is the value the HTTP doors make with it:
 *
 * - **One resolver.** Only the HTTP dispatcher mints it, on a capability's own
 *   REST path and on `/invoke` alike, by running the hand routes' exported
 *   resolver on the real request, after any caller bar and before the
 *   handler (`routes/room-caller-pass.ts`). Read or write comes from the
 *   declared method, never the request's method or the input.
 * - **The refusal is the room routes'.** When resolving refuses, nothing runs
 *   and the door answers the hand routes' status, code and sentence; a room
 *   refusal the handler throws is answered the same way, worded by the viewer.
 * - **The least.** A frozen `{ author: { id, kind }, viewer }`; never a header,
 *   key, session or the registry. The viewer is made the first time it is
 *   asked for, as on the hand routes.
 * - **Absent elsewhere.** MCP and in-process calls carry none; a handler then
 *   asks the room capability door (`callerViewer`), as every room tool does,
 *   and compose lets a capability with an MCP surface declare `http.roomCaller`
 *   only when its handler is listed as doing so (`declarations/room-caller.ts`).
 *
 * A look-alike built by hand or read off an input is dropped: the registry
 * opens only a pass this module minted.
 *
 * @module services/core/capabilities/context/room-caller
 */
import type { CapabilityDefinition } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import type { RoomViewer } from '../../member-checks/member-gate.js';
import type { RoomAuthor } from './room-author.js';

/** The caller of one room call, as the room routes resolve it. */
export interface RoomCallerFact {
  /** The rooms-store author the caller acts as. */
  readonly author: RoomAuthor;
  /** The same caller's room viewer, made the first time it is asked for. */
  readonly viewer: () => RoomViewer;
}

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * The room routes' caller, minted only by {@link mintRoomCallerPass}, and
     * only by the HTTP dispatcher for a capability that declares
     * `http.roomCaller`. A value that is not a genuine pass is dropped.
     */
    roomCallerPass?: RoomCallerPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: who the caller is in a room, as
     * the hand room routes resolve it. Present only on the HTTP doors of a
     * capability that declares `http.roomCaller`.
     */
    readonly roomCaller?: RoomCallerFact;
  }
}

/** A minted room caller: only this module constructs one. */
class RoomCallerPassMarker {
  /** The fact a handler reads. */
  readonly fact: RoomCallerFact;

  constructor(author: RoomAuthor, viewer: () => RoomViewer) {
    const { id, kind } = author;
    this.fact = Object.freeze({ author: Object.freeze({ id, kind }), viewer });
    Object.freeze(this);
  }
}

/** An opaque, frozen room caller pass, minted by {@link mintRoomCallerPass}. */
export type RoomCallerPass = RoomCallerPassMarker;

/**
 * Mint the pass for one call, from the hand routes' resolver's answer.
 *
 * @param author - The author the resolver named.
 * @param viewer - The resolver's viewer maker for the same caller.
 */
export function mintRoomCallerPass(author: RoomAuthor, viewer: () => RoomViewer): RoomCallerPass {
  return new RoomCallerPassMarker(author, viewer);
}

/**
 * Refuse a call of a capability that guards the chat it names (`http.sessionReadGuard`) and
 * carries no genuine pass. Only the HTTP dispatcher runs that guard, and it mints the pass after
 * it, so a call without one (MCP, in-process) never had its chat checked.
 *
 * @param capability - The capability being invoked.
 * @param supplied - What the door handed `registry.invoke`.
 * @throws CapabilityToolError `NOT_ON_THIS_SURFACE` from every door but the two HTTP ones.
 */
export function assertChatGuardRan(
  capability: Pick<CapabilityDefinition, 'surfaces'>,
  supplied: { readonly roomCallerPass?: unknown }
): void {
  if (capability.surfaces.http?.sessionReadGuard === undefined) return;
  if (supplied.roomCallerPass instanceof RoomCallerPassMarker) return;
  throw new CapabilityToolError({
    code: 'NOT_ON_THIS_SURFACE',
    error: 'Only the DorkOS API can do this.',
  });
}

/**
 * The room caller's half of the handler context: the fact inside a genuine
 * pass, and nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function roomCallerContext(supplied: { readonly roomCallerPass?: unknown }): {
  readonly roomCaller?: RoomCallerFact;
} {
  const pass = supplied.roomCallerPass;
  return pass instanceof RoomCallerPassMarker ? { roomCaller: pass.fact } : {};
}
