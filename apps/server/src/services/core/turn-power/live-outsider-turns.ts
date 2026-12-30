/**
 * Which agents have a turn running right now that carries a turn mark, and
 * which marks (DOR-3036, `turn-marks.ts`): a turn that read an outsider's words
 * (spec `trusted-by-default-flip` §4.7), or one a teammate's words started.
 *
 * ## Why a second record beside the per-session one
 *
 * `turn-levels.ts` answers for a SESSION: what its latest turn read. That is
 * the whole answer for a call that names its session, which every in-session
 * tool does. Two callers cannot name one:
 *
 * - Codex and OpenCode reach DorkOS tools over the external `/mcp` server,
 *   where the agent token names the agent but not the session.
 * - A session the runtime renamed outside the paths that carry its level
 *   across, so the id a tool call names finds no record.
 *
 * Both still know WHICH AGENT is calling. So this keeps, per agent home, the
 * marks of each of its marked turns running now, and a caller that cannot be
 * placed in a session carries every mark its agent's running turns do. That can mark a note one of the agent's other turns would not have, never
 * the other way round.
 *
 * It also keeps when each agent's last marked turn ended, so a reader can ask whether one ran at
 * any point since a moment, not only now: path trust asks it of an edit that landed between two
 * scans (`extensions/pin/path-trust-writers.ts`).
 *
 * ## Fails toward marking
 *
 * A turn whose agent cannot be resolved is kept under no agent at all, and
 * counts for every agent while it runs. A turn whose stream is started and then
 * abandoned without being closed stays counted until restart: more notes
 * marked, never fewer. A stream that is never started is never counted.
 *
 * @module services/core/turn-power/live-outsider-turns
 */
import path from 'node:path';
import type { StreamEvent } from '@dorkos/shared/types';
import { homeOf, resolveAgentHome } from '../agent-identity/agent-home.js';
import type { TurnMarks } from './turn-marks.js';
import {
  UNKNOWN_READ_SOURCE,
  type MarkRecordSource,
  type ReadMarkSource,
} from './mark-record/mark-source.js';
import { noteInheritedAtStart, recordTurnMarked } from './mark-record/mark-record.js';
import { endSwitchReads, resetSwitchReads } from './mark-record/switch-reads.js';
import { chatMarkRose, lateMarksOf } from './running-turn-marks.js';
import { keepOwnRoomRecord, ownRoomSource, savedOwnRoom } from './mark-record/own-room-words.js';

/** The key a turn whose agent could not be resolved is counted under. */
const UNPLACED = '';

/** Agent home (or {@link UNPLACED}) → the marks of each of its marked turns running now. */
const running = new Map<string, Set<{ readonly marks: TurnMarks }>>();

/** When a marked turn ended, and the marks it carried. */
interface EndedTurn {
  readonly at: number;
  readonly marks: TurnMarks;
}

/**
 * Agent home (or {@link UNPLACED}) → its most recently ended marked turn, per kind of mark it
 * carried, so a reader asking "since when" never loses an older kind to a newer one.
 */
const lastEnded = new Map<string, Partial<Record<keyof TurnMarks, EndedTurn>>>();

/** Note that a marked turn under this key just ended. */
function noteEnded(key: string, marks: TurnMarks): void {
  const ended = lastEnded.get(key) ?? {};
  const at = Date.now();
  for (const kind of Object.keys(marks) as (keyof TurnMarks)[]) {
    if (marks[kind] !== undefined) ended[kind] = { at, marks };
  }
  lastEnded.set(key, ended);
}

/** The home a folder belongs to, or `undefined` when none can be resolved. */
function homeKey(dir: string | undefined, forAgent?: string): string | undefined {
  try {
    return homeOf(resolveAgentHome(dir, forAgent));
  } catch {
    return undefined;
  }
}

/**
 * Count a marked turn against its agent, with the marks it carries, for as
 * long as its stream runs. Synchronous: the count starts when the stream is
 * first read and ends when it finishes, fails or is closed.
 *
 * @param place - Where the turn stands and the agent it is dispatched as.
 * @param marks - The marks the turn carries.
 * @param events - The runtime's own stream for the turn, or for a turn the
 *   agent started on its own (a Codex wake after background work).
 */
