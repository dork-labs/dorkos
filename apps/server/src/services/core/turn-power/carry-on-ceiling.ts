/**
 * The ceiling every turn DorkOS starts on its own in a chat carries: never
 * stronger than the chat's latest turn. The wakes that carry the chat itself on
 * read {@link ceilingForCarryOn}: after its background work ended
 * (`runs/effects/background-wake.ts`), to deliver an approval's answer, after an
 * MCP sign-in, for work a restart cut short, to resume after an account's
 * reset, and to continue a turn a restart cut. The advisor's own move to another
 * account reads {@link ceilingForAutomaticMove}: a plain hold, because its new
 * chat reads the old one's words in its seed.
 *
 * Two bounds, either or both:
 *
 * - the chat's hold ({@link ceilingForContinuation}): the runtime's default
 *   when its latest turn read words DorkOS cannot vouch for;
 * - a teammate's limit ({@link ceilingCarrying}): when a teammate's room turn
 *   started the chain the chat's latest turn ran in (a spin-off started from
 *   it, say), the woken turn stays inside that teammate's limit and meter, as
 *   the turn that set the work going did. Without it the wake would run at the
 *   owner's full level. After a restart it is read from the chat's row
 *   (`chat-turn-record.ts`).
 *
 * @module services/core/turn-power/carry-on-ceiling
 */
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ceilingForContinuation, chatKeys, heldBoundFor } from './continuation-hold.js';
import { latestTurnLevelAmong } from './turn-levels.js';
import { storedTeammatesOf, TEAMMATES_UNREADABLE } from './chat-row/chat-turn-record.js';
import { ceilingCarrying } from './turn-marks.js';

/**
 * The ceiling for any turn DorkOS starts on its own to carry a chat on, as the spread a start
 * takes. A turn a person starts never reads it.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function ceilingForCarryOn(sessionId: string): {
  permissionCeiling?: TurnPermissionCeiling;
  continuationHold?: true;
} {
  const hold = ceilingForContinuation(sessionId);
  const permissionCeiling = withTeammateLimit(hold.permissionCeiling, sessionId);
  return permissionCeiling === undefined ? hold : { ...hold, permissionCeiling };
}

/**
 * The ceiling for the advisor's own move of a chat to another account: a plain hold, never a
 * continuation's, because the new chat READS the old one's words in its seed ({@link heldBoundFor}),
 * and the limit of a teammate whose room turn started the chain. A person's own move never reads it.
 *
 * @param sessionId - The chat being moved, by any id it answers to.
 * @param asked - The ceiling the move was asked with (a network request's), which stands in for
 *   the hold; the teammate's limit is added to it all the same.
 */
export function ceilingForAutomaticMove(
  sessionId: string,
  asked?: TurnPermissionCeiling
): TurnPermissionCeiling | undefined {
  return withTeammateLimit(asked ?? heldBoundFor(sessionId), sessionId);
}

/**
 * A ceiling with the limit of the teammate whose room turn started the chat's chain added, when
 * the chat's latest turn ran in one; the ceiling as given otherwise.
 *
 * @param ceiling - The bound the turn already carries, if any.
 * @param sessionId - The chat, by any id it answers to.
 */
function withTeammateLimit(
  ceiling: TurnPermissionCeiling | undefined,
  sessionId: string
): TurnPermissionCeiling | undefined {
  // The latest turn under any id the chat answers to, by when it was sent: a rename leaves an
  // older record under the first id, and only the turn that ran last says whose chain it is.
  // With none in this process (a restart), the chat's row says what that turn carried (DOR-5752).
  const latest = latestTurnLevelAmong(chatKeys(sessionId));
  // A row that cannot be read holds the turn to the runtime's default, which marks it too.
  const teammate = latest !== undefined ? latest.teammate : storedTeammatesOf(sessionId);
  const carried =
    teammate === TEAMMATES_UNREADABLE
      ? 'runtime-default'
      : teammate !== undefined
        ? ceilingCarrying({ teammate })
        : undefined;
  if (carried === undefined) return ceiling;
  const bounds = [ceiling, carried].flatMap((c): TurnPermissionBound[] =>
    c === undefined
      ? []
      : Array.isArray(c)
        ? [...(c as TurnPermissionBound[])]
        : [c as TurnPermissionBound]
  );
  return bounds.length === 1 ? bounds[0]! : bounds;
}
