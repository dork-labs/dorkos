/**
 * A protected source's launch (spec `turns-survive-restarts` §4.7, T11b,
 * DOR-5500): what its start carries, the line it passes only while its launch
 * may still give the runtime the words, and what a launch's throw leaves of a
 * receipt the launch claimed itself (a page's events, until T11b's second step).
 *
 * @module services/session/launch/protected-launch
 */
import type { CanvasChannelDocEventsContext } from '@dorkos/shared/canvas-channel-schemas';
import type { ProtectedHandoffCarry } from '@dorkos/shared/turn-start-carries';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import { appendDocEventsContext } from '../context-assembler.js';
import type { TriggerTurnDeps, TriggerTurnOpts } from '../trigger-turn.js';
import { joinProtectedHandoffCarry } from './dispatch-options.js';

/**
 * What a protected source's start carries into its launch (T11b, §4.7). The
 * space side claimed its words before the hand-over, so the launch neither
 * prepares nor claims them.
 */
export interface ProtectedTurnOpts {
  /** A room hand-off's carry, as its claim answered it. */
  handoffCarry?: ProtectedHandoffCarry;
  /** A page's events, as its claim rebuilt them, for the turn's context. */
  docEvents?: CanvasChannelDocEventsContext;
  /**
   * The line: true while this launch may still give the runtime the words (its
   * run is still `starting` for this launch). Read once, synchronously, with
   * nothing awaited after it.
   */
  lineHolds?: () => boolean;
  /** Told the moment the runtime is given the words (`runtimeAttempted`). */
  crossed?: () => void;
}

/**
 * Whether a turn's words are a protected source's: a receipt the launch claims
 * itself (a page's events, until T11b's second step), or a start the space
 * side claimed (T11b). Such words are kept off `turn_start` and no runtime
 * hold is offered.
 *
 * @param opts - The turn's options.
 */
export function isProtectedTurn(
  opts: Pick<TriggerTurnOpts, 'privateReceiptId' | 'protectedTurn'>
): boolean {
  return opts.privateReceiptId !== undefined || opts.protectedTurn !== undefined;
}

/**
 * What a launch's throw leaves of a receipt the launch claimed itself: a
 * claim made is quarantined; a refusal proven before the claim cancels it.
 *
 * @param deps - The launch's private-message hooks.
 * @param opts - The turn's receipt.
 * @param claimed - Whether the claim was made.
 * @param privatePreflightStarted - Whether its preflight began.
 * @param err - The throw.
 */
export function cleanUp(
  deps: Pick<
    TriggerTurnDeps,
    'markPrivateOutcomeUnknown' | 'isPrivatePreclaimRefusal' | 'cancelPrivateMessage'
  >,
  opts: Pick<TriggerTurnOpts, 'privateReceiptId'>,
  claimed: boolean,
  privatePreflightStarted: boolean,
  err: unknown
): void {
  const receiptId = opts.privateReceiptId;
  if (receiptId === undefined) return;
  if (claimed) {
    deps.markPrivateOutcomeUnknown?.(receiptId, 'runtime_effect_not_observed');
  } else if (privatePreflightStarted && deps.isPrivatePreclaimRefusal?.(receiptId, err) === true) {
    deps.cancelPrivateMessage?.(receiptId, 'authority_changed_before_dispatch');
  }
}

/**
 * What a protected start brings into its turn: a page's events join the turn's
 * context, and its carry is joined with the turn's current limits as a claim's
 * carry always is (`joinProtectedHandoffCarry`).
 *
 * @param opts - The turn's options, with its protected start.
 * @param context - The turn's context, which a page's events join.
 */
export function carryOf(
  opts: Pick<TriggerTurnOpts, 'permissionCeiling' | 'carriedMarks' | 'protectedTurn'>,
  context: AdditionalContext
): ReturnType<typeof joinProtectedHandoffCarry> {
  if (opts.protectedTurn?.docEvents) appendDocEventsContext(context, opts.protectedTurn.docEvents);
  return joinProtectedHandoffCarry(opts, opts.protectedTurn?.handoffCarry);
}

/**
 * The line (§4.7): whether a protected launch is dropped before the runtime is
 * given its words, because its run was handed back, taken back or put back.
 * Its staged context goes back with it.
 *
 * @param opts - The turn's options.
 * @param dispatchContext - The launch's context, cleaned up when dropped.
 * @param dispatchContext.cleanup - Puts the launch's staged notes back.
 */
export function droppedAtLine(
  opts: Pick<TriggerTurnOpts, 'protectedTurn'>,
  dispatchContext: { cleanup(): void }
): boolean {
  if (opts.protectedTurn?.lineHolds?.() !== false) return false;
  dispatchContext.cleanup();
  return true;
}
