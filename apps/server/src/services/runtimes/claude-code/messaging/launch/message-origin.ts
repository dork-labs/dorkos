/**
 * The SDK `origin` a turn's message carries: set when its words did not come from the owner
 * typing in that chat, so Claude Code's auto mode does not read them as the person's own.
 *
 * The SDK reads a message with no `origin` as unattributed (`SDKMessageOrigin`), and since 0.3.332
 * auto mode counts an unlabelled MID-TURN message as the person's own unless it is
 * `isSynthetic: true`, so a labelled steer or stage is also sent synthetic (`HeldUserPrompt.join`
 * and `stage`). Security's ruling (2026-12-23): stamp every message whose words are not the
 * owner's, and leave the owner's own words and our own agents' `chat_send`s on unmarked turns as
 * they are. Decided from the marks the turn already carries, never from the words.
 *
 * Relayed words (a chat's words another chat or a room post hands on) are labelled only when the
 * turn carries a mark: Security 12-24, only marked turns. The wider "this chat once read outside
 * words" note (`chatCarriesOutsideWords`) is not read here, because it outlives the turn and would
 * label the owner's own later words as somebody else's.
 *
 * The owner's own words get no origin at all, not `{ kind: 'human' }`: Security 12-24 kept a human
 * stamp out of this change.
 *
 * @module services/runtimes/claude-code/messaging/launch/message-origin
 */
import type { SDKMessageOrigin } from '@anthropic-ai/claude-agent-sdk';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';

/**
 * The origin for words DorkOS relays from somewhere other than the owner's keyboard.
 *
 * `channel` is the SDK's kind for a message a host integration brought in from outside the
 * session, which is what a room post, a bridged chat or an outside sender is. `human` would claim
 * the owner typed it; `peer` is another Claude Code session, whose delivery the CLI may hold; and
 * `unclassified` is the same "unattributed" an absent origin is.
 *
 * @internal Exported for testing.
 */
export const OUTSIDE_WORDS_ORIGIN: SDKMessageOrigin = Object.freeze({
  kind: 'channel',
  server: DORKOS_MCP_SERVER_NAME,
});

/**
 * The origin for one turn's message, or `undefined` for the owner's own words.
 *
 * Outside words are any of: a turn that carries the outsider mark (a stranger's Telegram or Slack
 * message, a group chat's, an outside sender's, a network sign-in's hold, or a mark carried on from
 * earlier work); a room post anyone but a person on this machine wrote
 * (`roomTurn.untrustedText`); and a turn whose origin says its words are never the owner's or one
 * of our agents' (`wordsFrom: 'outside'`: a mini app, a watcher's wake, a connected app's event,
 * an outside agent). The marks are read by the caller, which sits on the space side's port: this
 * file is computer-side code.
 *
 * @param turnMarked - Whether the turn's marks hold: the level recorded for it
 *   (`marksHold(marksOf(...))`) or this send's own ceiling and carried marks
 *   (`marksHold(marksForTurn(opts))`).
 * @param messageOpts - The send's options.
 */
export function messageOriginOf(
  turnMarked: boolean,
  messageOpts: MessageOpts | undefined
): SDKMessageOrigin | undefined {
  const outside =
    turnMarked ||
    messageOpts?.roomTurn?.untrustedText === true ||
    messageOpts?.wordsFrom === 'outside';
  return outside ? OUTSIDE_WORDS_ORIGIN : undefined;
}
