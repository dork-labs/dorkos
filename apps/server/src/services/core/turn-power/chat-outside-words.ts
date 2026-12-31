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
 * apart, so every bridged chat counts. A chat that continues a bridged one keeps what that one's
 * record said, whatever started it (`chatContinuesOutsideWords`).
 *
 * @module services/core/turn-power/chat-outside-words
 */
import { env } from '../../../env.js';
import type { ClearedReadOwed } from '@dorkos/shared/computer-records';
import { runtimeRegistry } from '../runtime-registry.js';
import {
  bridgedSenderVouched,
  chatContinuesOutsideWords,
  chatHeldStrangerWords,
  chatLaunchedByBinding,
  chatRanBefore,
  chatRecordKnown,
  lastTurnHeld,
} from './continuation-hold.js';
import {
  carriedWithRecord,
  chatEverReadOutsideText,
  chatEverTookOutsideWords,
  everSourcesOf,
  firstOutsideAtOf,
  type CarriedIn,
  type ReadMarkSource,
} from './live-outsider-turns.js';
import {
  noteSwitchRead,
  postsSwitchReadDraft,
  readSwitchLetThrough,
  recordOnlyReadInTurn,
} from './mark-record/switch-reads.js';
import { startSourcesOf } from './carried-sources.js';
import { everySourcePasses, trustedEntryNow } from './mark-record/source-blocks.js';
import {
  BRIDGED_LAUNCH_ORIGIN,
  OUTSIDE_LAUNCH_ORIGINS,
  carryEverOutside,
  recordToPassOn,
} from './mark-record/ever-outside.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { outsideWordsDbReady, readRoomTurnWords } from './outside-words.js';
import { lastTurnLevelOf, marksOf } from './turn-levels.js';
import { callIsMarked } from './running-turn-marks.js';

// What a mark cost, on the record (spec `fewer-asks` §5.3): a gate that reads the mark here
// writes its refusal through this, and memory its pending edits' rows (§8.3).
export { recordMarkRefused, recordPendingMemoryEdit } from './mark-record/mark-outcomes.js';
export { markEventsOf } from './mark-record/mark-record.js';
// What a message's rows carried, for the chat messages' launch and steer notes (§8.2).
export { noteCarriedLaunch, noteTrustedCarry } from './carried-sources.js';
export { addEverOutside, carryEverOutside, recordToPassOn } from './mark-record/ever-outside.js';
export { everySourcePasses } from './mark-record/source-blocks.js';
export { setSwitchReadDrafts } from './mark-record/switch-reads.js';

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
 * A chat's first id, which its own records are kept under: two ids with the same one are one chat.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function firstIdOf(sessionId: string): string {
  return primaryOf(sessionId);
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
  return readTurnLetThrough(sessionId, agentPath) !== false;
}

/**
 * {@link turnLetOutsideTextThrough}, or `'unreadable'` when a record it needs cannot be read.
 *
 * @param sessionId - The calling chat, from the verified caller, when known.
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function readTurnLetThrough(
  sessionId: string | null | undefined,
  agentPath: string | undefined
): boolean | 'unreadable' {
  const chat = typeof sessionId === 'string' && sessionId !== '' ? primaryOf(sessionId) : undefined;
  const read = readSwitchLetThrough(chat, agentPath);
  if (read !== false || chat === undefined) return read;
  return postsLetThroughDraft(sessionId!);
}

/**
 * Whether a chat's turn posts a draft from a chat the switch let a read through in, whatever this
 * chat read itself; `'unreadable'` when that cannot be read.
 *
 * @param sessionId - The chat.
 */
