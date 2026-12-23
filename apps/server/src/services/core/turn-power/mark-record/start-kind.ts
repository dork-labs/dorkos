/**
 * How a turn that started marked was started, for its `start` row (spec `fewer-asks` §5.1): read
 * from the options the level seam handed it, and, for a spin-off, from the launch the server
 * noted itself ({@link noteSpinOffLaunch}). Record only: nothing decides on it.
 *
 * @module services/core/turn-power/mark-record/start-kind
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import type { MarkStartKind } from './mark-source.js';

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

/**
 * Forget every spin-off launch.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetSpinOffLaunches(): void {
  spinOffLaunches.clear();
}
