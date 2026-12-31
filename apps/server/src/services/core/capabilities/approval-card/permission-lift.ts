/**
 * Whether an Allowed saved on one exact action may lift that action's built-in Ask.
 *
 * Some actions ask by default whatever their area says: one whose card shows the change it would
 * make, one in Safety limits. The owner may still set such an action to
 * Allowed, for one agent or for everyone, and it then runs without a card. That holds only for a
 * turn DorkOS can vouch for: an agent it can name, in a turn it recorded, that no API key below Full
 * autonomy is behind. The gate adds the last condition itself, that the whole chat holds no words
 * from outside the team.
 *
 * A mini app's delete is never lifted: its tier is the app author's to change, so an Allowed saved
 * for one version could reach a later version that does more (`isAlwaysAskingExtensionTool`).
 *
 * @module services/core/capabilities/approval-card/permission-lift
 */
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import { isAlwaysAskingExtensionTool } from '../extension-contribution.js';
import { hasRecordedTurn, ranUnderKeyLimit } from '../mark-caller-turn.js';

/** Actions a saved Allowed does not lift: an agent's change to the permissions themselves. */
const NOT_LIFTED: ReadonlySet<string> = new Set(['permissions.change']);

/** What tells whether a saved Allowed can ever count for an action. */
type AllowableAction = Parameters<typeof isAlwaysAskingExtensionTool>[0] & {
  /** The surfaces it is offered on, where the caller knows them. */
  surfaces?: { mcp?: unknown };
};

/**
 * Whether no saved Allowed can ever lift this action's own Ask: a mini app's delete, or an action
 * no chat can call as a tool, since only a chat's own turn counts.
 *
 * @param action - The action, with its surfaces and source.
 */
export function neverTakesAllow(action: AllowableAction): boolean {
  return (
    isAlwaysAskingExtensionTool(action) ||
    (action.surfaces !== undefined && action.surfaces.mcp === undefined)
  );
}

/**
 * Whether a saved Allowed on this action counts for this caller, before the turn's marks are read.
 *
 * @param action - The gated action; one with no area has no permission to save.
 * @param identity - The calling agent, when the surface named one.
 * @param sessionId - The chat the call came from, from the verified caller.
 */
export function liftsSavedAllow(
  action: { id: string; area: string | null } & AllowableAction,
  identity: AgentIdentity | undefined,
  sessionId: string | undefined
): boolean {
  if (action.area === null || NOT_LIFTED.has(action.id)) return false;
  if (neverTakesAllow(action)) return false;
  if (!identity || identity.inactive || !sessionId) return false;
  return hasRecordedTurn(sessionId) && !ranUnderKeyLimit(sessionId);
}
