/**
 * Who started the chain a chat message belongs to: written on its row as it is sent, and read back
 * from the row when the message launches, joins a running turn or is given to a room seat. Kept on
 * the row, so a message that waits across a restart still carries it.
 *
 * @module services/conversations/chat-messages/sending/chat-message-origin
 */
import type { ChatMessageKind } from '@dorkos/shared/chat-messages';
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { ChatCaller } from '../chat-message-ceiling.js';
import { chainOriginOf, originHandedOn } from './turn-origins.js';

/**
 * The origin a message's row stores: the sending chat's as it sends, and for a report the origin
 * its turn had as it ended. `team` only from an agent the owner made. `unknown` for a report whose
 * turn's origin was not kept and for words from a turn whose sources can't be named here.
 *
 * @param caller - The sending chat and its agent, from the verified turn or the server itself.
 * @param kind - What is being sent.
 */
export function senderChainOrigin(
  caller: Pick<ChatCaller, 'sessionId' | 'agentPath' | 'carriesUnknown' | 'chainOriginAtTurnEnd'>,
  kind: ChatMessageKind
): ChainOrigin {
  const atTurnEnd = kind === 'report' ? caller.chainOriginAtTurnEnd : undefined;
  const origin = atTurnEnd ?? chainOriginOf(caller.sessionId);
  const unsure = caller.carriesUnknown === true || (kind === 'report' && atTurnEnd === undefined);
  return originHandedOn(unsure ? strictestOrigin([origin, 'unknown']) : origin, caller.agentPath);
}

/**
 * The strictest origin of the messages behind one queue row, a row with none counting as
 * `unknown`; `undefined` when no chat sent any.
 *
 * @param rows - The chat message rows.
 */
export function rowsChainOrigin(
  rows: readonly { chainOrigin?: ChainOrigin | null }[]
): ChainOrigin | undefined {
  if (rows.length === 0) return undefined;
  return strictestOrigin(rows.map((row) => row.chainOrigin ?? 'unknown'));
}
