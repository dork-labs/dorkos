/**
 * How a message's words reach the model: exactly as typed, or as words only.
 *
 * One rule for every way a message reaches a chat (a turn it starts, a turn it joins, a note
 * staged for the next one), decided from what DorkOS knows about who sent it and never from the
 * words themselves. Read from the send, before the chat's and the agent's own marks join it: what
 * a chat read earlier says nothing of who wrote this message.
 *
 * @module shared/message-words
 */
import type { MessageOpts } from './agent-runtime.js';
import {
  ceilingCarriesOutsider,
  ceilingHoldsForOutsider,
  ceilingIsByKey,
} from './permission-semantics.js';

/** What a send says about who wrote its words. */
export type MessageSender = Pick<
  MessageOpts,
  'permissionCeiling' | 'carriedMarks' | 'wordsFrom'
> & { roomTurn?: Pick<NonNullable<MessageOpts['roomTurn']>, 'untrustedText'> };

/**
 * Whether a message's words go to the model exactly as typed. They do for the owner, a key at Full
 * autonomy and the owner's own agents. They go as words only for a key below Full autonomy, a
 * caller DorkOS can't identify, a turn held for a sender it can't vouch for, a room post its owner
 * didn't write, and an outside app.
 *
 * It reads the sender's own limit, so a key whose words the owner trusts is still a limited key,
 * and the mark on a Full key's turn does not change how its own words are read.
 *
 * @param sender - What the send carries about its sender.
 */
export function wordsGoAsTyped(sender: MessageSender): boolean {
  const { permissionCeiling: ceiling, carriedMarks, wordsFrom, roomTurn } = sender;
  const marked =
    carriedMarks?.outsider === true || (ceiling !== undefined && ceilingCarriesOutsider(ceiling));
  return (
    roomTurn?.untrustedText !== true &&
    wordsFrom !== 'outside' &&
    (wordsFrom === 'program' || !marked) &&
    !ceilingIsByKey(ceiling) &&
    !(ceiling !== undefined && ceilingHoldsForOutsider(ceiling))
  );
}