export function countWhileRunning(
  place: { cwd?: string; forAgent?: string },
  marks: TurnMarks,
  events: AsyncIterable<StreamEvent>
): AsyncGenerator<StreamEvent> {
  const key = homeKey(place.cwd, place.forAgent) ?? UNPLACED;
  return (async function* counted() {
    // One token per turn, so two turns with the same marks are two entries.
    const token = { marks };
    const turns = running.get(key) ?? new Set();
    turns.add(token);
    running.set(key, turns);
    try {
      yield* events;
    } finally {
      turns.delete(token);
      if (turns.size === 0 && running.get(key) === turns) running.delete(key);
      noteEnded(key, marks);
    }
  })();
}

/**
 * Session → its read record (DOR-3969), with the agent-wide entry it added when the agent's home
 * resolved.
 */
const readMarks = new Map<string, { key: string; token: { readonly marks: TurnMarks } } | null>();

export { sourceKey, type ReadMarkSource } from './mark-record/mark-source.js';

/** Session (by its first id) → every distinct source its read record holds, oldest first. */
const readSources = new Map<string, ReadMarkSource[]>();

/** Add a source to a session's read record, once: two hosts are two sources, as trust reads them. */
function noteReadSource(sessionId: string, source: ReadMarkSource): void {
  const sources = readSources.get(sessionId) ?? [];
  if (!sources.some((kept) => sourceIdentity(kept) === sourceIdentity(source))) {
    sources.push(source);
  }
  readSources.set(sessionId, sources);
}

/** How many sessions with an unsourced mark are remembered; the oldest is forgotten first. */
const UNSOURCED_MAX = 10_000;

/**
 * Sessions (by first id) whose level took an outsider mark no read explains: one carried from
 * another conversation (a moved room seat, a level aliased across conversations). Kept until the
 * read record ends ({@link endReadMark}), so no turn start can wash it out.
 */
const unsourced = new Set<string>();

/**
 * Record that a session's level took an outsider mark from somewhere no read names (DOR-4794,
 * Security's ruling): its sources gain an unknown one, so the turn never passes for one app's
 * words. There is deliberately no read source kind for a carried mark: unknown is the only answer
 * a gate sees. The audit record names it `carried` (spec `fewer-asks` §5.4, gap 6).
 *
 * @param sessionId - The session the mark landed on, by its first id.
 */
export function noteUnsourcedMark(sessionId: string): void {
  unsourced.delete(sessionId);
  unsourced.add(sessionId);
  if (unsourced.size > UNSOURCED_MAX) unsourced.delete(unsourced.values().next().value as string);
  noteReadSource(sessionId, UNKNOWN_READ_SOURCE);
  addEverSources(sessionId, [UNKNOWN_READ_SOURCE]);
  recordTurnMarked(sessionId, undefined, { kind: 'carried' });
  chatMarkRose(sessionId, { marks: { outsider: true } });
}

/**
 * Start a turn's sources afresh (DOR-4794). A read record an earlier turn left keeps marking this
 * one (DOR-4515), but which app it came from is that turn's to know: here it counts as unknown,
 * so it never passes for one app's words even when the turn's own start reads clean. So does a
 * mark no read explains ({@link noteUnsourcedMark}).
 *
 * @param sessionId - The session starting a turn, by its first id.
 */
export function startTurnReadSources(sessionId: string): void {
  if (readMarks.has(sessionId) || unsourced.has(sessionId)) {
    readSources.set(sessionId, [UNKNOWN_READ_SOURCE]);
  } else readSources.delete(sessionId);
  // The audit record names which (spec `fewer-asks` §5.4, gap 6), once the turn has its id.
  const inherited: MarkRecordSource[] = [];
  if (readMarks.has(sessionId)) inherited.push({ kind: 'previous-turn' });
  if (unsourced.has(sessionId)) inherited.push({ kind: 'carried' });
  noteInheritedAtStart(sessionId, inherited);
}

/**
 * Every source the session's read record holds in its current turn (DOR-4794). Empty when the
 * turn read nothing, which is not the same as clean: a turn can start marked with no read at all.
 *
 * @param sessionId - The session, by its first id.
 */
export function readSourcesOf(sessionId: string): readonly ReadMarkSource[] {
  return readSources.get(sessionId) ?? [];
}

/**
 * Record that a session's running turn read outside text mid-turn (DOR-3969), and count it
 * against its agent for callers that know the agent but not the session (external `/mcp`,
 * path-trust). The agent-wide entry marks the agent's other running turns too: more marked, never
 * fewer. When the agent's home cannot be resolved the session's own record stands alone, rather
 * than marking every agent. Both end when that session's next real turn starts
 * ({@link endReadMark}), never earlier.
 *
 * @param sessionId - The session whose turn read outside text.
 * @param agentPath - The agent's home, from its verified identity.
 * @param source - Where the text came from (DOR-4794); a caller that names none is unknown.
 * @param carried - Whether the source came in with another chat's words (a DorkOS read of them),
 *   not by this chat's own read: then when its words first came in is not known here.
 */
