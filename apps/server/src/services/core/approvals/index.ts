/**
 * The approval primitive — one mechanism for "ask the person first"
 * (spec `agent-trust` §3.3).
 *
 * There is no module-level singleton here: every consumer (the marketplace
 * confirmation provider, the approvals router, and tier enforcement next) takes
 * the service by injection from the one instance `index.ts` builds at boot.
 *
 * The barrel carries what consumers actually import. The service's own result and
 * option types are reachable from `./approval-service.js` and get re-exported
 * here when something outside this directory names them.
 *
 * @module services/core/approvals
 */
export {
  ApprovalService,
  APPROVAL_TTL_MS,
  BLOCKED_REQUEST_DENY_COOLDOWN_MS,
  isAlwaysOffered,
  type ApprovalAnswerScope,
  type BlockedRequestLimit,
  resolveApprovalTtlMs,
  MIN_APPROVAL_TTL_MS,
  type ApprovalConsumeResult,
  type ApprovalDecisionFailure,
  type ApprovalDecisionOutcome,
  type AwaitDecisionOptions,
  type ApprovalTicket,
  type ApprovalBinding,
  type ApprovalConnectorAuthority,
  type ApprovalRequestInput,
  type ApprovalRequestingSession,
  type ApprovalVerdictDelivery,
} from './approval-service.js';
export { startApprovalVerdictDelivery } from './approval-verdict-delivery.js';
export {
  runApprovalExpiryTick,
  startApprovalExpirySweep,
  type ApprovalExpiryTickResult,
} from './approval-expiry-sweep.js';
export { approvalStillOpen } from './retirement/verdict.js';
export { noteConfigPatchCard } from './model/front-door-cards.js';
export { withOutsideWordsNote } from './notes/outside-words.js';
export { hashApprovalInput, ApprovalInputNotBindableError } from './approval-input-hash.js';
export {
  quoteSummaryValue,
  readApprovalInputPath,
  redactSecretsInText,
  renderRequesterLabel,
  summaryFields,
  joinSummaryFields,
  summaryFieldsNamingSubject,
  REDACTED_SUMMARY_VALUE,
  extensionSourcePhrase,
} from './approval-summary.js';
export {
  resolveDecisionAuthority,
  type DecisionAuthorityRequest,
  type DecisionAuthorityResult,
  type LoginEnabledLookup,
} from './decision-authority.js';
export {
  initApprovalSubjectResolvers,
  resetApprovalSubjectResolvers,
  describeRemainingArguments,
  subjectDisplayFields,
  type ApprovalSubjectDeclaration,
  type SubjectBearingAction,
  type SubjectBinding,
  type ApprovalSubjectResolver,
  type ApprovalSubjectResolvers,
} from './approval-subject.js';
export { argumentsOf, writtenWhole, type WholeRequest } from './request-text/whole-request.js';
