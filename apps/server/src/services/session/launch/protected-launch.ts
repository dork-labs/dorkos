/**
 * A protected source's launch (spec `turns-survive-restarts` §4.7, T11b,
 * DOR-5500): what its start carries, and the line it passes only while its
 * launch may still give the runtime the words.
 *
 * @module services/session/launch/protected-launch
 */
import type { CanvasChannelDocEventsContext } from '@dorkos/shared/canvas-channel-schemas';
import type { ProtectedHandoffCarry } from '@dorkos/shared/turn-start-carries';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { resolveCeilingLevel } from '@dorkos/shared/permission-semantics';
import { withKeptCeiling } from '../message-dispatcher/carried-limits.js';
import type { DispatchSessionMessageOpts } from './launch-session.js';
import { appendDocEventsContext } from '../context-assembler.js';
import type { TriggerTurnOpts } from '../trigger-turn.js';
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
 * Whether a turn's words are a protected source's, a start the space side
 * claimed (T11b). Such words are kept off `turn_start` and no runtime hold is
 * offered.
 *
 * @param opts - The turn's options.
 */
export function isProtectedTurn(opts: Pick<TriggerTurnOpts, 'protectedTurn'>): boolean {
  return opts.protectedTurn !== undefined;
}

/**
 * A notification's approval grants at most the receiving runtime's default.
 * Keep that as a concrete owner bound. The chosen-level check sets stranger
 * holds aside, and the notification already carries its own outsider mark.
 */
export function launchPermissionLimit(
  opts: Pick<DispatchSessionMessageOpts, 'turnOptions' | 'origin' | 'permissionCeiling'>,
  runtime: AgentRuntime
): { permissionCeiling?: TurnPermissionCeiling } {
  const ceiling = opts.permissionCeiling;
  if (!opts.turnOptions?.protectedTurn || opts.origin.kind !== 'connector-event') {
    return ceiling === undefined ? {} : { permissionCeiling: ceiling };
  }
  if (Array.isArray(ceiling) && ceiling.length === 0) {
    throw new Error('Empty current ceiling is unsupported for service notifications.');
  }
  const bound = resolveCeilingLevel(runtime.getCapabilities().permissionModes, 'runtime-default');
  return { permissionCeiling: withKeptCeiling(ceiling, bound) };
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
