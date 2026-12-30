/**
 * Making caller-supplied approval text safe to store: swept for anything
 * token-shaped, then shortened to what the card's wire schema parses.
 *
 * Kept apart from `approval-service.ts` so the service holds the approval
 * lifecycle and this module holds the storage rules every text field passes.
 *
 * @module services/core/approvals/approval-storable
 */
import { z } from 'zod';
import { approvals, eq, type Db } from '@dorkos/db';
import {
  APPROVAL_FULL_DETAIL_MAX_LENGTH,
  APPROVAL_REQUEST_REASON_MAX_LENGTH,
  ApprovalRequestFieldSchema,
  ApprovalServiceActionSchema,
  inertRecipientText,
  MarketplaceApprovalSummarySchema,
  type ApprovalFullDetailResponse,
  type ApprovalServiceAction,
  type MarketplaceApprovalSummary,
} from '@dorkos/shared/approval-schemas';
import {
  clampForStorage,
  redactSecretsInText,
  storableDetail,
  storableSummary,
} from '@dorkos/shared/approval-text';

// The summary and detail rules a card shares with the computer side's checks
// (spec `computer-side-starts-alone` §5.7) live in `@dorkos/shared/approval-text`.
export { clampForStorage, storableDetail, storableSummary };

/**
 * Make a blocked request's reason safe to store: the agent's own words, swept
 * for secrets and capped at the bound the card's schema parses.
 *
 * @param reason - The reason the agent gave.
 * @returns The swept, capped value to store.
 */
export function storableReason(reason: string): string {
  return clampForStorage(redactSecretsInText(reason), APPROVAL_REQUEST_REASON_MAX_LENGTH);
}

/**
 * Make a connected-app action safe to store: every string swept for secrets
 * again, then checked against the wire schema.
 *
 * The builder already sweeps and caps, but `ApprovalRequestInput` is public API
 * and this JSON is broadcast and agent-readable exactly like the summary, so
 * the store does not take a producer's word for it. A value that does not
 * parse is not stored, and the card falls back to the summary sentence.
 *
 * @param described - The described action.
 * @returns The JSON to store, or null.
 */
