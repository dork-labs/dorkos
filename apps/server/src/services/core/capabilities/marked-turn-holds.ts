/**
 * The actions a person decides every time a marked turn calls them (DOR-3036, DOR-3390).
 *
 * A turn that carries an outsider's words on runs at its agent's own level (DOR-3390), so the
 * mark, not the level, has to stop what such words must never do unasked. Two kinds of call, a
 * card each time whatever the preset:
 *
 * - **Standing changes.** An edit to who the agent is (`update_agent`) or what it runs on
 *   (`update_agent_execution`, which asks every time anyway), a chat route that gives
 *   an outside chat a line to an agent (`binding_create`), a package or MCP server every later
 *   session runs, and a settings change. Each outlives the turn, so the words would reach every
 *   later turn with no mark on them.
 * - **Acts in an outside account.** `execute_write` sends email, replies, drafts, trashes mail
 *   and creates or moves calendar events. Its destructive sibling already asks in a marked turn
 *   (`destructive-hold-window.ts`); this keeps the write tier from doing the same unasked.
 *
 * In a chat set to Full the mark holds nothing (DOR-3394) except the acts in an outside account
 * that reach people outside the team or cannot be undone (DOR-3683): a send, a reply, an event
 * change or a new event with invitees, and every destructive action. A draft or a label at Full runs, with an Activity
 * line. The connector preflight says which a call is (`reaches-outside.ts`).
 *
 * @module services/core/capabilities/marked-turn-holds
 */
import type { ApprovalServiceAction } from '@dorkos/shared/approval-schemas';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import { isServerPrincipal } from '../../connectors/principal/server-principal.js';
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import type { MarkGate } from '../turn-power/mark-record/card-reason.js';
import type { CallPermission } from './permission-enforcement.js';
import { actionsHeldByInput, markedHoldByInput } from './pre-gate-refusals.js';

/** Actions that ask in a marked turn, by capability id or hand-registered tool name. */
export const HELD_IN_A_MARKED_TURN: ReadonlySet<string> = new Set([
  'operator.update_agent',
  // The same change by the agent's id, on the capability mount (DOR-4978).
  'mesh.update_agent',
  'operator.update_agent_execution',
  'operator.config_patch',
  // The settings write on the capability mount (DOR-4978): the same change as `config_patch`.
  'config.update',
  'binding_create',
  'marketplace.install',
  'marketplace.update',
  'connectors.execute_write',
  'mcp.add',
  'mcp.import',
  'mcp.update',
  'mcp.remove',
  'mcp.enable',
  'mcp.disable',
  'mcp.signin',
  'mcp.set_client',
  // Deletes the whole turn usage history (DOR-5017): outsiders' words never clear it unasked.
  'runs.clear_turn_usage',
  // Who can open a published page (Security, Dec 12): outsiders' words never share it,
  // change its password or stop sharing it unasked.
  'page.share_password',
  'page.share_link',
  'page.list_add',
  'page.new_password',
  'page.unshare',
]);

/**
 * Whether an action's card says when the turn that asked read words from outside the team
 * (DOR-3969): a package, and an agent's runtime, model, effort or account, which every later run
 * of that agent and its schedules follows (DOR-3591 M2).
 *
 * @param actionId - The action's id.
 */
export function cardNotesOutsideWords(actionId: string): boolean {
  return actionId.startsWith('marketplace.') || actionId === 'operator.update_agent_execution';
}

/**
 * The area a marked turn's card is filed under, for a held action that declares none. Connected
 * accounts keep their own grant model and so have no area; the card still needs one to say what
 * it is about.
 */
const CARD_AREA_WITHOUT_ONE: Readonly<Record<string, PermissionAreaId>> = {
  'connectors.execute_write': 'connections',
  // DorkOS's own record of what turns used (DOR-5017), cleared like a setting.
  'runs.clear_turn_usage': 'settings',
  // The settings write (DOR-4978), which an agent otherwise saves preferences through unasked.
  'config.update': 'settings',
  // An agent's details by its id (DOR-4978), filed where `update_agent` is.
  'mesh.update_agent': 'agents',
};

/** Held actions with no area that only change something on this DorkOS, and can be changed back. */
const STAYS_INSIDE: ReadonlySet<string> = new Set(['mesh.update_agent']);

/**
 * Whether a call may reach people outside the team or be past undoing, which a marked turn asks
 * about in a chat set to Full too (DOR-3683). `true` unless something says it does not.
 *
 * @param actionId - The action's id.
 * @param outward - What the connector preflight says, when the call is a connected app's.
 */
export function mayReachOutside(actionId: string, outward: boolean | undefined): boolean {
  return outward !== false && !STAYS_INSIDE.has(actionId);
}