export function postsLetThroughDraft(sessionId: string): boolean | 'unreadable' {
  const drafts = postsSwitchReadDraft(sessionId);
  return drafts === false ? postsSwitchReadDraft(primaryOf(sessionId)) : drafts;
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
 * Whether a chat's words are a stranger's by how the chat was launched alone, whatever it read
 * since: what a clean turn of it still holds. `'unreadable'` when that cannot be read.
 *
 * @param sessionId - The chat.
 */
export function chatLaunchedByStranger(sessionId: string): boolean | 'unreadable' {
  return launchOriginWords(sessionId, env.DORKOS_MARK_STRANGER_TURNS);
}

/**
 * Whether a chat's launch origin says its words are a stranger's: an outside agent's, a connected
 * app's event, or a bridge whose sender is not vouched for, its own or that of the chat it
 * continues; `'unreadable'` when the stored origin
 * cannot be read once the store is wired.
 */
function launchOriginWords(sessionId: string, markStrangerTurns: boolean): boolean | 'unreadable' {
  const continues = chatContinuesOutsideWords(sessionId);
  if (continues !== false) return continues;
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
 *   origin; the leak stamped that record on nearly every other chat. A chat that continues such a
 *   chat counts by its own record.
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
 * @param trustedOnly - Count only trusted sources as passing, whatever the agent's switch.
 */
export function sendingChatHolds(
  sessionId: string,
  levelKnown: boolean,
  agentPath?: string,
  trustedOnly = false
): boolean {
  const first = primaryOf(sessionId);
  if (marksOf(sessionId, undefined).outsider === true) return true;
  if (first !== sessionId && marksOf(first, undefined).outsider === true) return true;
  if (lastTurnHeld(sessionId)) return true;
  if (
    chatEverReadOutsideText(first) &&
    !everySourcePasses(everSourcesOf(first), agentPath, trustedOnly)
  ) {
    return true;
  }
  if (connectionWordsHold(sessionId)) return true;
  return !levelKnown && !chatRecordKnown(sessionId);
}

/** Whether a stranger wrote on the chat's connection, or on that of the chat it continues. */
function connectionWordsHold(sessionId: string): boolean {
  if (chatLaunchedByBinding(sessionId) && chatHeldStrangerWords(sessionId)) return true;
  return chatContinuesOutsideWords(sessionId) !== false;
}

/**
 * Whether the whole chat is clean, not only its running turn: a mark lasts one turn, while the
 * words it stood for stay in the chat. Counts what the chat read and what started a turn of it,
 * in this process and, by its saved record, in the ones before it, less the sources the owner
 * trusts for this agent now. The agent's "Outside text" switch makes no chat clean: it says what
 * asks in a turn, not where the words came from. A chat DorkOS cannot place is not clean.
 *
 * @param sessionId - The calling chat, from the verified caller.
 * @param agentPath - The calling agent's home, from its verified identity, to judge trust for.
 */
export function wholeChatIsClean(
  sessionId: string | undefined,
  agentPath: string | undefined
): boolean {
  if (!sessionId) return false;
  const first = primaryOf(sessionId);
  if (
    chatEverTookOutsideWords(first) &&
    !everySourcePasses(everSourcesOf(first), agentPath, true)
  ) {
    return false;
  }
  // With an unknown source for a record that cannot be read, or a chat a stranger started.
  const saved = recordToPassOn(sessionId);
  if (saved.length > 0 && !everySourcePasses(saved, agentPath, true)) return false;
  return !sendingChatHolds(sessionId, lastTurnLevelOf(sessionId) !== undefined, agentPath, true);
}

/**
 * The sources a held message from this chat carries (spec `fewer-asks` §8.2, condition 1): every
 * source the chat ever read (`live-outsider-turns.ts`), or `undefined` when its set was not
 * recorded: no set (a restart, forgotten), an empty one, a marked call, a stranger on its bridge, or
 * a note its latest start does not explain. Read from the sending chat alone.
 *
 * @param sessionId - The sending chat, from the verified caller.
 */
export function sendingChatSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  const first = primaryOf(sessionId);
  const sources = everSourcesOf(first);
  if (sources === undefined || sources.length === 0 || callIsMarked(first)) return undefined;
  if (connectionWordsHold(sessionId)) return undefined;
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
 * What a read of a chat's words passes on ({@link chatReadSources}), once the chat's saved record
 * is copied to each reader's, with how the reader notes each source.
 *
 * @param readers - The reading chats, by each id the call verified.
 * @param chat - The chat read.
 */
export function copySourcesTo(
  readers: readonly (string | undefined)[],
  chat: string
): readonly { source: ReadMarkSource; carried: CarriedIn }[] {
  for (const reader of readers) if (reader) carryEverOutside(chat, reader);
  return chatReadSources(chat).map((source) => ({ source, carried: carriedWithRecord(source) }));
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

// Spin-offs a person cleared of their launcher's carried mark (spec `fewer-asks` item 12), and
// what their file reads still owe the launcher. A cleared chat starts without the launcher's mark,
// but its launcher can leave words in a file for it to read later. So a file the cleared chat reads
// that changed since its launcher first took outside words carries the launcher's sources, as a
// read of the launcher's own words would ({@link chatReadSources}). Fails closed: a launcher whose
// first outside time is unknown makes every such read carry its sources, and one with no recorded
// sources an unknown one. The runtimes' read checks ask through a port set at startup
// (`runtimes/shared/tools/cleared-file-reads.ts`). The launcher and its first outside time live in
// memory only; across a restart (or past the memory bound) the chat's own row, written at its
// launch, says it started cleared ({@link setClearedStartRecord}), and then every file read,
// search or shell command it makes carries an unknown source, since the launcher's are gone.

/** How many cleared chats are remembered; the oldest is forgotten first. */
const CLEARED_MEMORY = 10_000;

/** How long a record that could not be read answers for, before it is asked again. */
const UNREADABLE_FOR_MS = 30_000;

/** A cleared chat's launcher, and the Claude config folder it was launched on, if any. */
interface ClearedLaunch {
  launcher: string;
  claudeRoot?: string;
}

/** Cleared chat (by each id it was started or settled under) → its launch. */
const cleared = new Map<string, ClearedLaunch>();

/**
 * Note that a chat started cleared of its launcher's carried mark. No launch clears one any more
 * (DOR-3349): only a rename of a chat already noted calls it.
 *
 * @internal Exported for testing only.
 * @param chat - The cleared chat.
 * @param launcher - The chat that started it.
 * @param claudeRoot - The Claude config folder it was launched on, when it runs on Claude Code.
 */
export function noteClearedSpinOff(chat: string, launcher: string, claudeRoot?: string): void {
  cleared.delete(chat);
  cleared.set(chat, { launcher, ...(claudeRoot !== undefined ? { claudeRoot } : {}) });
  while (cleared.size > CLEARED_MEMORY) cleared.delete(cleared.keys().next().value!);
  rememberOnRecord(chat, true);
}

/**
 * The durable record of how a chat started (`session_metadata.spin_off_start`): whether its start
 * was cleared, under every id it answers to (`'unreadable'` when not known clean), how a launch
 * writes it once (whether the row now holds the value), and how a cleared chat's rename is written.
 */
export interface ClearedStartRecord {
  cleared: (ids: readonly string[]) => boolean | 'unreadable';
  started: (sessionId: string, value: 'clean' | 'carried' | 'cleared') => boolean;
  renamed: (from: string, to: string) => void;
}

let clearedOnRecord: ClearedStartRecord | undefined;

/** Chat (by the id asked) → what the durable record said, so a chat pays one lookup a process. */
const onRecord = new Map<string, boolean>();

/** Chat → until when a record that could not be read keeps answering `'unreadable'`. */
const unreadableUntil = new Map<string, number>();

/** Keep one record verdict, newest last, dropping the oldest past the bound. */
function rememberOnRecord(chat: string, wasCleared: boolean): void {
  onRecord.delete(chat);
  onRecord.set(chat, wasCleared);
  while (onRecord.size > CLEARED_MEMORY) onRecord.delete(onRecord.keys().next().value!);
}

/**
 * Hand over how the durable record of a chat's start is read and written (at startup),
 * or `undefined` for none: then no chat here can be, or have been, cleared.
 *
 * @param next - Reads and writes a chat's start, and writes a cleared chat's rename.
 */
export function setClearedStartRecord(next: ClearedStartRecord | undefined): void {
  clearedOnRecord = next;
  onRecord.clear();
  unreadableUntil.clear();
}

/**
 * Write how a launch started, once, before its first turn: `false` when it is not on the record
 * (no record here, or it could not be written). Never throws.
 *
 * @param chat - The new chat, by the id its launch minted.
 * @param value - How it starts.
 */
export function recordSpinOffStart(chat: string, value: 'clean' | 'carried' | 'cleared'): boolean {
  try {
    return clearedOnRecord?.started(chat, value) === true;
  } catch {
    return false;
  }
}

/** Whether the durable record says this chat started cleared, under every id it answers to. */
function startedClearedOnRecord(sessionId: string): boolean | 'unreadable' {
  if (!clearedOnRecord) return false;
  const known = onRecord.get(sessionId);
  if (known !== undefined) return known;
  if ((unreadableUntil.get(sessionId) ?? 0) > Date.now()) return 'unreadable';
  unreadableUntil.delete(sessionId);
  let found: boolean | 'unreadable';
  try {
    found = clearedOnRecord.cleared([...new Set([sessionId, primaryOf(sessionId)])]);
  } catch {
    found = 'unreadable';
  }
  if (found !== 'unreadable') rememberOnRecord(sessionId, found);
  else {
    // Not known clean is asked again a while later: a launch may yet write its row.
    unreadableUntil.set(sessionId, Date.now() + UNREADABLE_FOR_MS);
    while (unreadableUntil.size > CLEARED_MEMORY) {
      unreadableUntil.delete(unreadableUntil.keys().next().value!);
    }
  }
  return found;
}

/**
 * Whether a chat started cleared of its launcher's mark, in memory or on the record (or its
 * record cannot be read): such a chat's title is the launcher's to set, and no one saw it.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatWasCleared(sessionId: string): boolean {
  if (cleared.has(sessionId) || cleared.has(primaryOf(sessionId))) return true;
  return startedClearedOnRecord(sessionId) !== false;
}

/**
 * When a launcher first took outside words, as a cleared chat's checks read it, or `undefined`
 * when that is not known (then every check fails closed).
 *
 * @param launcher - The launching chat, by any id it answers to.
 */
function launcherOutsideSince(launcher: string): number | undefined {
  return firstOutsideAtOf(primaryOf(launcher));
}

/**
 * What this chat's file reads owe its launcher, or `undefined` for a chat that was not cleared.
 *
 * @param sessionId - The chat reading, by any id it answers to.
 */
export function clearedReadOwed(sessionId: string): ClearedReadOwed | undefined {
  const launch = cleared.get(sessionId) ?? cleared.get(primaryOf(sessionId));
  if (launch === undefined) {
    // Cleared before a restart, or forgotten: the launcher's words and time are gone, so every
    // read carries an unknown source. A record that cannot be read counts as cleared.
    return startedClearedOnRecord(sessionId) === false
      ? undefined
      : { since: undefined, sources: [UNKNOWN_READ_SOURCE] };
  }
  const sources = chatReadSources(launch.launcher);
  return {
    since: launcherOutsideSince(launch.launcher),
    sources: sources.length > 0 ? sources : [UNKNOWN_READ_SOURCE],
    ...(launch.claudeRoot !== undefined ? { claudeRoot: launch.claudeRoot } : {}),
  };
}

/**
 * Follow a chat's rename (`aliasRoomTurnWords`): a cleared chat stays cleared under its new id,
 * in memory and on the durable record, which is what a restart reads. A chat whose record cannot
 * be read is written down as cleared: it marks more, never less. Never throws.
 *
 * @param from - The id the chat went by.
 * @param to - The id it goes by now.
 */
export function aliasClearedSpinOff(from: string, to: string): void {
  try {
    const launch = cleared.get(from) ?? cleared.get(primaryOf(from));
    if (launch !== undefined) noteClearedSpinOff(to, launch.launcher, launch.claudeRoot);
    if (launch === undefined && startedClearedOnRecord(from) === false) return;
    rememberOnRecord(to, true);
    clearedOnRecord?.renamed(from, to);
  } catch {
    // The rename goes ahead; the new id reads its own record after a restart.
  }
}

/**
 * Forget every cleared chat.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetClearedSpinOffs(): void {
  cleared.clear();
  onRecord.clear();
  unreadableUntil.clear();
}
