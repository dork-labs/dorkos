/**
 * Delivery requires the chat's binding to point at the room (chats-as-channels
 * §3.5, §6.4).
 *
 * Every way the server sends to a bridged chat (an entry's delivery, live or
 * through the catch-up scan; an Approve/Deny card; a presence signal) gets the
 * chat's address from one resolver, built here, and the proactive notice picker
 * asks the same question of a bridge row. It answers `null` unless the chat's
 * binding is bridged to the bridge row's own room, for the row's own connection
 * and chat, and each sender already refuses on `null`. The bridge row alone
 * never decides: the binding is what a person turns off or moves, so it is read
 * at the moment of sending.
 *
 * @module server/services/relay/chat-bridge/bound-subject
 */
import type { Bridge } from './bridge-store.js';

/** The fields of a binding that say where its chat is bridged (`AdapterBinding`'s own). */
type BindingBridgeFields = {
  bridge?: string;
  roomId?: string | null;
  adapterId?: string;
  chatId?: string | null;
  enabled?: boolean;
};

/** The fields of a bridge row the rule compares against its binding. */
type BridgeRowFields = Pick<Bridge, 'roomId' | 'adapterId' | 'chatId'>;

/** Reads a binding by id. */
type BindingsById = { getById(id: string): BindingBridgeFields | undefined };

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
 * Whether a binding still bridges a bridge row's chat to that row's room: the
 * binding is bridged, to the row's room, for the row's connection and chat.
 * A binding turned off, removed, moved to another room, or re-pointed at
 * another chat answers `false`.
 *
 * @param binding - The row's binding, or `undefined` when it is gone.
 * @param row - The bridge row.
 */
export function bindingStillBridges(
  binding: BindingBridgeFields | undefined,
  row: BridgeRowFields
): boolean {
  return (
    bridgedRoomOf(binding) === row.roomId &&
    binding?.adapterId === row.adapterId &&
    binding.chatId === row.chatId
  );
}

/**
 * Wrap a bridge subject resolver so it answers `null` unless the bridge row's
 * binding still bridges the row's chat to the row's room
 * ({@link bindingStillBridges}).
 *
 * A paused binding still resolves here on purpose: an entry sent to a paused
 * chat goes on to the consent gate, which refuses it and says so in the room,
 * and the entry is never sent later. Holding it back here instead would leave
 * it pending and send it, as a surprise, once the binding is turned back on.
 *
 * @param resolve - Builds the chat's `relay.human.*` subject from a bridge row.
 * @param bindings - Reads a binding by id.
 */
export function subjectWhileBound(
  resolve: (bridge: Bridge) => string | null,
  bindings: BindingsById
): (bridge: Bridge) => string | null {
  return (bridge) =>
    bindingStillBridges(bindings.getById(bridge.bindingId), bridge) ? resolve(bridge) : null;
}

/**
 * {@link subjectWhileBound} for presence signals, which also answers `null`
 * for a paused binding. A signal never reaches the consent gate, and a typing
 * indicator that is not sent is simply gone, so the pause is honoured here.
 *
 * @param resolve - Builds the chat's `relay.human.*` subject from a bridge row.
 * @param bindings - Reads a binding by id.
 */
export function signalSubjectWhileBound(
  resolve: (bridge: Bridge) => string | null,
  bindings: BindingsById
): (bridge: Bridge) => string | null {
  const bound = subjectWhileBound(resolve, bindings);
  return (bridge) => (bindings.getById(bridge.bindingId)?.enabled === false ? null : bound(bridge));
}