export function storableServiceAction(
  described: ApprovalServiceAction & { wholeNames?: unknown }
): string | null {
  // Names its builder shortened go with the request text, never with the card.
  const { wholeNames: _wholeNames, ...action } = described;
  // Made inert again here, whatever the producer did (DOR-4592). A recipient this
  // pass shortens counts as well, so the stored card stays decline-only for it.
  const recipients = action.recipients?.map((recipient) => ({
    label: redactSecretsInText(recipient.label),
    ...inertRecipientText(redactSecretsInText(recipient.address)),
  }));
  const shortened =
    (action.recipientsShortened ?? 0) + (recipients ?? []).filter((r) => r.shortened).length;
  const swept = {
    ...action,
    serviceName: redactSecretsInText(action.serviceName),
    accountLabel: redactSecretsInText(action.accountLabel),
    actionName: redactSecretsInText(action.actionName),
    ...(recipients
      ? { recipients: recipients.map(({ label, text }) => ({ label, address: text })) }
      : {}),
    ...(shortened > 0 ? { recipientsShortened: shortened } : {}),
    details: action.details.map((detail) => ({
      label: redactSecretsInText(detail.label),
      value: redactSecretsInText(detail.value),
    })),
    ...(action.everything
      ? {
          everything: action.everything.map((line) => ({
            ...line,
            label: redactSecretsInText(line.label),
            value: redactSecretsInText(line.value),
          })),
        }
      : {}),
  };
  const parsed = ApprovalServiceActionSchema.safeParse(swept);
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

/** The one capability a person's own, card-free yes may record (DOR-2665). */
export const OWN_ANSWER_CAPABILITY = 'ui.approve_doc_route';

/**
 * Pass through a person's own answer only for {@link OWN_ANSWER_CAPABILITY}, so a
 * second caller can't use `recordOwnAnswer` to mint a quiet yes for anything else.
 *
 * @param input - The approval request being recorded as already granted.
 * @returns The same input, unchanged.
 */
export function ownAnswerInput<T extends { capabilityId: string }>(input: T): T {
  if (input.capabilityId !== OWN_ANSWER_CAPABILITY)
    throw new Error(`Only ${OWN_ANSWER_CAPABILITY} records a person's own answer.`);
  return input;
}

/**
 * The word a card kept for `network-open` before DOR-5598. Only a stored card
 * may say it: without it here, a card still waiting would lose its details.
 */
const KEPT_CARD_BEFORE_5598 = 'wifi-open';

/**
 * Parse a stored connected-app action, reading a card kept under the word
 * before DOR-5598 as `network-open`. Every reader of the column goes through
 * this, so a card stored before the update reads the same everywhere.
 *
 * @param stored - The column's JSON.
 * @returns The action, or `undefined` when it does not parse as one.
 * @throws SyntaxError when the column is not JSON.
 */
export function parseStoredServiceAction(stored: string): ApprovalServiceAction | undefined {
  const action = JSON.parse(stored) as { keptCardBecause?: unknown } | null;
  if (action?.keptCardBecause === KEPT_CARD_BEFORE_5598) action.keptCardBecause = 'network-open';
  const parsed = ApprovalServiceActionSchema.safeParse(action);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Read a stored connected-app action back, or nothing when the row has none or
 * it no longer parses — a card without it still has its summary.
 *
 * @param stored - The column's JSON.
 */
function storedServiceAction(stored: string | null): ApprovalServiceAction | undefined {
  if (stored === null) return undefined;
  try {
    return parseStoredServiceAction(stored);
  } catch {
    return undefined;
  }
}

/**
 * The stored connected-app action as a spreadable field, or nothing.
 *
 * @param stored - The column's JSON.
 */
export function withServiceAction(stored: string | null): {
  serviceAction?: ApprovalServiceAction;
} {
  const serviceAction = storedServiceAction(stored);
  return serviceAction ? { serviceAction } : {};
}

/**
 * What a Marketplace card too long for `detail` carries instead (DOR-3070):
 * the summary the card renders, and the full list behind its link.
 */
export interface MarketplaceCardInput {
  /** The sorted rows the card shows. */
  summary: MarketplaceApprovalSummary;
  /** Everything the approval is about, written out whole. */
  fullDetail: string;
}

/**
 * Thrown when a Marketplace card was asked for but cannot be stored whole
 * (DOR-3070): its summary does not parse, or its full list is too long. The
 * row is never raised, because the card's `detail` is cut and nothing would
 * be behind its link, so a yes would cover rows nobody was shown.
 */
export class MarketplaceCardNotStorableError extends Error {
  constructor() {
    super('This Marketplace card cannot be stored whole, so it was not raised.');
    this.name = 'MarketplaceCardNotStorableError';
  }
}

/**
 * A Marketplace card as its two columns, checked against the wire schema and
 * never shortened. Both are kept as written: this is the package's own text,
 * and commit ids and digests are common in it. The card's `detail` is swept
 * like any other.
 *
 * @param card - The summary and full list.
 * @returns The two columns, or `null` when the card cannot be stored whole.
 */
export function wholeMarketplaceCard(
  card: MarketplaceCardInput
): { marketplaceSummary: string; fullDetail: string } | null {
  if (card.fullDetail.length > APPROVAL_FULL_DETAIL_MAX_LENGTH) return null;
  const parsed = MarketplaceApprovalSummarySchema.safeParse(card.summary);
  if (!parsed.success) return null;
  return { marketplaceSummary: JSON.stringify(parsed.data), fullDetail: card.fullDetail };
}

/**
 * Make a Marketplace card safe to store (see {@link wholeMarketplaceCard}).
 *
 * Fails CLOSED for every caller of `ApprovalService.request`: a card that was
 * asked for and cannot be stored whole throws, so no approvable row exists
 * with a cut detail and nothing behind its link.
 *
 * @param card - The summary and full list, or nothing.
 * @returns The two columns to store, both null when there is no card.
 * @throws {MarketplaceCardNotStorableError} When a card was passed and cannot
 *   be stored whole.
 */
export function storableMarketplaceCard(card: MarketplaceCardInput | undefined): {
  marketplaceSummary: string | null;
  fullDetail: string | null;
} {
  if (!card) return { marketplaceSummary: null, fullDetail: null };
  const stored = wholeMarketplaceCard(card);
  if (!stored) throw new MarketplaceCardNotStorableError();
  return stored;
}

/**
 * The stored Marketplace summary as a spreadable field, or nothing when the
 * row has none or it no longer parses.
 *
 * @param stored - The column's JSON.
 */
export function withMarketplaceSummary(stored: string | null): {
  marketplaceSummary?: MarketplaceApprovalSummary;
} {
  if (stored === null) return {};
  try {
    const parsed = MarketplaceApprovalSummarySchema.safeParse(JSON.parse(stored));
    return parsed.success ? { marketplaceSummary: parsed.data } : {};
  } catch {
    return {};
  }
}

/** The columns the request-text read answers from. */
type RequestTextRow = {
  state: string;
  consumedAt: string | null;
  expiresAt: string;
  marketplaceSummary: string | null;
  fullDetail: string | null;
};

/** The parts of a stored request; anything else in the column reads as none. */
const storedFields = z.array(ApprovalRequestFieldSchema).min(1);

/**
 * The text behind a card, only while the card is still answerable: a decided,
 * spent or expired card has nothing left for a person to read before answering.
 *
 * A Marketplace card's list is open like the card. Any other card's request is
 * the person's, so it is answered to their own read alone.
 */
function readableRequestText(
  row: RequestTextRow | undefined,
  personReads: boolean,
  now: number
): ApprovalFullDetailResponse | undefined {
  if (!row || row.fullDetail === null || row.state !== 'pending' || row.consumedAt)
    return undefined;
  if (Date.parse(row.expiresAt) <= now) return undefined;
  if (row.marketplaceSummary !== null) return { kind: 'text', text: row.fullDetail };
  if (!personReads) return undefined;
  const parsed = storedFields.safeParse(JSON.parse(row.fullDetail));
  return parsed.success ? { kind: 'fields', fields: parsed.data } : undefined;
}

/**
 * The request text behind a pending card, or nothing when the card has none,
 * can no longer be answered, or is not this reader's to read.
 *
 * @param db - The DorkOS database.
 * @param approvalId - ULID of the approval.
 * @param personReads - Whether this is the person's own read, the rule a card's
 *   people-only detail follows. Decides nothing about a Marketplace card.
 */
export function readFullDetail(
  db: Db,
  approvalId: string,
  personReads: boolean
): ApprovalFullDetailResponse | undefined {
  const row = db.select().from(approvals).where(eq(approvals.id, approvalId)).get();
  return readableRequestText(row, personReads, Date.now());
}
