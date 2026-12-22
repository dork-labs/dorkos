/**
 * Whether a chat has read words from outside the team, as the words it sends on carry them
 * (DOR-4029). Marks spread through agent hops: a chat that read a stranger's words and then sends
 * a chat message, starts a chat or posts in a room hands those words on, and the turn they wake
 * is noted as one that read outside words (`noteRoomTurnWords`). Memory, the browser and the
 * narrowing gate read that one note.
 *
 * Read from what the server keeps, never from the model: the turn's own mark (a network hold), the
 * outside-words note on its latest turn (saved with the chat, DOR-4148), and a launch origin whose
 * every turn is a stranger's. A saved record that cannot be read counts as outside words.
 *
 * A bridged Telegram or Slack chat is the one origin that can be the owner's own (DOR-4593). With
 * stranger marking on, a bridged turn is marked unless its sender is on the connection's approver
 * list in a one-to-one chat (`wordsAreUntrusted`), and the chat keeps whose words it holds
 * (`bridgedSenderVouched`): vouched only while every bridged turn on it was a vouched sender's, and
 * a stranger's for good once any turn on it was marked or ran with marking off. So the owner's own
 * linked chat hands on clean words, while a group's, an unlisted sender's, and any chat not known
 * to be vouched still count, whatever turns ran on it since. With marking off nothing tells them
 * apart, so every bridged chat counts.
 *
 * @module services/core/turn-power/chat-outside-words
 */
import { env } from '../../../env.js';
import { runtimeRegistry } from '../runtime-registry.js';
import {
  bridgedSenderVouched,
  chatHeldStrangerWords,
  chatLaunchedByBinding,
  chatRanBefore,
  chatRecordKnown,
  lastTurnHeld,
} from './continuation-hold.js';
import {
  chatEverReadOutsideText,
  chatEverTookOutsideWords,
  everSourcesOf,
  type ReadMarkSource,
} from './live-outsider-turns.js';
import { startSourcesOf } from './carried-sources.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { outsideWordsDbReady, readRoomTurnWords } from './outside-words.js';
import { marksOf } from './turn-levels.js';

// What a mark cost, on the record (spec `fewer-asks` §5.3): a gate that reads the mark here
// writes its refusal through this, and memory its pending edits' rows (§8.3).
export { recordMarkRefused, recordPendingMemoryEdit } from './mark-record/mark-outcomes.js';
export { markEventsOf } from './mark-record/mark-record.js';

/** Launch origins whose every turn is a stranger's: an outside agent, a connected app's event. */
const OUTSIDE_LAUNCH_ORIGINS: ReadonlySet<string> = new Set(['outside-sender', 'connector-event']);

/** A bridged Telegram or Slack chat: a stranger's unless its turns say it is the owner's. */
const BRIDGED_LAUNCH_ORIGIN = 'relay-binding';

/**
 * Whether a chat's words, sent on now, carry outside words with them.
 *
 * @param sessionId - The sending chat, from the verified caller; none reads as clean.
 * @param agentPath - The sending agent's home, from its verified identity.
 * @param markStrangerTurns - DOR-3858's boot flag; this boot's value by default.
 */
export function chatReadOutsideWords(
  sessionId: string | null | undefined,
  agentPath?: string,
  markStrangerTurns = env.DORKOS_MARK_STRANGER_TURNS
): boolean {
  return readChatOutsideWords(sessionId, agentPath, markStrangerTurns) !== false;
}

/**
 * {@link chatReadOutsideWords}, or `'unreadable'` when a saved record it needs could not be read
 * (DOR-4148). A caller asking whether one chat is cleaner than another reads this, so a chat it
 * cannot read never passes for clean.
 *
 * @param sessionId - The chat, from the verified caller; none reads as clean.
 * @param agentPath - The agent's home, from its verified identity.
 * @param markStrangerTurns - DOR-3858's boot flag; this boot's value by default.
 */
export function readChatOutsideWords(
  sessionId: string | null | undefined,
  agentPath?: string,
  markStrangerTurns = env.DORKOS_MARK_STRANGER_TURNS
): boolean | 'unreadable' {
  if (!sessionId) return false;
  if (marksOf(sessionId, agentPath).outsider === true) return true;
  const noted = readRoomTurnWords(sessionId);
  if (noted !== false) return noted;
  return launchOriginWords(sessionId, markStrangerTurns);
}

/**
 * Whether a chat's launch origin says its words are a stranger's: an outside agent's, a connected
 * app's event, or a bridge whose sender is not vouched for; `'unreadable'` when the stored origin
 * cannot be read once the store is wired.
 */
function launchOriginWords(sessionId: string, markStrangerTurns: boolean): boolean | 'unreadable' {
  try {
    const origin = runtimeRegistry.getSessionLaunchOrigin(sessionId) ?? '';
    if (origin === BRIDGED_LAUNCH_ORIGIN)
      return !markStrangerTurns || !bridgedSenderVouched(sessionId);
    return OUTSIDE_LAUNCH_ORIGINS.has(origin);
  } catch {
    // No database (early boot, tests): nothing stored to read, as memory and the browser read it.
    // Once the store is wired, a launch origin that cannot be read may be a stranger's (DOR-4148).
    return outsideWordsDbReady() ? 'unreadable' : false;
  }
}

