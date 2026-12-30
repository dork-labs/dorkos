/**
 * The column change that ends a card's stored request text.
 *
 * @module lib/approvals/cleared-request-text
 */
import { approvals, sql } from '@dorkos/db';

/**
 * What every write that answers or ends a card sets beside its own columns: the
 * stored text goes, except a Marketplace card's list. `request_text` stays, so
 * a granted token can still be spent.
 */
export const CLEARED_REQUEST_TEXT = {
  fullDetail: sql<
    string | null
  >`CASE WHEN ${approvals.marketplaceSummary} IS NULL THEN NULL ELSE ${approvals.fullDetail} END`,
};
