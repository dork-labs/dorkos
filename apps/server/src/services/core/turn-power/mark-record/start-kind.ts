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

/** The message ids of `session_start` launches whose launcher held a mark. */
const spinOffLaunches = new Set<string>();

/**
 * Note that the turn about to be sent with this id is a `session_start` spin-off that carries its
 * launcher's mark. Called only by the spin-off's own launch code, with the run id the server
 * minted for it, which the turn is sent with. No tool input reaches it, so a caller cannot name
 * its start a spin-off. A restart forgets every note, and that start reads `unknown`.
 *
 * @param messageId - The id the spin-off's first turn is sent with.
 */
export function noteSpinOffLaunch(messageId: string): void {
  spinOffLaunches.delete(messageId);
  spinOffLaunches.add(messageId);
  while (spinOffLaunches.size > MEMORY) {
    spinOffLaunches.delete(spinOffLaunches.values().next().value!);
  }
}

/**
 * Whether the turn sent with this id was noted as a spin-off's launch, forgetting the note: each
 * launch names one start.
 *
 * @param messageId - The id the turn was sent with.
 */
export function takeSpinOffLaunch(messageId: string | undefined): boolean {
  return messageId !== undefined && spinOffLaunches.delete(messageId);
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