export function noteReadMark(
  sessionId: string,
  agentPath: string | undefined,
  source: ReadMarkSource = UNKNOWN_READ_SOURCE,
  carried = false
): void {
  noteEverRead(sessionId);
  // Every read adds its source, the first and each later one, before the early return below.
  noteReadSource(sessionId, source);
  noteEverSource(sessionId, source, carried);
  // And writes it to the audit log once per turn (spec `fewer-asks` §5.1).
  recordTurnMarked(sessionId, agentPath, source);
  placeReadMark(sessionId, agentPath);
  chatMarkRose(sessionId, { marks: { outsider: true } });
}

/** Keep a session's read record, and the agent-wide entry it adds when its home resolves. */
function placeReadMark(sessionId: string, agentPath: string | undefined): void {
  const existing = readMarks.get(sessionId);
  // A record with no agent yet takes one when a later read names it.
  if (existing || (existing === null && agentPath === undefined)) return;
  const key = agentPath !== undefined ? homeKey(agentPath) : undefined;
  if (key === undefined) {
    readMarks.set(sessionId, null);
    return;
  }
  const token = { marks: { outsider: true } as TurnMarks };
  const turns = running.get(key) ?? new Set();
  turns.add(token);
  running.set(key, turns);
  readMarks.set(sessionId, { key, token });
}

/**
 * Record a read that leaves the turn unmarked: from a source the owner trusts (spec `fewer-asks`
 * §7.2), or let through by the agent's "Outside text" switch (§7.1). It does not mark the
 * current turn, but the chat still read it, so it joins the chat's ever-read history as itself,
 * host and all, never dropped and never made unknown. Whether it blocks what the chat sends
 * later is decided when that hold is checked, against the trusted list then (§8.2.1, option 1),
 * never here.
 *
 * @param sessionId - The chat, by its first id.
 * @param source - What it read.
 * @param carried - Whether it came in with another chat's words rather than by this chat's read.
 */
export function noteTrustedRead(sessionId: string, source: ReadMarkSource, carried = false): void {
  noteEverRead(sessionId);
  noteEverSource(sessionId, source, carried);
}

/** The most chats remembered as having read outside text; the oldest is forgotten first. */
const EVER_READ_MAX = 20_000;

/** Every chat a read handed outside text in any turn, this process (DOR-3969). */
const everRead = new Set<string>();

/** Remember a chat as one that read outside text, newest last. */
function noteEverRead(sessionId: string): void {
  everRead.delete(sessionId);
  everRead.add(sessionId);
  if (everRead.size > EVER_READ_MAX) everRead.delete(everRead.values().next().value as string);
}

/**
 * Give a chat that continues another, with its summary in front of it, what the old chat ever
 * read: that it did, and a set that opens empty when the old chat's was recorded, so the sources
 * then carried to it (`carryEverSources`) are the old chat's own. A set that was not recorded opens
 * nothing: the new chat's is unknown too.
 *
 * @param from - The chat being continued, by its first id.
 * @param to - The chat that continues it, by its first id.
 */
export function carryEverRead(from: string, to: string): void {
  if (from === to) return;
  if (everRead.has(from)) noteEverRead(to);
  if (everSources.has(from)) openEverSources(to, false);
}

/**
 * Chat (by its first id) → every distinct source it ever took outside text from, this process
 * (spec `fewer-asks` §8.2, condition 1): its reads, and what each of its turns started with. A
 * message it sends carries this set with its hold. Bounded like {@link everRead}; a chat with no
 * entry (a restart, the oldest forgotten) has no recorded set, which never passes for clean.
 */
const everSources = new Map<string, ReadMarkSource[]>();

/** The fields of a source that trust or a carried hold reads; the rest (a tool's name) never split one. */
const EVER_KEY_FIELDS = [
  'kind',
  'connectionId',
  // Two places inside one account are two sources: a read proven in a trusted team never hides
  // a read of the same account that proved none.
  'scope',
  'host',
  'repo',
  'soleHost',
  'soleRepo',
  'server',
  'endpoint',
  'place',
  'path',
  // Two rooms' words are two sources, and neither is a room read that names no room.
  'roomId',
] as const;

/** The most sources one chat's ever-read set keeps; past it, the set holds an unknown one. */
const EVER_SOURCES_MAX = 256;

