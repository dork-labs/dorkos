/** Construct a bounded approval row; persistence and publication belong to the service. */
import { createHash, randomBytes } from 'node:crypto';
import { monotonicFactory } from 'ulidx';
import { approvalSubjectPlace, revealHiddenApprovalText } from '@dorkos/shared/approval-schemas';
import type { ApprovalRequestInput } from './approval-request-input.js';
import type { CapabilityDescriptorLookup } from './approval-card.js';
import {
  isWholePackageCard,
  storablePackageRequest,
  storablePackageDetail,
} from './approval-completeness.js';
import { requestTextOf } from './request-text/whole-request.js';
import {
  storableSummary,
  storableReason,
  storableServiceAction,
  storableMarketplaceCard,
} from './approval-storable.js';
import { storableMarkReason } from './model/stored-mark-reason.js';
import { renderRequesterLabel } from './approval-summary.js';
import { approvalExpiresAt } from './passive-approval.js';

/** Size of a one-use approval token, in random bytes. */
export const APPROVAL_TOKEN_BYTES = 16;
const TOKEN_BYTES = APPROVAL_TOKEN_BYTES;
/**
 * Ids that rise in the order rows are made, even within one millisecond, so
 * the pending list's order (`createdAt`, then id) is the order they were asked.
 */
const nextApprovalId = monotonicFactory();
const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** Sweep caller values while retaining the server-only full request for grant checks. */
export function newApprovalRow(
  input: ApprovalRequestInput,
  ttlMs: number,
  describeCapability?: CapabilityDescriptorLookup
) {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  const now = Date.now();
  const descriptor = describeCapability?.(input.capabilityId);
  const row = {
    id: nextApprovalId(now),
    tokenHash: hashToken(token),
    capabilityId: input.capabilityId,
    capabilityTitle:
      input.title && descriptor?.titledPerRequest
        ? storableSummary(input.title)
        : (descriptor?.title ?? input.capabilityId),
    tier: descriptor?.tier ?? ('destructive' as const),
    inputHash: input.inputHash,
    authorityBindingDigest: input.connectorAuthority?.digest ?? null,
    connectorOwnerKind: input.connectorAuthority?.ownerKind ?? null,
    connectorOwnerId: input.connectorAuthority?.ownerId ?? null,
    connectorAgentId: input.connectorAuthority?.agentId ?? null,
    connectorSessionId: input.connectorAuthority?.sessionId ?? null,
    connectorConnectionId: input.connectorAuthority?.connectionId ?? null,
    connectorOperationRevisionId: input.connectorAuthority?.operationRevisionId ?? null,
    summary: storableSummary(input.summary),
    packageRequest: storablePackageRequest(input),
    // Absent for every capability that declares no detail field, which is all
    // but one — `null` rather than `undefined` so the column is written.
    detail: storablePackageDetail(input),
    // Caller-supplied, so capped and swept for secrets exactly like the summary.
    requestedBy: input.requestedBy ? renderRequesterLabel(input.requestedBy) : null,
    // Stored raw and never rendered: an Always allow writes onto the agent this
    // names, so sweeping or shortening it would break the match.
    requestedByPath: input.requestedByPath ?? null,
    // A reference only; the card reads the computer's recorded name when shown.
    requestedViaHostId: input.requestedViaHostId ?? null,
    area: input.area ?? null,
    blockedRequest: input.blockedRequest !== undefined,
    raisesPermissions: input.raisesPermissions === true,
    requestReason: input.blockedRequest ? storableReason(input.blockedRequest.reason) : null,
    // Capped HERE as well as in the resolver, for the reason `storableSummary`
    // gives two lines up: `ApprovalRequestInput` is public API, not private to
    // `resolveApprovalSubject`, and the wire schema caps these at 60 — so a
    // caller passing a longer label would store a row the cockpit's own parse
    // rejects, and a dropped card is worse than a shortened one.
    subjectKind: input.subject?.kind ?? null,
    subjectId: input.subject ? renderRequesterLabel(input.subject.id) : null,
    subjectLabel: input.subject ? renderRequesterLabel(input.subject.label) : null,
    // Display only. Its hidden characters shown as marks and its length capped
    // here as well as in `namedSubject`, for the reason the id and label above
    // are; both steps leave an already-clean folder as it is. The approval binds
    // the real folder in `inputHash`, never this.
    subjectPlace: input.subject?.place
      ? approvalSubjectPlace(revealHiddenApprovalText(input.subject.place), undefined)
      : null,
    otherArguments: input.otherArguments ? storableSummary(input.otherArguments) : null,
    serviceAction: input.serviceAction ? storableServiceAction(input.serviceAction) : null,
    markReason: storableMarkReason(input.markReason),
    // Withheld the moment a caller IS named, so the two can never contradict
    // each other on a card.
    origin: input.requestedBy ? null : (input.origin ?? null),
    state: 'pending' as const,
    denyReason: null,
    declineKind: null,
    retryOf: null,
    createdAt: new Date(now).toISOString(),
    expiresAt: approvalExpiresAt(input.passive === true, now + ttlMs),
    decidedAt: null,
    decidedByUserId: null,
    consumedAt: null,
    // A delivery ADDRESS, not an authority: where to tell the answer to, when
    // the asking surface had a session at all.
    requestingSessionId: input.requestingSession?.sessionId ?? null,
    requestingCwd: input.requestingSession?.cwd ?? null,
    notifiedAt: null,
  };
  // A Marketplace card's list is open plain text (or the call throws); every other card's text is
  // decided in one place, from the row as it will be stored.
  const text = input.marketplace
    ? { ...storableMarketplaceCard(input.marketplace), requestText: 'stored' as const }
    : {
        marketplaceSummary: null,
        ...requestTextOf(input.wholeRequest, input, row, isWholePackageCard(row)),
      };
  input.onNewId?.(row.id);
  return { row: { ...row, ...text }, token };
}
