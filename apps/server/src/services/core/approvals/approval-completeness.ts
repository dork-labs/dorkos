/** Rebuild package cards from their full request before accepting a yes. */
import { z } from 'zod';
import {
  APPROVAL_DETAIL_MAX_LENGTH,
  APPROVAL_DETAIL_STORED_MAX_LENGTH,
  APPROVAL_FULL_DETAIL_MAX_LENGTH,
} from '@dorkos/shared/approval-schemas';
import type { ApprovalRow } from './approval-card.js';
import type { ApprovalRequestInput } from './approval-request-input.js';
import {
  clampForStorage,
  parseStoredServiceAction,
  storableSummary,
  storableDetail,
} from './approval-storable.js';
import { redactSecretsInText, quoteSummaryValue } from './approval-summary.js';
import {
  HOOK_CARD_PRESENTATION,
  describeHookProjection,
  hasHiddenCardCharacters,
  hookCardIsComplete,
  hookRequestInputHash,
  hookRequestFamily,
  summariseHookProjection,
} from '../../harness/hook-card.js';

/** The exact explanation shown on a decline-only card. */
export const INCOMPLETE_APPROVAL_MESSAGE =
  "This request can't be shown in full, so it can't be allowed yet.";

const hookRequest = z.object({
  kind: z.literal('hooks'),
  presentation: z.literal(HOOK_CARD_PRESENTATION).optional(),
  request: z.object({
    projectPath: z.string(),
    packageName: z.string(),
    hooks: z.array(
      z.object({ event: z.string(), matcher: z.string().optional(), command: z.string() })
    ),
    scripts: z
      .array(z.tuple([z.string(), z.string()]).readonly())
      .readonly()
      .optional(),
  }),
  options: z.object({ notInstalledByDorkos: z.boolean().optional() }).optional(),
});
const globalRequest = z.object({
  kind: z.literal('global'),
  name: z.string(),
  summary: z.string(),
  detail: z.string(),
});
const packageRequest = z.discriminatedUnion('kind', [hookRequest, globalRequest]);

/** Full decision-bearing input for the two package execution cards. */
export type PackageApprovalRequest = z.infer<typeof packageRequest>;

/** The parts of a request a package card's stored columns are made from. */
type PackageCardInput = Pick<ApprovalRequestInput, 'capabilityId' | 'detail' | 'packageRequest'>;

/** Only the two package execution cards require a full stored request. */
export function requiresCompleteCard(capabilityId: string): boolean {
  return (
    capabilityId === 'harness.project_hooks' ||
    capabilityId === 'marketplace.activate_global_plugin'
  );
}

/** Store the full request only when it fits and contains no secret-shaped text. */
export function storablePackageRequest(input: PackageCardInput): string | null {
  if (!requiresCompleteCard(input.capabilityId) || !input.packageRequest) return null;
  const parsed = packageRequest.safeParse(input.packageRequest);
  if (!parsed.success) return null;
  const full = parsed.data;
  const text = JSON.stringify(full);
  // Script fingerprints are server-computed hashes, not credentials. Keep them
  // whole for reconstruction; sweep every path and caller-controlled value.
  const secretsChecked = JSON.stringify(
    full.kind === 'hooks'
      ? {
          ...full,
          request: { ...full.request, scripts: full.request.scripts?.map(([file]) => file) },
        }
      : full
  );
  // A withheld request can be larger than any card. Never store an unbounded blob
  // or an unswept secret just to let it be declined. Missing data fails closed.
  return text.length <= APPROVAL_FULL_DETAIL_MAX_LENGTH &&
    redactSecretsInText(secretsChecked) === secretsChecked
    ? text
    : null;
}

/**
 * Whether a send's stored card leaves a recipient out of sight: past the
 * card's limit, or too long to show whole (DOR-4592, Security). Read from the
 * counts the server stored, never inferred from ellipses. A stored action that
 * no longer parses can't show its recipients either.
 */
function hidesARecipient(serviceAction: string | null | undefined): boolean {
  if (!serviceAction) return false;
  const parsed = parseStoredServiceAction(serviceAction);
  if (!parsed) return true;
  return parsed.recipientsCut !== undefined || parsed.recipientsShortened !== undefined;
}

/** What a package card is rebuilt and checked from. */
type PackageCardRow = Pick<
  ApprovalRow,
  'capabilityId' | 'inputHash' | 'packageRequest' | 'summary' | 'detail'
>;

/**
 * Whether a card can only be declined: a send hides a recipient, the request
 * text is not on the card or stored behind it, or a package card can't be
 * rebuilt whole. Read at every card, grant and token retry.
 *
 * @param row - The stored row.
 */
