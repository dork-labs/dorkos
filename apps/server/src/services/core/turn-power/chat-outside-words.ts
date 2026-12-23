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
import {
  noteSwitchRead,
  recordOnlyReadInTurn,
  switchLetReadThrough,
} from './mark-record/switch-reads.js';
import { startSourcesOf } from './carried-sources.js';
import { everySourcePasses, trustedEntryNow } from './mark-record/source-blocks.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { outsideWordsDbReady, readRoomTurnWords } from './outside-words.js';
import { marksOf } from './turn-levels.js';

// What a mark cost, on the record (spec `fewer-asks` §5.3): a gate that reads the mark here
// writes its refusal through this, and memory its pending edits' rows (§8.3).
export { recordMarkRefused, recordPendingMemoryEdit } from './mark-record/mark-outcomes.js';
export { markEventsOf } from './mark-record/mark-record.js';
// What a message's rows carried, for the chat messages' launch and steer notes (§8.2).
export { noteCarriedLaunch, noteTrustedCarry } from './carried-sources.js';
export { everySourcePasses } from './mark-record/source-blocks.js';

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
 * Whether what a chat sends on now (a room post, a hand-off, a report, a spin-off) carries outside
 * words: {@link chatReadOutsideWords}, or a read its current turn made at Record only (spec
 * `fewer-asks` §7.1), which holds nothing in the turn itself but carries like a mark. Only for
 * what the chat hands on, never for what holds the chat's own turn.
 *
 * @param sessionId - The sending chat, from the verified caller; none reads as clean.
 * @param agentPath - The sending agent's home, from its verified identity.
 * @param markStrangerTurns - DOR-3858's boot flag; this boot's value by default.
 */
export function chatCarriesOutsideWords(
  sessionId: string | null | undefined,
  agentPath?: string,
  markStrangerTurns = env.DORKOS_MARK_STRANGER_TURNS
): boolean {
  if (!sessionId) return false;
  return (
    chatReadOutsideWords(sessionId, agentPath, markStrangerTurns) ||
    recordOnlyReadInTurn(primaryOf(sessionId))
  );
}

/**
 * Note that carried sources a receiving chat took in passed only because its agent's switch is
 * Off (spec `fewer-asks` §7.1, D9): none needed, or one had no trusted entry for the receiver. The
 * chat holds nothing for them, but the checks the switch never lifts still count them, as a read
 * it let through. Call it only for sources that passed for the receiver.
 *
 * @param sessionId - The receiving chat.
 * @param agentPath - The receiving chat's agent, from the server's record.
 * @param sources - The carried sources it took in.
 */
export function noteSwitchCarry(
  sessionId: string,
  agentPath: string | undefined,
  sources: readonly ReadMarkSource[]
): void {
  if (sources.every((source) => trustedEntryNow(source, agentPath) !== undefined)) return;
  noteSwitchRead(primaryOf(sessionId), agentPath, 'off');
}

/**
 * Whether the "Outside text" switch let a read through in this turn (Record only or Off): the
 * turn holds nothing, but it is not clean. For what must never trust such a turn, never for a
 * gate: an agent it creates is not owner-made (spec `fewer-asks` §7.3), and a memory note it
 * writes is stamped. With no chat named, any of the agent's current turns counts.
 *
 * @param sessionId - The calling chat, from the verified caller, when known.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function turnLetOutsideTextThrough(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): boolean {
  const chat = typeof sessionId === 'string' && sessionId !== '' ? primaryOf(sessionId) : undefined;
  if (switchLetReadThrough(chat, agentPath)) return true;
  return chat !== undefined && (postsSwitchReadDraft(sessionId!) || postsSwitchReadDraft(chat));
}

/** Whether a chat is a room chat posting a draft a switch-read chat handed it. */
type SwitchReadDrafts = (sessionId: string) => boolean;

let switchReadDrafts: SwitchReadDrafts | undefined;

/**
 * Set how a room chat running a hand-off from a chat the switch let a read through is found
 * (fewer asks D9): the rooms layer keeps that fact with the hand-off, so it outlives the drafting
 * chat's own record. With none set, no chat is one.
 *
 * @param next - The check, or `undefined`.
 */
export function setSwitchReadDrafts(next: SwitchReadDrafts | undefined): void {
  switchReadDrafts = next;
}

/** {@link SwitchReadDrafts}, failing closed: a check that throws says the chat is one. */
function postsSwitchReadDraft(sessionId: string): boolean {
  try {
    return switchReadDrafts?.(sessionId) === true;
  } catch {
    return true;
  }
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
 * A chat whose every read came from a source the owner trusts for its agent now gives no hold for
 * those reads (spec `fewer-asks` §8.2 part c): judged against the list at this call, so removing a
 * source makes it hold again. Only with the sending agent named, and only over a recorded,
 * non-empty ever-read set (`source-blocks.ts`).
 *
 * @param sessionId - The sending chat, from the verified caller.
 * @param levelKnown - Whether the sender's latest turn has a recorded level.
 * @param agentPath - The sending agent's home, from its verified identity, to judge trust for;
 *   absent, every read holds.
 */
export function sendingChatHolds(
  sessionId: string,
  levelKnown: boolean,
  agentPath?: string
): boolean {
  const first = primaryOf(sessionId);
  if (marksOf(sessionId, undefined).outsider === true) return true;
  if (first !== sessionId && marksOf(first, undefined).outsider === true) return true;
  if (lastTurnHeld(sessionId)) return true;
  if (chatEverReadOutsideText(first) && !everySourcePasses(everSourcesOf(first), agentPath)) {
    return true;
  }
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

/**
 * The sources a chat that holds nothing still passes on beside what it sends (spec `fewer-asks`
 * §8.2 part c): every source it ever read, when it read any. Asked only once
 * {@link sendingChatHolds} found no hold, so each one passed as trusted for the sender. The
 * receiver takes them into its own history, so removing a source later makes it hold as well.
 * `undefined` for a chat that read nothing.
 *
 * @param sessionId - The sending chat, from the verified caller.
 */
export function sourcesPassedUnheld(sessionId: string): readonly ReadMarkSource[] | undefined {
  const first = primaryOf(sessionId);
  if (!chatEverReadOutsideText(first)) return undefined;
  return everSourcesOf(first) ?? [UNKNOWN_READ_SOURCE];
}
