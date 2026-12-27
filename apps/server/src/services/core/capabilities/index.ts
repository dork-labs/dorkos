/**
 * The Capability Registry spine: one typed declaration per capability, folded
 * into an immutable runtime registry every agent-facing surface is generated
 * from (spec `capability-registry`, task 2.1).
 *
 * @module services/core/capabilities
 */
export {
  defineCapability,
  type CapabilityDefinition,
  type CapabilityDeps,
  type CapabilityDomain,
  type CapabilityNetworkMode,
} from './capability-definition.js';
export {
  capabilityListFilter,
  composeRegistry,
  memberListFilter,
  serializeCapability,
  computeCatalogVersion,
  type CapabilityRegistry,
  type ContributeResult,
  type CapabilityHandlerContext,
  type CapabilityInvocationContext,
  type CapabilityInvocationObserver,
  type CapabilityPreflightResult,
} from './registry.js';
export {
  spaceInCall,
  SPACE_NOT_FOUND,
  type CapabilityRequestFacts,
} from './context/request-facts.js';
export {
  listShows,
  viewOfCatalog,
  type CapabilityCallerFacts,
  type MemberListFilter,
} from './context/member-list-filter.js';
export {
  ConfirmFirstRequired,
  personConfirmed,
  personConfirmedHash,
  type CapabilityConfirmFirst,
  type ConfirmFirstBar,
  type ConfirmFirstOwnerWording,
  type ConfirmFirstSheet,
} from './declarations/confirm-first.js';
export {
  StepUpRequired,
  type CapabilityStepUpHold,
  type HoldCall,
  type StepUpStatement,
} from './declarations/step-up-hold.js';
export {
  isPersonCaller,
  isTrustedCaller,
  personIsBehind,
  personCaller,
  trustedCaller,
  type PersonCaller,
  type TrustedCaller,
} from './trusted-caller.js';
// What a running extension hands `registry.contribute` (DOR-2685). The builder
// and its constants stay off the barrel: only the registry builds definitions.
export type { ExtensionContribution, ExtensionToolSpec } from './extension-contribution.js';
export {
  // `resolveCallPermission` is exported for the tool-list builders, which hide a
  // Blocked action from the agent; the gate itself reads it inside its callers.
  canRaiseApproval,
  initPermissionGate,
  permissionAreaLabel,
  REQUEST_PERMISSION_TOOL,
  permissionGateSources,
  resetPermissionGate,
  resolveCallPermission,
  type CallPermission,
  type PermissionGateSources,
  type PermissionListedAction,
} from './permission-enforcement.js';
export {
  // `enforceCapabilityTier` is deliberately NOT re-exported: the gate is reached
  // through `registry.invoke`, or through `authorizeCapability` by the one kind of
  // caller that owns its own effect (DOR-467).
  authorizeCapability,
  CapabilityGateRefusal,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  splitApprovalToken,
  describeGatedAttempt,
  APPROVAL_TOKEN_ARGUMENT,
  APPROVAL_TOKEN_HEADER,
  type ApprovalRequiredPayload,
  type ApprovalRequiredReason,
  type ApprovalRetryChannel,
  type AutoApprovedAttempt,
  type CapabilityTierGateOptions,
  type GrantedApproval,
  type TierEnforcementAttempt,
  type AuthorizeDecision,
  type TierEnforcementDecision,
  type TierEnforcementRequest,
} from './tier-enforcement.js';
export type { TierDeniedPayload } from '@dorkos/shared/tools-port';
export { readOnlyCarveOutToolNames } from './mcp-projection.js';
export { movedToolOf } from './declarations/gate-action.js';
// The in-session hold seam. On the barrel because BOTH halves of the tool
// surface now compose it — the registry projection here, and the hand-registered
// gate next door (DOR-1930) — so it is no longer private to this directory.
// `CAPABILITY_APPROVAL_HOLD_CAP_MS` lives in `@dorkos/shared/constants`, where both
// sides read it (C11).
export {
  approvalNoLongerValid,
  awaitCapabilityApproval,
  CapabilityHoldUnbound,
  type ApprovalNoLongerValidPayload,
  type CapabilityApprovalHold,
} from './capability-approval-hold.js';
export { abortSignalOf } from './abort-signal.js';
export { registerCapabilitiesInOpenApi } from './openapi-projection.js';
export {
  CapabilityImageResult,
  CapabilityToolError,
  unwrapMcpEnvelope,
  type McpTextEnvelope,
} from './mcp-envelope.js';
