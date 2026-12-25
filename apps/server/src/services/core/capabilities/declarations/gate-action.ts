/**
 * Gate a capability by the id its hand-registered tool had (C9a, on Security's
 * terms of 2026-11-27): `CapabilityDefinition.gateActionId`.
 *
 * The tasks tools moved off the hand gate onto the registry with new dotted
 * ids, but people keep settings, approvals and refusals under the tool names
 * (`dorkos permissions set tasks_delete blocked`, `HUB_OWNED_ACTIONS`). A
 * converted capability declares its old name here, and the registry decides
 * every call as that name, so a stored Blocked still blocks and Ask still asks.
 *
 * Security's four terms, and where each is held:
 *
 * 1. **A closed list.** {@link LEGACY_GATE_ACTION_IDS} is frozen. A capability
 *    may name only an id on it, and only its own MCP tool name, so
 *    `composeRegistry` (through {@link assertGateActionId}) refuses an id off
 *    the list, and two capabilities cannot share one: they would share a tool
 *    name, which compose already refuses.
 * 2. **One lookup.** `registry.invoke` reads {@link gateViewOf} once, and every
 *    consumer downstream (the stored permissions, `HUB_OWNED_ACTIONS`, the
 *    pre-gate refusals, the escalators and their cards, the approval and its
 *    card, the outside-words marks, the audit) reads that view's `id`. The
 *    settings rows read the same function.
 * 3. **Bound to both.** {@link approvalBindingInput} puts the capability's own
 *    id in the approval's hash beside the gate id, so an approval minted for
 *    the old hand tool, or for another capability, does not fit.
 * 4. Rows, in `gate-action-id.test.ts` and the tasks tools' tests.
 *
 * @module services/core/capabilities/declarations/gate-action
 */
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import type { ApprovalSubject } from '@dorkos/shared/approval-schemas';
import type { SubjectBinding } from '../../approvals/index.js';
import { callerContext, callerKeyOf } from '../context/caller.js';
import {
  CapabilityToolError,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../capability-definition.js';
import type { CapabilityInvocationContext, CapabilityRegistry } from '../registry.js';

/**
 * The hand tools' names a converted capability may be gated by. Frozen: each C9b group adds its own.
 *
 * @internal Exported for testing.
 */
export const LEGACY_GATE_ACTION_IDS = Object.freeze([
  // C9a: the tasks tools.
  'tasks_list',
  'tasks_create',
  'tasks_update',
  'tasks_delete',
  'tasks_get_run_history',
  // C9b: the core tools.
  'ping',
  'get_server_info',
  'get_session_count',
  'get_agent',
  // C9b: the chat-connection tools.
  'relay_list_adapters',
  'relay_enable_adapter',
  'relay_disable_adapter',
  'relay_reload_adapters',
  // C9b: the trace tools.
  'relay_get_trace',
  'relay_get_metrics',
  // C9b: the agent directory tools.
  'mesh_discover',
  'mesh_register',
  'mesh_list',
  'mesh_deny',
  'mesh_unregister',
  'mesh_status',
  'mesh_inspect',
  'mesh_query_topology',
  // C9b: the account tools and `create_agent`.
  'accounts_usage',
  'accounts_probe',
  'create_agent',
  // C9b: the mini app builder tools.
  'get_extension_api',
  'list_extensions',
  'get_extension_errors',
  'create_extension',
  'reload_extensions',
  'test_extension',
  // C9b: the relay messaging and chat route tools.
  'relay_list_endpoints',
  'relay_notify_user',
  'binding_list',
  'binding_create',
  'binding_delete',
  'binding_list_sessions',
  // C9b: `session_start`.
  'session_start',
] as const);

/** One id on {@link LEGACY_GATE_ACTION_IDS}. */
export type LegacyGateActionId = (typeof LEGACY_GATE_ACTION_IDS)[number];

const LEGACY = new Set<string>(LEGACY_GATE_ACTION_IDS);

/**
 * Refuse a `gateActionId` off the frozen list, or one that is not the
 * capability's own MCP tool name (which is what keeps two capabilities from
 * sharing one).
 *
 * @param capability - The capability being composed.
 * @throws When the declaration is not allowed.
 */
export function assertGateActionId(
  capability: Pick<CapabilityDefinition, 'id' | 'gateActionId' | 'surfaces'>
): void {
  const { id, gateActionId } = capability;
  if (gateActionId === undefined) return;
  if (!LEGACY.has(gateActionId)) {
    throw new Error(`Capability registry: "${id}" may not be gated as "${gateActionId}".`);
  }
  if (capability.surfaces.mcp?.toolName !== gateActionId) {
    throw new Error(
      `Capability registry: "${id}" may be gated only by its own MCP tool name, not "${gateActionId}".`
    );
  }
}

/** A capability as the gate sees it: gated by its old id, still bound to its own. */
export type GateView<C extends CapabilityDefinition> = C & { readonly boundCapabilityId?: string };

const views = new WeakMap<CapabilityDefinition, CapabilityDefinition>();

/**
 * The capability as every gate consumer reads it: unchanged, or, when it
 * declares a `gateActionId`, a copy whose `id` is that name and which carries
 * its own id as `boundCapabilityId` for the approval binding.
 *
 * @param capability - The capability, or `undefined` when none is registered.
 */
export function gateViewOf<C extends CapabilityDefinition>(capability: C): GateView<C>;
export function gateViewOf<C extends CapabilityDefinition>(
  capability: C | undefined
): GateView<C> | undefined;
export function gateViewOf<C extends CapabilityDefinition>(
  capability: C | undefined
): GateView<C> | undefined {
  if (!capability?.gateActionId) return capability;
  let view = views.get(capability);
  if (!view) {
    view = Object.freeze({
      ...capability,
      id: capability.gateActionId,
      boundCapabilityId: capability.id,
    }) as CapabilityDefinition;
    views.set(capability, view);
  }
  return view as GateView<C>;
}

/**
 * What an approval's hash covers: the input (and the change it was decided on,
 * and the subject it was decided about when the action names its own), plus
 * the capability's own id when it is gated by an old one.
 *
 * @param action - The action being decided.
 * @param input - The parsed input.
 * @param change - The described change, when there is one.
 * @param subject - What the action's own subject is bound by (its id and real
 *   folder, DOR-5626), when it names one; `undefined` leaves every other hash as it was.
 * @param callerKey - Who may spend it, for a capability with `approvalBindsCaller`;
 *   `undefined` for every other one, whose hash stays as it was.
 */
export function approvalBindingInput(
  action: { readonly boundCapabilityId?: string },
  input: unknown,
  change: string | undefined,
  subject?: unknown,
  callerKey?: string
): unknown {
  const decided = change === undefined ? input : { input, change };
  const about = subject === undefined ? decided : { decided, subject };
  const base = callerKey === undefined ? about : { about, caller: callerKey };
  return action.boundCapabilityId === undefined
    ? base
    : { capability: action.boundCapabilityId, binding: base };
}

/** Who an approval is bound to, for a capability with `approvalBindsCaller`. */
export interface BoundCaller {
  /** The caller key: a yes for one caller does not fit another's retry. */
  readonly key: string;
  /** What the card calls a caller that is not an agent; read only when a card is raised. */
  readonly name: () => string | undefined;
}

/**
 * Who this call's approval is bound to, or `undefined` for a capability that
 * binds none.
 *
 * @param capability - The capability being called.
 * @param supplied - What the door handed over; only its minted caller is read.
 * @param deps - The capability deps, for the caller's name.
 * @throws {CapabilityToolError} `CALLER_UNIDENTIFIED` when it binds its caller and none is named.
 */
export function boundCallerOf(
  capability: CapabilityDefinition,
  supplied: CapabilityInvocationContext,
  deps: CapabilityDeps
): BoundCaller | undefined {
  if (!capability.approvalBindsCaller) return undefined;
  const { caller } = callerContext(supplied);
  if (caller) {
    return {
      key: callerKeyOf(caller),
      name: () =>
        caller.kind === 'agent' ? undefined : capability.approvalRequester?.(deps, caller),
    };
  }
  if (supplied.trusted) return undefined;
  throw new CapabilityToolError({
    code: 'CALLER_UNIDENTIFIED',
    error: 'DorkOS couldn’t tell who sent this.',
  });
}

/**
 * What one call's approval is bound to beside its input, as the gate takes it.
 *
 * @param named - The subject its card names, and what that is bound by.
 * @param boundCaller - Who it is bound to, if anyone.
 */
export function approvalBoundTo(
  named: { readonly subject: ApprovalSubject | undefined; readonly binding?: SubjectBinding },
  boundCaller: BoundCaller | undefined
): { subject?: ApprovalSubject; subjectBinding?: SubjectBinding; boundCaller?: BoundCaller } {
  return {
    ...(named.subject ? { subject: named.subject } : {}),
    ...(named.binding !== undefined ? { subjectBinding: named.binding } : {}),
    ...(boundCaller ? { boundCaller } : {}),
  };
}

/**
 * The capability an action id names: by its own id, or by the old tool name it
 * is gated by. For a reader holding an approval's or a setting's action id,
 * which is the gate id for a moved tool, so `registry.get` alone misses it.
 *
 * @param registry - The composed registry.
 * @param actionId - A capability id, or a moved tool's old name.
 */
export function capabilityByActionId(
  registry: Pick<CapabilityRegistry, 'get' | 'capabilities'>,
  actionId: string
): CapabilityDefinition | undefined {
  return registry.get(actionId) ?? registry.capabilities.find((c) => c.gateActionId === actionId);
}

/**
 * The capability a hand tool became, by that tool's old name: the one gated by
 * it (`gateActionId`, which stands for "was a hand tool"). `undefined` for any
 * other name, a capability's own id included, so a reader that keeps to the
 * hand tools' set stays on it (C9b).
 *
 * @param registry - The composed registry.
 * @param toolName - A bare tool name.
 */
export function movedToolOf(
  registry: Pick<CapabilityRegistry, 'capabilities'>,
  toolName: string
): CapabilityDefinition | undefined {
  return registry.capabilities.find((c) => c.gateActionId === toolName);
}

/**
 * The tier of the capability a hand tool became ({@link movedToolOf}), for the
 * Auto-mode classifier notes, which cover the hand tools and nothing else.
 *
 * @param registry - The composed registry.
 * @param toolName - A bare tool name.
 */
export function movedToolTierOf(
  registry: Pick<CapabilityRegistry, 'capabilities'>,
  toolName: string
): CapabilityTier | undefined {
  return movedToolOf(registry, toolName)?.tier;
}