/**
 * Whether a chat's messages may hold words from outside the team (DOR-3969): the chat reads them
 * by its own record (`chatReadOutsideWords`: its running turn's mark, its latest room turn, a
 * stranger's launch origin), a stranger ever spoke on its bridge, a read in any of its turns handed
 * it outside text, or its latest turn was held.
 *
 * @param chatId - The chat read.
 */
export function chatHoldsOutsideText(chatId: string): boolean {
  return (
    chatReadOutsideWords(chatId) ||
    chatHeldStrangerWords(chatId) ||
    chatEverReadOutsideText(primaryOf(chatId)) ||
    lastTurnHeld(chatId)
  );
}

/**
 * Whether a message this chat sends now carries a hold on (DOR-4698, Security's ruling
 * `dor4693-carried-outsider-spread-ruling`): only what THIS chat holds, never another chat of the
 * same agent. Reading an unrecorded sender through its whole agent let one marked chat hold every
 * message its agent's other chats sent, and each held message marked the turn it started, so the
 * hold ran through every agent on the machine.
 *
 * - The chat's own running-turn marks, under the id in hand and its first id.
 * - Its durable record: a read that ever handed it outside text, and its latest turn held. A
 *   stranger on its bridge counts only for a chat a binding started, by the server's stored launch
 *   origin; the leak stamped that record on nearly every other chat.
 * - Unknown is not clean: a chat with no recorded turn and no stored record holds.
 *
 * @param sessionId - The sending chat, from the verified caller.
 * @param levelKnown - Whether the sender's latest turn has a recorded level.
 */
export function sendingChatHolds(sessionId: string, levelKnown: boolean): boolean {
  const first = primaryOf(sessionId);
  if (marksOf(sessionId, undefined).outsider === true) return true;
  if (first !== sessionId && marksOf(first, undefined).outsider === true) return true;
  if (chatEverReadOutsideText(first) || lastTurnHeld(sessionId)) return true;
  if (chatLaunchedByBinding(sessionId) && chatHeldStrangerWords(sessionId)) return true;
  return !levelKnown && !chatRecordKnown(sessionId);
}

/**
 * The sources a held message from this chat carries (spec `fewer-asks` §8.2, condition 1): every
 * source the chat ever read (`live-outsider-turns.ts`), or `undefined` when its set was not
 * recorded: no set (a restart, forgotten), an empty one, a stranger on its bridge, or an
 * outside-words note its latest start does not explain (`carried-sources.ts`). Read from the
 * sending chat alone, like {@link sendingChatHolds}.
 *
 * @param sessionId - The sending chat, from the verified caller.
 */
export function sendingChatSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  const first = primaryOf(sessionId);
  const sources = everSourcesOf(first);
  if (sources === undefined || sources.length === 0) return undefined;
  if (chatLaunchedByBinding(sessionId) && chatHeldStrangerWords(sessionId)) return undefined;
  if (readRoomTurnWords(sessionId) !== false && startSourcesOf(first) === undefined) {
    return undefined;
  }
  return sources;
}

/**
 * The sources a read of this chat's words passes on to the reader (spec `fewer-asks` §8.2.1,
 * option 2): a read inside DorkOS is not untrusted in its own right, it carries where the read
 * chat's words came from. A chat that holds outside words, or took some in any earlier turn this
 * process (a read, a stranger's message, a carried hold), passes on its ever-read set, or an
 * unknown source when that set was not recorded (a restart, a start it cannot explain). It adds an
 * unknown source too when it holds them for a reason no read names: a stranger on its bridge, a
 * stranger's launch, or a stored origin that cannot be read. A chat that holds none passes on its
 * whole ever-read set, unknown sources included: what it read from sources the owner trusts, and
 * history this process never saw (a turn before a restart). With no set at all, a chat that ran
 * before passes on unknown, by the evidence `openEverSources` uses. Empty only for a chat born
 * this process whose words came from the team alone.
 *
 * @param chatId - The chat read, by any id it answers to.
 */
export function chatReadSources(chatId: string): readonly ReadMarkSource[] {
  if (chatHoldsOutsideText(chatId) || chatEverTookOutsideWords(primaryOf(chatId))) {
    const sources = sendingChatSources(chatId);
    const unnamed =
      sources === undefined ||
      chatHeldStrangerWords(chatId) ||
      launchOriginWords(chatId, env.DORKOS_MARK_STRANGER_TURNS) !== false;
    return unnamed ? [...(sources ?? []), UNKNOWN_READ_SOURCE] : sources;
  }
  // History this process never saw is unknown, by the evidence `openEverSources` uses.
  return everSourcesOf(primaryOf(chatId)) ?? (chatRanBefore(chatId) ? [UNKNOWN_READ_SOURCE] : []);
}
