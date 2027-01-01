/**
 * How a high-risk connected-app call is held when the owner's connected-app rows decide it
 * (`core/prompts/app-row-decision.ts`), asked before the ordinary cancel window.
 *
 * A saved Blocked or Ask skips every wait and goes to the gate, which refuses or asks. An Allowed
 * waits 60 seconds while the owner's wait is on, at any level, and is decided again from nothing
 * when the time is up: the saved choice, the agent, the turn, the whole chat and the network.
 *
 * @module services/connectors/execution/app-rows/app-row-window
 */
import path from 'node:path';
import type {
  CapabilityInvocationContext,
  CapabilityPreflightResult,
} from '../../../core/capabilities/registry.js';
import { isServerPrincipal, principalTurnOf } from '../../principal/server-principal.js';
import type { DestructiveHoldService } from '../destructive-hold.js';
import {
  appRowDecision,
  connectorGateFacts,
  permissionGateSources,
  startWindow,
  takeHandedOnRowCall,
  type CancelWindowHold,
} from '../destructive-hold-window.js';

/** What the rows decide for one call. */
type AppRowDecision = Awaited<ReturnType<typeof appRowDecision>>;

/** The rows' answer for a high-risk call: today's window, the gate, or this wait. */
export type AppRowWindow = 'today' | 'gate' | CancelWindowHold;

/** The turn a runtime principal names, when the surface verified one. */
function runtimeClaims(context: CapabilityInvocationContext) {
  const principal = context.serverPrincipal;
  return principal && isServerPrincipal(principal) && principal.claims.kind === 'runtime'
    ? principal.claims
    : undefined;
}

/** The call, as the rows read it. */
function callOf(context: CapabilityInvocationContext, preflight: CapabilityPreflightResult) {
  return {
    ...connectorGateFacts(preflight),
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    ...principalTurnOf(context.serverPrincipal),
  };
}

/** What the rows decide for this call, read now. */
function decideNow(
  context: CapabilityInvocationContext,
  preflight: CapabilityPreflightResult,
  fresh: boolean
): Promise<AppRowDecision> {
  return appRowDecision(callOf(context, preflight), permissionGateSources(), fresh);
}

/** What the rows decide when a wait is up. A check that fails lets nothing run. */
async function outcomeAtEnd(
  context: CapabilityInvocationContext,
  preflight: CapabilityPreflightResult
): Promise<AppRowDecision['outcome']> {
  try {
    return (await decideNow(context, preflight, true)).outcome;
  } catch {
    return 'unreadable';
  }
}

/**
 * Whether a call the ordinary window held may still run as far as the rows go: the owner has not
 * set one to Blocked or Ask meanwhile.
 *
 * @param context - The invocation context the surface supplied.
 * @param preflight - The connector preflight's result for this call.
 */
export async function rowsLetItRun(
  context: CapabilityInvocationContext,
  preflight: CapabilityPreflightResult
): Promise<boolean> {
  const outcome = await outcomeAtEnd(context, preflight);
  return outcome === 'today' || outcome === 'allowed';
}

/**
 * The wait a high-risk call takes from the connected-app rows.
 *
 * @param holds - The server's hold service; absent, an Allowed that must wait keeps its card.
 * @param context - The invocation context the surface supplied.
 * @param preflight - The connector preflight's result for this call.
 * @returns `today` when the rows decide nothing, `gate` when the permission gate is to answer, or
 *   the wait to run.
 */
export async function appRowWindowFor(
  holds: DestructiveHoldService | undefined,
  context: CapabilityInvocationContext,
  preflight: CapabilityPreflightResult
): Promise<AppRowWindow> {
  // The person at the app: no agent permission governs them.
  if (context.trusted) return 'today';
  const decision = await decideNow(context, preflight, false);
  if (decision.outcome === 'today') return 'today';
  const claims = runtimeClaims(context);
  if (decision.outcome !== 'allowed' || !decision.waits || !holds || !claims) return 'gate';
  const requester = {
    agentPath: claims.agentPath,
    agentId: claims.agentId,
    name: decision.agent.displayName || path.basename(claims.agentPath),
    sessionId: claims.canonicalSessionId,
  };
  const wait = await startWindow(holds, context, preflight, requester, async () => {
    return (await outcomeAtEnd(context, preflight)) === 'allowed';
  });
  if (!wait) return 'gate';
  // Decided here, so it never reaches the gate that would take it off.
  takeHandedOnRowCall(callOf(context, preflight));
  return wait;
}
