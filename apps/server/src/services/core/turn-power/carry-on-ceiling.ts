/**
 * The ceiling a turn DorkOS starts on its own in a chat carries, when it
 * carries the chat on after its background work ended
 * (`runs/effects/background-wake.ts`): never stronger than the chat's latest
 * turn.
 *
 * Two bounds, either or both:
 *
 * - the chat's hold ({@link ceilingForContinuation}): the runtime's default
 *   when its latest turn read words DorkOS cannot vouch for;
 * - a teammate's limit ({@link ceilingCarrying}): when a teammate's room turn
 *   started the chain the chat's latest turn ran in (a spin-off started from
 *   it, say), the woken turn stays inside that teammate's limit and meter, as
 *   the turn that set the work going did. Without it the wake would run at the
 *   owner's full level.
 *
 * @module services/core/turn-power/carry-on-ceiling
 */
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ceilingForContinuation } from './continuation-hold.js';
import { lastTurnLevelOf } from './turn-levels.js';
import { ceilingCarrying } from './turn-marks.js';

/**
 * The ceiling for a turn DorkOS starts to carry a chat on, as the spread a start takes.
 *
 * @param sessionId - The chat, by its canonical id.
 */
export function ceilingForCarryOn(sessionId: string): {
  permissionCeiling?: TurnPermissionCeiling;
  continuationHold?: true;
} {
  const hold = ceilingForContinuation(sessionId);
  // Read under the chat's canonical id: a renamed chat's level moves with it (`aliasTurnLevel`).
  const teammate = lastTurnLevelOf(sessionId)?.teammate;
  const carried = teammate !== undefined ? ceilingCarrying({ teammate }) : undefined;
  if (carried === undefined) return hold;
  const bounds = [hold.permissionCeiling, carried].flatMap((c): TurnPermissionBound[] =>
    c === undefined
      ? []
      : Array.isArray(c)
        ? [...(c as TurnPermissionBound[])]
        : [c as TurnPermissionBound]
  );
  return { ...hold, permissionCeiling: bounds.length === 1 ? bounds[0]! : bounds };
}
