/**
 * Where the home's one gate applies the wire table (spec `space-computer-contract`
 * §5.3, step W12, DOR-5291) to a call an agent computer made.
 *
 * Three places in the gate read it, both through this file so `registry.ts`, which
 * may not grow, gains no code line:
 *
 * - {@link wireRefusal}, first in `registry.invoke` right after the
 *   agent-computer refusal: a call the table refuses is refused before anything
 *   else, never approvable. A context that names a computer with something other than a
 *   minted proof is refused too.
 * - {@link readWireCall}, before the call's escalator and its card's words: it
 *   runs the action's own input rule where the table asks it (row 8c).
 * - {@link forceWireCard}, after the call's permission and its escalator are
 *   decided (`declarations/escalation.ts`): a call the table holds for a card
 *   always stands the gate's own card. An `allowed` permission becomes `ask`; a
 *   call with no permission area and an `act` tier is decided as the
 *   destructive tier, which the tier gate always cards. A `blocked` one stays
 *   blocked. Nothing here loosens a decision.
 *
 * Every action passed in is the gate's view of the capability (`gateViewOf`),
 * so a tool that moved onto the registry under a dotted id is filed by its gate
 * name.
 *
 * @module services/core/capabilities/wire/wire-gate
 */
import type { CapabilityInvocationContext } from '../context/invocation-context.js';
import type { CallPermission } from '../permission-enforcement.js';
import type { GatedAction } from '../tier-enforcement.js';
import type { SealableAction } from '@dorkos/shared/hub-owned-actions';
import type { TierDeniedPayload } from '@dorkos/shared/tools-port';
import { isWireComputerProof, type WireComputerProof } from './wire-proof.js';
import { wireCallOf, wireRuleOf, type WireCall } from './wire-table.js';

/** Said when a context names a computer with something that is not a proof the home made. */
const UNPROVEN_MESSAGE = 'This call names a computer DorkOS did not prove, so it does not run.';

/** A refusal as the gate's denial payload: blocked, never approvable. */
function refusalOf(action: SealableAction, message: string): TierDeniedPayload {
  return {
    status: 'denied',
    capabilityId: action.id,
    capabilityTitle: action.title,
    tier: action.tier,
    reason: 'permission_blocked',
    approvable: false,
    message,
  };
}

/**
 * The computer a call came from, when it came over the wire with a real proof.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function wireComputerOf(
  supplied: CapabilityInvocationContext
): WireComputerProof | undefined {
  return isWireComputerProof(supplied.wireComputer) ? supplied.wireComputer : undefined;
}

/**
 * The wire table's refusal for a call from an agent computer, which the gate
 * answers right after the agent computer's own; `null` when the call may go on
 * or did not come over the wire.
 *
 * @param action - The action, as the gate sees it.
 * @param supplied - What the door handed `registry.invoke`.
 */
export function wireRefusal(
  action: SealableAction,
  supplied: CapabilityInvocationContext | undefined
): TierDeniedPayload | null {
  if (supplied?.wireComputer === undefined) return null;
  const computer = wireComputerOf(supplied);
  if (!computer) return refusalOf(action, UNPROVEN_MESSAGE);
  const rule = wireRuleOf(action, computer);
  return rule.kind === 'refused' ? refusalOf(action, rule.message) : null;
}

/**
 * Read one call from an agent computer against the table, before anything describes it: an input
 * rule may settle what the call is tied to (the chat a message goes to), which the card then names.
 * `undefined` for a call that did not come over the wire.
 *
 * @param action - The action, as the gate sees it.
 * @param input - The parsed input, the exact object the handler will receive.
 * @param supplied - What the door handed `registry.invoke`.
 */
export function readWireCall(
  action: SealableAction,
  input: unknown,
  supplied: CapabilityInvocationContext
): WireCall | undefined {
  const computer = wireComputerOf(supplied);
  if (!computer) return undefined;
  const call = wireCallOf({
    input,
    ...(supplied.sessionId !== undefined ? { sessionId: supplied.sessionId } : {}),
    ...(supplied.identity ? { identity: supplied.identity } : {}),
  });
  wireRuleOf(action, computer, call);
  return call;
}

/**
 * Hold a call from an agent computer for the gate's own card when the wire
 * table says so; otherwise answer the decision unchanged.
 *
 * @param escalated - The action and permission the gate is about to decide.
 * @param supplied - What the door handed `registry.invoke`.
 * @param call - The call, as {@link readWireCall} read it; without it, an action with an input rule
 *   is held on a computer someone else linked.
 */
export function forceWireCard<T extends { action: GatedAction; permission: CallPermission | null }>(
  escalated: T,
  supplied: CapabilityInvocationContext,
  call?: WireCall
): T {
  const computer = wireComputerOf(supplied);
  if (!computer || wireRuleOf(escalated.action, computer, call).kind !== 'always-card') {
    return escalated;
  }
  const { action, permission } = escalated;
  if (permission?.state === 'blocked') return escalated;
  if (permission !== null) return { ...escalated, permission: { ...permission, state: 'ask' } };
  // No area decides it: the destructive tier is the one the tier gate always cards.
  return action.tier === 'observe' || action.tier === 'destructive'
    ? escalated
    : { ...escalated, action: { ...action, tier: 'destructive' } };
}
