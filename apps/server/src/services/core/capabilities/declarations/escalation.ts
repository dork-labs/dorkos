/**
 * The registry's half of argument escalation (DOR-3703): a capability's
 * `escalate` field, asked inside `registry.invoke` exactly where the
 * hand-registered tool gate asked a tool's escalator (gone since C9b):
 * after the permission is resolved, before the tier decides, with the grant
 * noted after. Kept out of `registry.ts`, which is near its line limit, with
 * the other half of what a call is carded as: the change it would make
 * (`describeApprovalChange`).
 *
 * Both gates run the escalator through one function
 * ({@link runToolCallEscalator}), so the same escalator decides a call the same
 * way on either: what it may raise, what it may not lower, and what a throw
 * means. That is what lets the hand tools move onto capabilities one group at a
 * time without a tool deciding differently on the way.
 *
 * @module services/core/capabilities/declarations/escalation
 */
import type { ApprovalOrigin } from '@dorkos/shared/approval-schemas';
import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { callerContext } from '../context/caller.js';
import type { CapabilityInvocationContext } from '../registry.js';
import { resolveCallPermission, type CallPermission } from '../permission-enforcement.js';
import type { AskingPerson, GatedAction, TierEnforcementDecision } from '../tier-enforcement.js';
import {
  noteEscalatedGrant,
  runToolCallEscalator,
  type PermissionForAction,
  type ToolCallContext,
} from '../tool-call-escalation.js';
import { principalTurnOf } from '../marked-turn-holds.js';
import { forceWireCard, readWireCall, wireComputerOf } from '../wire/wire-gate.js';

/** The gate's first refusal, the agent computer's or the wire table's (W12), for `registry.ts`. */
export { wireRefusal } from '../wire/wire-gate.js';

/** Where a card or an Activity row says a call came from, as {@link cardSourceOf} reads it. */
export interface CardSource {
  /** Which MCP server built the call; the gate records it only for an unnamed caller. */
  origin?: ApprovalOrigin;
  /** The agent computer's `dork:host:` reference, only from a proof the home minted (DOR-5711). */
  requestedVia?: string;
  /** The person calling, when the door named one, for the Activity row. */
  person?: AskingPerson;
}

/**
 * Where a registry call's card should say it came from: the MCP server that
 * built it, the agent computer it came on, and the person calling. All are facts
 * of this server, never of the input, and none decides anything. Kept here so `registry.ts`,
 * at its line limit, hands the gate one spread.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function cardSourceOf(supplied: CapabilityInvocationContext): CardSource {
  const computer = wireComputerOf(supplied);
  return {
    ...(supplied.mcpServer
      ? { origin: supplied.mcpServer === 'external' ? 'external-mcp' : 'session' }
      : {}),
    ...(computer ? { requestedVia: computer.hostId } : {}),
    ...(callerContext(supplied).caller?.kind === 'person'
      ? { person: supplied.userId !== undefined ? { userId: supplied.userId } : {} }
      : {}),
  };
}

/** What the tier gate decides one registry call as, after its escalator spoke. */
export interface EscalatedCapabilityCall {
  /** The action to decide, card and audit the call as: the capability, or what it escalated to. */
  action: GatedAction;
  /** The permission that decides it. */
  permission: CallPermission | null;
  /**
   * What the call would change, in words, bound into any approval: the
   * escalator's, else the capability's own `describeApprovalChange`.
   */
  change?: string;
  /**
   * Note how the call got through, for the handler to read back with
   * `escalatedGrantFor(input)`. Notes nothing for a call no escalator decided,
   * or one the gate did not allow.
   */
  note(decision: TierEnforcementDecision): void;
}

/**
 * The surface a registry call came over, as an escalator reads it: the
 * in-session server is the agent's own chat; every other surface is not.
 *
 * @param supplied - What the surface supplied.
 */
function originOf(supplied: CapabilityInvocationContext): ApprovalOrigin {
  return supplied.mcpServer === 'in-session' ? 'session' : 'external-mcp';
}

/**
 * Ask the capability's escalator about one call, when it has one, and describe
 * the change it would make. A trusted caller is a person, whom no agent
 * permission governs, so its call is decided as the capability itself, exactly
 * as before.
 *
 * @param deps - The registry's dependency bag, handed to the escalator.
 * @param capability - The capability being invoked.
 * @param input - The parsed input, the exact object the handler will receive.
 * @param permission - The capability's own permission, resolved for this call.
 * @param supplied - What the surface supplied: the caller and its chat.
 * @returns The action, permission and change to decide the call as.
 */
export async function escalateCall(
  deps: CapabilityDeps,
  capability: CapabilityDefinition,
  input: unknown,
  permission: CallPermission | null,
  supplied: CapabilityInvocationContext
): Promise<EscalatedCapabilityCall> {
  // A call from an agent computer the wire table holds for a card stands one (W12). Its input
  // rule runs first, so the card's words name what the rule tied the call to.
  const wireCall = readWireCall(capability, input, supplied);
  const escalated = await escalateOwnCall(deps, capability, input, permission, supplied);
  return forceWireCard(escalated, supplied, wireCall);
}

/** {@link escalateCall} before the wire table is applied. */
async function escalateOwnCall(
  deps: CapabilityDeps,
  capability: CapabilityDefinition,
  input: unknown,
  permission: CallPermission | null,
  supplied: CapabilityInvocationContext
): Promise<EscalatedCapabilityCall> {
  const { escalate } = capability;
  const describe = async (): Promise<string | undefined> =>
    capability.describeApprovalChange
      ? capability.describeApprovalChange(deps, input, supplied)
      : undefined;
  if (!escalate || supplied.trusted) {
    const change = await describe();
    return {
      action: capability,
      permission,
      ...(change !== undefined ? { change } : {}),
      note: () => undefined,
    };
  }
  const origin = originOf(supplied);
  const context: ToolCallContext = {
    ...(supplied.serverPrincipal?.claims.kind === 'runtime'
      ? { serverPrincipal: supplied.serverPrincipal }
      : {}),
    ...(supplied.identity ? { identity: supplied.identity } : {}),
    origin,
    ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
    ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
  };
  const permissionFor: PermissionForAction = (action) =>
    resolveCallPermission({
      action,
      input,
      ...(supplied.identity ? { identity: supplied.identity } : {}),
      ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
      ...principalTurnOf(supplied.serverPrincipal),
    });
  const escalation = await runToolCallEscalator((call) => escalate(deps, call, permissionFor), {
    action: capability,
    input,
    permission,
    context,
  });
  const change = escalation?.change ?? (await describe());
  return {
    action: escalation?.action ?? capability,
    permission: escalation ? escalation.permission : permission,
    ...(change !== undefined ? { change } : {}),
    note: (decision) => noteEscalatedGrant(input, escalation, decision, origin),
  };
}