/**
 * The area a held action with no area of its own asks under in a marked turn, or `undefined`
 * when it is not one. Some are held only for some arguments, as their domain registered
 * (`registerMarkedHoldByInput`).
 *
 * @param actionId - The action's id.
 * @param call - The call's arguments and caller, for a hold registered by input.
 */
export function markedTurnCardArea(
  actionId: string,
  call: Parameters<typeof markedHoldByInput>[1] = {}
): PermissionAreaId | undefined {
  return Object.prototype.hasOwnProperty.call(CARD_AREA_WITHOUT_ONE, actionId)
    ? CARD_AREA_WITHOUT_ONE[actionId]
    : markedHoldByInput(actionId, call);
}

/**
 * Whether some call of this action could ask a person in a marked turn though it declares no
 * area, whatever its arguments. Its tool then takes the approval token, so a yes that arrives
 * after the call stopped waiting can still be used (`canRaiseApproval`).
 *
 * @param actionId - The action's id.
 */
export function mayAskInMarkedTurn(actionId: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(CARD_AREA_WITHOUT_ONE, actionId) ||
    actionsHeldByInput().includes(actionId)
  );
}

/**
 * Whether a marked turn's call of an action with an area of its own asks a person: a held action
 * always, below Full; one held by its arguments (`registerMarkedHoldByInput`), such as a merge
 * into a room with a guest in it, below Full and, when it reaches outside the team, at Full too,
 * as an action with no area does.
 *
 * @param actionId - The action's id.
 * @param call - The call's arguments and caller, for a hold registered by input.
 * @param turn - Whether the turn is marked below Full, and whether it is marked at Full with a
 *   call that is not known to stay inside the team.
 */
export function markedTurnAsksInArea(
  actionId: string,
  call: Parameters<typeof markedHoldByInput>[1],
  turn: { strangerTurn: boolean; outwardAtFull: boolean }
): boolean {
  if (turn.strangerTurn && HELD_IN_A_MARKED_TURN.has(actionId)) return true;
  if (!turn.strangerTurn && !turn.outwardAtFull) return false;
  return markedHoldByInput(actionId, call) !== undefined;
}

/**
 * The chat and agent a turn-bound runtime principal names, as the spread the permission resolver
 * takes, so a call that arrives with the principal alone (the connector loopback) is read as the
 * turn it belongs to. Empty for any other caller.
 *
 * @param principal - The server principal the surface verified, if any.
 */
export function principalTurnOf(principal: ServerPrincipalProof | undefined): {
  principalTurn?: { sessionId: string; agentPath: string };
} {
  if (!principal || !isServerPrincipal(principal) || principal.claims.kind !== 'runtime') {
    return {};
  }
  const { canonicalSessionId, agentPath } = principal.claims;
  return { principalTurn: { sessionId: canonicalSessionId, agentPath } };
}

/**
 * A connected-app card the turn's outside words raised, saying so (DOR-3969): the card gets the
 * `outside-words` reason, unless it already names one (a paid run's or the network's), which it keeps.
 *
 * @param serviceAction - The card's connected-app action, if any.
 * @param forOutsideWords - Whether the permission gate asked because of the turn's outside words.
 */
export function withOutsideWordsReason(
  serviceAction: ApprovalServiceAction | undefined,
  forOutsideWords: boolean | undefined
): ApprovalServiceAction | undefined {
  if (!serviceAction || !forOutsideWords || serviceAction.keptCardBecause) return serviceAction;
  return { ...serviceAction, keptCardBecause: 'outside-words' };
}

/**
 * What the gate decided about a card the turn's mark raised, for the card's reason and what it may
 * offer (spec `fewer-asks` §8.4). The mark counts as alone only when nothing else keeps the card: not
 * a paid run or open network access. A destructive connected-app call kept from its cancel window by
 * the mark alone (`destructive-hold-window.ts`) reaches an outside account, so its gate is `kept`.
 *
 * @param call - The gate's request: the resolved permission, and what the connector preflight says.
 */
export function markGateOf(call: {
  permission: Pick<CallPermission, 'forOutsideWords' | 'teamWriteWhy' | 'markAlone'> | null;
  serviceAction?: Pick<ApprovalServiceAction, 'keptCardBecause'>;
  spendAsk?: unknown;
}): MarkGate {
  const { permission, serviceAction, spendAsk } = call;
  const because = serviceAction?.keptCardBecause;
  const teamWrite =
    permission?.teamWriteWhy !== undefined ? { teamWriteWhy: permission.teamWriteWhy } : {};
  if (spendAsk !== undefined || (because !== undefined && because !== 'outside-words')) {
    return teamWrite;
  }
  const alone = permission?.forOutsideWords ? permission.markAlone : because && ('kept' as const);
  return { ...teamWrite, ...(alone ? { markAlone: alone } : {}) };
}
