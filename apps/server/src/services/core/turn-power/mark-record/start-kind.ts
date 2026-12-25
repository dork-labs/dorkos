/**
 * How a turn that started marked was started, for its `start` row (spec `fewer-asks` §5.1): read
 * from the options the level seam handed it, and, for a spin-off, from the launch the server
 * noted itself ({@link noteSpinOffLaunch}). Record only: nothing decides on it.
 *
 * Also why a heartbeat's turn starts marked (spec `fewer-asks` §8.2.1): it reads what an earlier beat
 * raised, and that beat was marked, or has no record of whether it was. The beat notes the sources
 * by its chat just before it launches; the mark record writes them when that chat's turn starts
 * marked as a heartbeat (`recordTurnStartMarks`).
 *
 * @module services/core/turn-power/mark-record/start-kind
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import type { MarkStartKind, ReadMarkSource } from './mark-source.js';

/** How many spin-off launches are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/**
 * What a person's card about a spin-off's start came to (`spin-off-clearing.ts`): a yes that
 * cleared the launcher's carried mark, or no yes, and the card, which the start's row names so it
 * links to the card's own audit row.
 */
export interface SpinOffCardNote {
  /** Whether the launcher's carried mark was cleared, so the start runs without it. */
  readonly cleared: boolean;
  /** The card's approval id. */
  readonly approvalId: string;
}

/** The message ids of `session_start` launches whose launcher held a mark, and their cards. */
const spinOffLaunches = new Map<string, SpinOffCardNote | null>();

/**
 * Note that the turn about to be sent with this id is a `session_start` spin-off that carries its
 * launcher's mark, or one a person cleared it for. Called only by the spin-off's own launch code,
 * with the run id the server minted for it, which the turn is sent with. No tool input reaches it,
 * so a caller cannot name its start a spin-off, or a cleared one. A restart forgets every note, and
 * that start reads `unknown`.
 *
 * @param messageId - The id the spin-off's first turn is sent with.
 * @param card - What a person's card about the start came to, when one was raised.
 */
export function noteSpinOffLaunch(messageId: string, card?: SpinOffCardNote): void {
  spinOffLaunches.delete(messageId);
  spinOffLaunches.set(messageId, card ?? null);
  while (spinOffLaunches.size > MEMORY) {
    spinOffLaunches.delete(spinOffLaunches.keys().next().value!);
  }
}

/**
 * Forget the note for a launch that never started, so nothing reads it.
 *
 * @param messageId - The id the launch would have been sent with.
 */
export function forgetSpinOffLaunch(messageId: string): void {
  spinOffLaunches.delete(messageId);
}

/**
 * The note for the turn sent with this id, forgetting it: each launch names one start. `null` for
 * a spin-off with no card, `undefined` for a turn that was not noted.
 *
 * @param messageId - The id the turn was sent with.
 */
export function takeSpinOffLaunch(
  messageId: string | undefined
): SpinOffCardNote | null | undefined {
  if (messageId === undefined || !spinOffLaunches.has(messageId)) return undefined;
  const note = spinOffLaunches.get(messageId)!;
  spinOffLaunches.delete(messageId);
  return note;
}

/** How a start reads to a person. */
export const START_WORDS: Record<MarkStartKind, string> = {
  stranger: "started from a message DorkOS can't vouch for",
  'room-turn': 'started from a room post that carried a mark',
  relayed: 'started from a message another agent passed on',
  task: 'started as a schedule that carried a mark',
  heartbeat: 'started as a heartbeat that carried a mark',
  handoff: 'started from work handed over with a mark',
  'spin-off': 'started as a chat another chat started while it held a mark',
  'spin-off-cleared':
    'started without its starting chat’s limits: a person said yes to what it was given',
  unknown: 'started marked, in a way DorkOS could not name',
  restart: 'picked up a turn that was already marked',
};

/**
 * How a turn that started marked was started. A stranger's start reads `stranger` even when it is
 * also a spin-off: what holds it is the stranger.
 *
 * @param opts - The options the turn was started with.
 * @param spinOff - Whether its launch was noted as a spin-off's ({@link takeSpinOffLaunch}).
 */