/**
 * One key per source wherever trust may judge it (a turn's reads, the ever-read set, a carried
 * start): the fields trust or a carried hold can read, so two hosts are two sources. A trusted
 * host read first never hides an untrusted one read after it (spec `fewer-asks` §8.2.1).
 *
 * @param source - The source.
 */
export function sourceIdentity(source: ReadMarkSource): string {
  const fields = source as unknown as Record<string, unknown>;
  return JSON.stringify(EVER_KEY_FIELDS.map((name) => fields[name] ?? null));
}

/**
 * Chat (by its first id) → when the first source entered its ever-read set, this process, for a
 * chat whose set was known empty until then. Anything a chat wrote after it may hold those words
 * (`chat-outside-words.ts`, `clearedReadOwed`). A chat whose set opened unknown has no time: what it read before is lost.
 */
const firstOutsideAt = new Map<string, number>();

/**
 * Chats (by first id) that took a source by carry: another chat's words, a start's carried hold, a
 * stranger's message. When those words first came in is the sender's to know, not the arrival, so
 * such a chat has no first outside time (Security M3): every read that asks for one fails closed.
 */
const carriedIn = new Set<string>();

/**
 * When a chat first took words from outside, this process (epoch ms), or `undefined` when that is
 * not known: it never did, or its set opened unknown or was forgotten. Never a time later than
 * the truth: only the first source into a set known to be empty sets it.
 *
 * @param sessionId - The chat, by its first id.
 */
export function firstOutsideAtOf(sessionId: string): number | undefined {
  if (carriedIn.has(sessionId)) return undefined;
  return everSources.has(sessionId) ? firstOutsideAt.get(sessionId) : undefined;
}

/**
 * Add a source to a chat's ever-read set, once; a chat with no set starts one that is unknown.
 * Past {@link EVER_SOURCES_MAX} the oldest are kept and the set holds an unknown source, so a
 * chat that read too many places to list never passes for one app's words.
 */
function noteEverSource(sessionId: string, source: ReadMarkSource, carried = false): void {
  const known = everSources.get(sessionId);
  if (carried) {
    carriedIn.delete(sessionId);
    carriedIn.add(sessionId);
    if (carriedIn.size > EVER_READ_MAX) carriedIn.delete(carriedIn.values().next().value!);
  } else if (known?.length === 0 && !firstOutsideAt.has(sessionId)) {
    firstOutsideAt.set(sessionId, Date.now());
    if (firstOutsideAt.size > EVER_READ_MAX)
      firstOutsideAt.delete(firstOutsideAt.keys().next().value!);
  }
  const sources = known ?? [UNKNOWN_READ_SOURCE];
  if (!sources.some((kept) => sourceIdentity(kept) === sourceIdentity(source))) {
    if (sources.length < EVER_SOURCES_MAX) sources.push(source);
    else if (!sources.some((kept) => kept.kind === 'unknown')) sources.push(UNKNOWN_READ_SOURCE);
  }
  everSources.delete(sessionId);
  everSources.set(sessionId, sources);
  if (everSources.size > EVER_READ_MAX) everSources.delete(everSources.keys().next().value!);
  keepOwnRoomRecord(sessionId, sources);
}

/**
 * Open a chat's ever-read set as one of its turns starts, when it has none: empty only for a chat
 * that never ran a turn before; one that did (before a restart, or forgotten) starts unknown,
 * since what its earlier turns read is lost.
 *
 * @param sessionId - The chat, by its first id.
 * @param ranBefore - Whether the chat ran a turn this set never saw.
 */
export function openEverSources(sessionId: string, ranBefore: boolean): void {
  if (everSources.has(sessionId)) return;
  // A chat whose saved record says it took only one room's words opens with that room (§8.2.1).
  const room = ranBefore ? savedOwnRoom(sessionId) : undefined;
  everSources.set(
    sessionId,
    !ranBefore ? [] : room !== undefined ? [ownRoomSource(room)] : [UNKNOWN_READ_SOURCE]
  );
  if (everSources.size > EVER_READ_MAX) everSources.delete(everSources.keys().next().value!);
}

/**
 * Chats (by first id) whose turns took outside words at their start or mid-turn rather than by a
 * read (a stranger's message, a carried hold, words that joined a running turn), this process.
 * Kept apart from {@link everRead}, which decides what a chat's own sends carry, so reading such a
 * chat later passes on what it took (spec `fewer-asks` §8.2.1) without changing what it sends.
 */
const everStartWords = new Set<string>();

/**
 * Add what a chat's turn started with to its ever-read set: the sources a carried hold named, or
 * unknown for a start nothing names. The chat is remembered as one that took outside words.
 *
 * @param sessionId - The chat, by its first id.
 * @param sources - The start's sources.
 */
