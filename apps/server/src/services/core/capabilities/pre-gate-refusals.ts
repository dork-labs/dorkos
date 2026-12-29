/**
 * Refusals that run BEFORE the permission gate (DOR-4060): a call no level, no
 * card and no saved "Always allow" may let through answers here, at once, with
 * nothing to approve.
 *
 * The protected-files rule is the first: an agent never starts a chat in
 * DorkOS's data folder or the home folder, and no DorkOS tool opens, reads or
 * copies a protected file, or one with more than one hard link. A card in front
 * of those would only ask a person to approve a leak, so the check runs ahead of
 * the card rather than behind it. That half is the computer's own, since the
 * files are on its disk: `@dorkos/shared/early-file-checks` holds its fixed list.
 *
 * The space's own checks are registered here, each by the domain whose code
 * knows how its arguments name a thing, so this module imports no domain and the
 * two gates (`registry.invoke` and the hand-registered tool gate) ask one
 * function. The handlers still ask the same rules themselves: this is the early
 * answer, not the only one.
 *
 * @module services/core/capabilities/pre-gate-refusals
 */
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import { earlyFileRefusal, type EarlyFileCaller } from '@dorkos/shared/early-file-checks';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import type { TierDeniedPayload } from '@dorkos/shared/tools-port';
import type { CapabilityInvocationContext } from './context/invocation-context.js';

/** What a pre-gate check knows about the call, all of it from the surface, never the arguments. */
export type PreGateCaller = EarlyFileCaller;

/**
 * One tool's early check. Returns the sentence to refuse with, or `null` to let
 * the call reach the gate. It must not throw; a check that cannot decide lets the
 * call through to the handler, which asks the same rule again.
 */
export type PreGateCheck = (input: unknown, caller: PreGateCaller) => string | null;

const checks = new Map<string, PreGateCheck>();

/**
 * Register the early check for one capability id or hand-registered tool name.
 * A second registration for the same id replaces the first (a module reload).
 *
 * @param id - The capability id (`ui.control`) or MCP tool name (`session_start`).
 * @param check - The check.
 */
export function registerPreGateRefusal(id: string, check: PreGateCheck): void {
  checks.set(id, check);
}

/**
 * The sentence an early check refuses with, or `null`. For a hook that answers
 * before the runtime's own card, as Claude Code's `PreToolUse` does.
 *
 * @param id - The capability id or MCP tool name.
 * @param input - The arguments.
 * @param caller - Who is calling.
 */
export function preGateMessage(id: string, input: unknown, caller: PreGateCaller): string | null {
  let refused: string | null = null;
  try {
    refused = checks.get(id)?.(input, caller) ?? null;
  } catch {
    // The handler asks the same rule again.
  }
  // The space's check runs first: a room post's notes what the marked-turn hold reads, and it
  // must be there even when the file check below refuses.
  return refused ?? earlyFileRefusal(id, input, caller);
}

/**
 * Decides, from a call's arguments and who made it, whether a marked turn's call of one action
 * asks a person, and under which area; `undefined` lets it run as it would.
 */
export type MarkedHoldByInput = (
  input: unknown,
  caller: PreGateCaller
) => PermissionAreaId | undefined;

const holdsByInput = new Map<string, { area: PermissionAreaId; decide: MarkedHoldByInput }>();

/**
 * Register a hold a marked turn gets on one action only for some arguments, such as a room post
 * into a room with anyone outside the team in it. The domain that can read the arguments
 * registers it, as with the refusals above; the permission gate asks it for a marked turn
 * (`markedTurnCardArea` for an action with no area, `markedTurnAsksInArea` for one with an area),
 * and at Full for a call that reaches outside the team. The wire table asks it too, whatever the
 * marks, for a call from a computer someone else linked (`wire/wire-table.ts`). A second registration for the same id
 * replaces the first.
 *
 * @param id - The capability id.
 * @param area - The area the card is filed under when the check cannot decide.
 * @param decide - The check; a throw holds the call under `area`.
 */
export function registerMarkedHoldByInput(
  id: string,
  area: PermissionAreaId,
  decide: MarkedHoldByInput
): void {
  holdsByInput.set(id, { area, decide });
}

/** The actions a marked turn may be held on by their arguments ({@link registerMarkedHoldByInput}). */
export function actionsHeldByInput(): string[] {
  return [...holdsByInput.keys()];
}

/**
 * Whether an action has a hold that reads its arguments, registered with
 * {@link registerMarkedHoldByInput}.
 *
 * @param id - The capability id.
 */
export function hasMarkedHoldByInput(id: string): boolean {
  return holdsByInput.has(id);
}

/**
 * The area a marked turn's call asks under by its arguments, or `undefined` when none holds it.
 * A check that throws holds the call: an error never lifts the mark.
 *
 * @param id - The capability id.
 * @param call - The arguments, and the session and agent the surface verified.
 */
export function markedHoldByInput(
  id: string,
  call: { input?: unknown; sessionId?: string; identity?: { agentPath: string } }
): PermissionAreaId | undefined {
  const hold = holdsByInput.get(id);
  if (!hold) return undefined;
  try {
    return hold.decide(call.input, {
      ...(call.sessionId !== undefined ? { sessionId: call.sessionId } : {}),
      ...(call.identity ? { agentPath: call.identity.agentPath } : {}),
    });
  } catch {
    return hold.area;
  }
}

/**
 * The refusal for this call, as a denial nobody can approve past, or `null`.
 *
 * @param action - The action about to be gated.
 * @param input - Its arguments.
 * @param caller - Who is calling, from the surface.
 */
export function preGateRefusal(
  action: { readonly id: string; readonly title: string; readonly tier: CapabilityTier },
  input: unknown,
  caller: PreGateCaller
): TierDeniedPayload | null {
  const message = preGateMessage(action.id, input, caller);
  if (message === null) return null;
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
 * {@link preGateRefusal} for a call through the capability registry, its caller read from what the
 * surface passed.
 *
 * @param action - The action about to be gated.
 * @param input - Its arguments.
 * @param context - The call's context, as the surface passed it.
 */
export function preGateRefusalOf(
  action: Parameters<typeof preGateRefusal>[0],
  input: unknown,
  context: CapabilityInvocationContext
): TierDeniedPayload | null {
  return preGateRefusal(action, input, {
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    ...(context.cwd ? { cwd: context.cwd } : {}),
    ...(context.identity ? { agentPath: context.identity.agentPath } : {}),
  });
}