export function startKindOf(opts: MessageOpts | undefined, spinOff = false): MarkStartKind {
  const ceiling = opts?.permissionCeiling;
  const fromOutside =
    opts?.turnStarter === 'telegram' ||
    opts?.turnStarter === 'slack' ||
    opts?.turnStarter === 'webhook' ||
    opts?.turnStarter === 'outside-message';
  if (
    ceiling !== undefined &&
    ceilingHoldsForOutsider(ceiling) &&
    opts?.continuationHold !== true
  ) {
    return 'stranger';
  }
  if (fromOutside) return 'stranger';
  if (opts?.continuationHold === true) return 'restart';
  if (spinOff) return 'spin-off';
  if (opts?.roomTurn !== undefined) return 'room-turn';
  if (opts?.contextPlace === 'task') return 'task';
  if (opts?.contextPlace === 'heartbeat') return 'heartbeat';
  if (opts?.turnStarter === 'agent-message') return 'relayed';
  // A carried mark with nothing else to say where it came from is not named a hand-off on a guess.
  return 'unknown';
}

/** Turn starters that are a person or an agent outside this DorkOS, by how the turn arrived. */
const OUTSIDE_STARTERS: ReadonlySet<string> = new Set(['telegram', 'slack', 'outside-message']);

/** Session (first id) → the turn id of its latest turn, when somebody outside started it. */
const outsideStarts = new Map<string, string>();

/**
 * Keep whether somebody outside started the turn now starting, for the line on a card it raises
 * (spec `fewer-asks` §8.4). Stricter than {@link startKindOf}'s `stranger`, which also covers a
 * start DorkOS only can't vouch for (a network sign-in, a turn from before a restart): this says
 * so only when the turn started marked, picked nothing up, and arrived from outside.
 *
 * @param sessionId - The session starting the turn, by its first id.
 * @param turnId - The turn's id, or `null` when it has none, which keeps nothing.
 * @param opts - The options the turn was started with.
 * @param marked - Whether the turn started marked.
 */
export function noteOutsideStart(
  sessionId: string,
  turnId: string | null,
  opts: MessageOpts | undefined,
  marked: boolean
): void {
  outsideStarts.delete(sessionId);
  if (!marked || turnId === null || opts?.continuationHold === true) return;
  if (!OUTSIDE_STARTERS.has(opts?.turnStarter ?? '')) return;
  outsideStarts.set(sessionId, turnId);
  while (outsideStarts.size > MEMORY) outsideStarts.delete(outsideStarts.keys().next().value!);
}

/**
 * Whether somebody outside is known to have started this turn ({@link noteOutsideStart}).
 *
 * @param sessionId - The session, by its first id.
 * @param turnId - The session's current turn.
 */
export function outsideStarted(sessionId: string, turnId: string | null): boolean {
  return turnId !== null && outsideStarts.get(sessionId) === turnId;
}

/**
 * Forget every spin-off launch and outside start.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetSpinOffLaunches(): void {
  spinOffLaunches.clear();
  outsideStarts.clear();
}

/** How many chats' notes are kept, oldest dropped first. */
const MAX_BEAT_NOTES = 1_000;

const beatNotes = new Map<string, readonly ReadMarkSource[]>();

/**
 * Note why a beat's turn in this chat will start marked; an empty list clears an earlier note.
 *
 * @param sessionId - The beat chat, by its first id.
 * @param sources - Why it will start marked.
 */
export function noteBeatStartSources(sessionId: string, sources: readonly ReadMarkSource[]): void {
  beatNotes.delete(sessionId);
  if (sources.length === 0) return;
  beatNotes.set(sessionId, sources);
  if (beatNotes.size > MAX_BEAT_NOTES) beatNotes.delete(beatNotes.keys().next().value!);
}

/**
 * Take the note for a chat's starting turn, once.
 *
 * @param sessionId - The chat, by its first id.
 */
export function takeBeatStartSources(sessionId: string): readonly ReadMarkSource[] {
  const sources = beatNotes.get(sessionId) ?? [];
  beatNotes.delete(sessionId);
  return sources;
}

/**
 * Forget every note.
 *
 * @internal Exported for testing only.
 */
export function resetBeatStartSources(): void {
  beatNotes.clear();
}