export function addEverSources(sessionId: string, sources: readonly ReadMarkSource[]): void {
  // What a turn started with came from elsewhere: a carried hold, a stranger's message.
  for (const source of sources) noteEverSource(sessionId, source, true);
  if (sources.length === 0) return;
  everStartWords.delete(sessionId);
  everStartWords.add(sessionId);
  if (everStartWords.size > EVER_READ_MAX) {
    everStartWords.delete(everStartWords.values().next().value as string);
  }
}

/**
 * Whether any turn of this chat took outside words at its start or mid-turn, this process, even
 * when a later clean turn holds none (spec `fewer-asks` §8.2.1): a read of the chat's words still
 * passes on what it took.
 *
 * @param sessionId - The chat, by its first id.
 */
export function chatEverTookOutsideWords(sessionId: string): boolean {
  return everStartWords.has(sessionId);
}

/**
 * Every source a chat ever took outside text from, this process, or `undefined` when its set was
 * not recorded (spec `fewer-asks` §8.2). Empty for a chat that read nothing.
 *
 * @param sessionId - The chat, by its first id.
 */
export function everSourcesOf(sessionId: string): readonly ReadMarkSource[] | undefined {
  return everSources.get(sessionId);
}

/**
 * Whether a read in any turn of this chat handed it outside text, so what the chat says may quote
 * it (DOR-3969): `chat_read` of it passes on its sources. Unlike {@link sessionReadOutsideText}, a later
 * clean turn does not end it. Kept for this process; the chat's stored hold covers its latest turn
 * across a restart.
 *
 * @param sessionId - The chat, by its first id.
 */
export function chatEverReadOutsideText(sessionId: string): boolean {
  return everRead.has(sessionId);
}

/**
 * Whether a read inside this session's current turn, or the turn a continuation picked up, handed
 * it outside text (DOR-3969).
 *
 * @param sessionId - The session.
 */
export function sessionReadOutsideText(sessionId: string): boolean {
  return readMarks.has(sessionId);
}

/**
 * End the agent-wide entry a read in this session's previous turn added. Called as its next turn
 * starts.
 *
 * @param sessionId - The session starting a turn.
 */
export function endReadMark(sessionId: string): void {
  const entry = readMarks.get(sessionId);
  readMarks.delete(sessionId);
  readSources.delete(sessionId);
  unsourced.delete(sessionId);
  // One that landed after the last turn let go is the turn starting now's to hold.
  if (lateMarksOf(sessionId)?.letThrough !== true) endSwitchReads(sessionId);
  if (!entry) return;
  // The read-marked turn is over: path trust asks whether one ran since a moment, not only now.
  noteEnded(entry.key, entry.token.marks);
  const turns = running.get(entry.key);
  if (!turns) return;
  turns.delete(entry.token);
  if (turns.size === 0) running.delete(entry.key);
}

/**
 * The marks of every marked turn the agent at this home has running, and of
 * every one no agent could be found for. `turn-marks.ts` merges them.
 *
 * @param agentPath - The calling agent's home, from its verified identity.
 */
export function runningMarksOf(agentPath: string): readonly TurnMarks[] {
  const key = homeKey(agentPath) ?? path.resolve(agentPath);
  return [...(running.get(UNPLACED) ?? []), ...(running.get(key) ?? [])].map((t) => t.marks);
}

/**
 * The marks of the agent's marked turns that ended at or after `since`, and of every one no agent
 * could be found for: one entry per kind of mark, from the latest turn that carried it. With
 * {@link runningMarksOf}, it says whether any marked turn of the agent ran in a window.
 *
 * @param agentPath - The agent's home.
 * @param since - Epoch ms; a turn that ended at that very moment counts.
 */
export function marksEndedSince(agentPath: string, since: number): readonly TurnMarks[] {
  const key = homeKey(agentPath) ?? path.resolve(agentPath);
  return [lastEnded.get(UNPLACED), lastEnded.get(key)].flatMap((ended) =>
    Object.values(ended ?? {}).flatMap((turn) => (turn.at >= since ? [turn.marks] : []))
  );
}

/**
 * Forget every running turn, and every ended one.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetLiveOutsiderTurns(): void {
  running.clear();
  lastEnded.clear();
  readMarks.clear();
  readSources.clear();
  unsourced.clear();
  resetSwitchReads();
  everRead.clear();
  everSources.clear();
  everStartWords.clear();
  firstOutsideAt.clear();
  carriedIn.clear();
}
