/**
 * The request text kept behind a card, read as the card is drawn.
 *
 * @module features/approvals/model/use-request-text
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RequestField } from '@dorkos/shared/approval-request';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { STILL_FOR_MS, useTransport } from '@/layers/shared/model';

/** The longest a card keeps its answers back for the text, before it shows them without a yes. */
const LONGEST_WAIT_MS = 1_000;

/** The request text behind one card. */
export type RequestText =
  /** The card reads nothing more: its own text is the request, or it can't be allowed. */
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'failed'; retry: () => void; retrying: boolean }
  | { state: 'ready'; fields: readonly RequestField[] };

/** Whether a yes may be given with what the card shows. */
function canAnswerYes(text: RequestText): boolean {
  return text.state === 'none' || text.state === 'ready';
}

/** The query key of the text behind a card. */
export const approvalFullDetailKey = (approvalId: string) =>
  ['approvals', 'full-detail', approvalId] as const;

/** Whether this card draws the text itself. A Marketplace card opens its list in a sheet. */
function drawsText(approval: PendingApproval): boolean {
  return (
    approval.requestText === 'stored' &&
    approval.marketplaceSummary === undefined &&
    approval.detailWithheld !== true &&
    approval.capabilityId !== 'harness.project_hooks' &&
    !(approval.cannotAllow && approval.packageLabel !== undefined)
  );
}

/**
 * Read the request text behind a card.
 *
 * @param approval - The approval, as the card draws it.
 * @returns The text, and whether the card can show its answers: the text is in,
 *   it isn't coming, or a second has passed.
 */
export function useRequestText(approval: PendingApproval): { text: RequestText; ready: boolean } {
  const transport = useTransport();
  const enabled = drawsText(approval);
  const query = useQuery({
    queryKey: approvalFullDetailKey(approval.approvalId),
    queryFn: () => transport.getApprovalFullDetail(approval.approvalId),
    enabled,
    staleTime: Infinity,
    retry: false,
  });
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setWaited(true), LONGEST_WAIT_MS);
    return () => clearTimeout(timer);
  }, [enabled]);

  const text = ((): RequestText => {
    if (!enabled) return { state: 'none' };
    if (query.data?.kind === 'fields' && query.data.fields.length > 0) {
      return { state: 'ready', fields: query.data.fields };
    }
    // An answer with no request in it is one the card can't show.
    if (query.isError || query.data) {
      return {
        state: 'failed',
        retry: () => void query.refetch(),
        retrying: query.isFetching,
      };
    }
    return { state: 'loading' };
  })();
  return { text, ready: text.state !== 'loading' || waited };
}

/**
 * Whether a yes may be given now. Text that lands on a card already showing its
 * answers moves them, so a yes stays off until they have been still for
 * {@link STILL_FOR_MS}, by tap and by key alike.
 *
 * @param text - The text behind the card.
 * @param shown - Whether the card shows its answers yet.
 */
export function useYesReady(text: RequestText, shown: boolean): boolean {
  const can = canAnswerYes(text);
  const [held, setHeld] = useState(false);
  // Set while drawing, so text landing right as the answers show is held too.
  if (shown && !can && !held) setHeld(true);
  useEffect(() => {
    if (!can || !held) return;
    const timer = setTimeout(() => setHeld(false), STILL_FOR_MS);
    return () => clearTimeout(timer);
  }, [can, held]);
  return can && !held;
}