export function cannotAllowCard(
  row: PackageCardRow & Pick<ApprovalRow, 'serviceAction' | 'requestText'>
): boolean {
  try {
    if (hidesARecipient(row.serviceAction)) return true;
  } catch {
    return true;
  }
  // Too long, missing, never recorded, or a word this build doesn't know.
  if (row.requestText !== 'on-card' && row.requestText !== 'stored') return true;
  return requiresCompleteCard(row.capabilityId) && !isWholePackageCard(row);
}

/**
 * What a no on a card says: `refused` when the person could have allowed it,
 * `incomplete` when they could only decline. Kept for package execution cards
 * alone, whose no is a lasting answer.
 *
 * @param row - The stored row being declined.
 */
export function declineKindOf(
  row: Parameters<typeof cannotAllowCard>[0]
): 'incomplete' | 'refused' | null {
  if (!requiresCompleteCard(row.capabilityId)) return null;
  return cannotAllowCard(row) ? 'incomplete' : 'refused';
}

/**
 * Whether a package execution card shows its whole request, rebuilt from the
 * full input; never inferred from ellipses. False for any other card.
 *
 * @param row - The row, stored or about to be.
 */
export function isWholePackageCard(row: PackageCardRow): boolean {
  return requiresCompleteCard(row.capabilityId) && !packageCardHidesSomething(row);
}

/** Whether a package card can't be rebuilt exactly from its full request. */
function packageCardHidesSomething(row: PackageCardRow): boolean {
  try {
    const full = packageRequest.parse(JSON.parse(row.packageRequest ?? 'null'));
    if (full.kind === 'hooks') {
      const summary = summariseHookProjection(full.request, full.options);
      return (
        row.capabilityId !== 'harness.project_hooks' ||
        full.presentation !== HOOK_CARD_PRESENTATION ||
        row.inputHash !==
          (full.options?.notInstalledByDorkos
            ? `${hookRequestFamily(full.request)}.${hookRequestInputHash(full.request)}`
            : hookRequestInputHash(full.request)) ||
        !hookCardIsComplete(full.request) ||
        summary !== row.summary ||
        storableSummary(summary) !== summary ||
        row.detail !== describeHookProjection(full.request) ||
        storablePackageDetail({
          capabilityId: row.capabilityId,
          detail: row.detail ?? undefined,
          packageRequest: full,
        }) !== row.detail
      );
    }
    return (
      row.capabilityId !== 'marketplace.activate_global_plugin' ||
      [full.name, full.summary].some(hasHiddenCardCharacters) ||
      hasHiddenCardCharacters(full.detail.replaceAll('\n', '')) ||
      quoteSummaryValue(full.name) !== JSON.stringify(full.name) ||
      full.summary !== row.summary ||
      storableSummary(full.summary) !== full.summary ||
      full.detail !== row.detail ||
      storableDetail(full.detail) !== full.detail
    );
  } catch {
    return true;
  }
}

/** A whole swept package name for a decline-only title, with a neutral fallback. */
export function incompletePackageLabel(stored: string | null): string {
  try {
    const full = packageRequest.parse(JSON.parse(stored ?? 'null'));
    const name = full.kind === 'hooks' ? full.request.packageName : full.name;
    const swept = quoteSummaryValue(name);
    // Never present a partial package identity as if it were the whole name.
    return name.trim() && !hasHiddenCardCharacters(name) && swept === JSON.stringify(name)
      ? JSON.parse(swept)
      : 'This package';
  } catch {
    return 'This package';
  }
}

/** Preserve server file fingerprints only in an exact, safely rebuilt hook disclosure. */
export function storablePackageDetail(input: PackageCardInput): string | null {
  if (input.detail === undefined) return null;
  const full = input.packageRequest;
  if (
    input.capabilityId === 'harness.project_hooks' &&
    full?.kind === 'hooks' &&
    full.presentation === HOOK_CARD_PRESENTATION &&
    storablePackageRequest(input) !== null &&
    input.detail === describeHookProjection(full.request)
  ) {
    return clampForStorage(input.detail, APPROVAL_DETAIL_MAX_LENGTH);
  }
  // A package card is checked for wholeness against the builders' bound; a
  // capability's own detail field (a setup file, DOR-4266) may run longer.
  return input.packageRequest
    ? storableDetail(input.detail)
    : storableDetail(input.detail, APPROVAL_DETAIL_STORED_MAX_LENGTH);
}

/** Read a saved hook request for a person-only re-ask; never scrape a summary. */
export function storedHookRequest(stored: string | null) {
  try {
    const full = packageRequest.parse(JSON.parse(stored ?? 'null'));
    return full.kind === 'hooks' ? full.request : undefined;
  } catch {
    return undefined;
  }
}
