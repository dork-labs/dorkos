/**
 * Whether a launching turn is the owner's own send, carrying no outside words and no mark
 * (DOR-4693). Only such a turn ends the outside-words note an earlier turn left on its chat: before,
 * only a room turn ever ended it, so in a direct chat one agent message that carried outside words
 * marked every later turn the owner typed.
 *
 * Narrow on purpose (Security's ruling): a turn another chat, a schedule, a relay, a heartbeat, a
 * mini app or a system wake started keeps the note, and so does any turn held to the runtime's
 * default, a continuation or a turn carrying a mark.
 *
 * A steer reads the same rule ({@link withSteerOrigin}): the owner's own clean words keep the running
 * turn's chain the team's.
 *
 * @module services/session/message-dispatcher/owner-send
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { RELAY_CLIENT_PREFIX } from '@dorkos/shared/session-relay';
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import { TURN_PORT_CLIENT_PREFIX } from '../turn-port/client-id.js';
import { getMessageQueueStore } from '../message-queue-store.js';
import {
  launchCarriesHold,
  launchCarriesWords,
  launchCeiling,
  noteChainOriginOf,
} from './state.js';
import type { DispatchMessageOpts, DispatchPlan } from './types.js';

/** The parts of a message's turn that say whose words it carries. */
type OwnersTurn = Pick<
  DispatchPlan['turn'],
  | 'turnStarter'
  | 'roomTurn'
  | 'continuationHold'
  | 'continues'
  | 'unattended'
  | 'carriedMarks'
  | 'protectedTurn'
  | 'permissionCeiling'
>;

/**
 * Whether this launch is a person's own send with nothing outside in it.
 *
 * @param plan - The launching message, or one about to join a running turn.
 */
export function isOwnersCleanSend(
  plan: Pick<DispatchPlan, 'clientId' | 'messageId'> & { turn: OwnersTurn }
): boolean {
  const { turn, clientId, messageId } = plan;
  if (turn.turnStarter !== 'person') return false;
  if (turn.roomTurn || turn.continuationHold || turn.continues || turn.unattended) return false;
  if (turn.carriedMarks?.outsider === true || turn.protectedTurn) return false;
  // The web relay and a wake both start their turns as a person's: a wake (the
  // browser's hand-back, a widget click) reaches the dispatcher through the turn port.
  if (
    isChatClientId(clientId) ||
    isExtensionClientId(clientId) ||
    clientId.startsWith(RELAY_CLIENT_PREFIX) ||
    clientId.startsWith(TURN_PORT_CLIENT_PREFIX)
  ) {
    return false;
  }
  if (launchCarriesWords(clientId, messageId) || launchCarriesHold(clientId, messageId)) {
    return false;
  }
  // A network sign-in's hold, or any bound at all, reads as not the owner's own clean words.
  const heldToDefault = getMessageQueueStore()?.get(messageId)?.heldToDefault === true;
  return launchCeiling(clientId, messageId, turn.permissionCeiling, heldToDefault) === undefined;
}

/**
 * Deliver a person's steer with its chain's origin noted under its id, and drop the note once it is
 * over. Anyone else's words leave it unknown; another chat's steer notes its own (`steerChatTurn`).
 *
 * @param opts - The send being steered.
 * @param messageId - The id it is delivered with.
 * @param deliver - Delivers it.
 */
export async function withSteerOrigin<T>(
  opts: DispatchMessageOpts,
  messageId: string,
  deliver: () => Promise<T>
): Promise<T> {
  const { sessionId, clientId } = opts;
  const owners = isOwnersCleanSend({ turn: opts, clientId, messageId });
  noteChainOriginOf(messageId, sessionId, owners ? 'team' : undefined);
  try {
    return await deliver();
  } finally {
    noteChainOriginOf(messageId, sessionId, undefined);
  }
}
