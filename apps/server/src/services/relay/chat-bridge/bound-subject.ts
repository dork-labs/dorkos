/**
 * Delivery requires the chat's binding to point at the room (chats-as-channels
 * §3.5, §6.4).
 *
 * Every way the server sends to a bridged chat (an entry's delivery, live or
 * through the catch-up scan; an Approve/Deny card; a presence signal) gets the
 * chat's address from one resolver, built here. It answers `null` unless the
 * chat's binding is bridged to the bridge row's own room, and each sender
 * already refuses on `null`. The bridge row alone never decides: the binding is
 * what a person turns off or moves, so it is read at the moment of sending.
 *
 * @module server/services/relay/chat-bridge/bound-subject
 */
import type { Bridge } from './bridge-store.js';

/** The two fields of a binding that say where its chat is bridged (`AdapterBinding`'s own). */
type BindingBridgeFields = { bridge?: string; roomId?: string | null };

/**
 * The room a binding bridges its chat to, or `null` when its bridge is off.
 * The one reading of the two fields; the delivery resolver and the consent
 * gate both use it.
 *
 * @param binding - The chat's binding, or `undefined` when there is none.
 */
export function bridgedRoomOf(binding: BindingBridgeFields | undefined): string | null {
  return binding?.bridge === 'room' && binding.roomId ? binding.roomId : null;
}

/**
 * Wrap a bridge subject resolver so it answers `null` unless the bridge row's
 * binding still points at the row's room: a binding turned off, removed, or
 * moved to another room gets nothing from this room.
 *
 * @param resolve - Builds the chat's `relay.human.*` subject from a bridge row.
 * @param bindings - Reads a binding by id.
 */
export function subjectWhileBound(
  resolve: (bridge: Bridge) => string | null,
  bindings: { getById(id: string): BindingBridgeFields | undefined }
): (bridge: Bridge) => string | null {
  return (bridge) =>
    bridgedRoomOf(bindings.getById(bridge.bindingId)) === bridge.roomId ? resolve(bridge) : null;
}
