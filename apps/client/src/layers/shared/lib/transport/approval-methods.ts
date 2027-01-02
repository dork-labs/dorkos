/**
 * Approvals Transport method factory (spec `agent-trust` §3.3).
 *
 * The cockpit's side of the approval primitive: read what is waiting on a
 * person, then record their decision. Decisions travel by approval id — the
 * requester's token never reaches the client.
 *
 * @module shared/lib/transport/approval-methods
 */
import type {
  DeclinedHookApprovalsResponse,
  ApprovalAnswer,
  ApprovalDecisionResponse,
  ApprovalFullDetailResponse,
  PendingApprovalsResponse,
} from '@dorkos/shared/approval-schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

const PENDING = '/approvals/pending';
const DECLINED = '/approvals/declined-hooks';

/** The query of one page of a full-list read. */
const pageOf = (cursor?: string) => ({ limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) });

/**
 * Create the approval methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createApprovalMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // Both lists come in pages (DOR-4982); every screen shows them whole.
    async listDeclinedHookApprovals(): Promise<DeclinedHookApprovalsResponse> {
      type Page = DeclinedHookApprovalsResponse & { nextCursor: string | null };
      // An observe read with no permission area: it never answers `202 approval_required`.
      const read = async (cursor?: string) =>
        (await api.call('approvals.list_declined_hooks', { query: pageOf(cursor) })) as Page;
      return { approvals: (await readAllPages(read, (page) => page.approvals, DECLINED)).rows };
    },
    async askAgainHookApproval(approvalId: string): Promise<{ ok: true; approvalId: string }> {
      return (await api.call('approvals.ask_again', { path: { id: approvalId } })) as {
        ok: true;
        approvalId: string;
      };
    },
    async listPendingApprovals(): Promise<PendingApprovalsResponse> {
      const read = async (cursor?: string) =>
        (await api.call('approvals.list_pending', {
          query: pageOf(cursor),
        })) as PendingApprovalsResponse & { nextCursor: string | null };
      return { approvals: (await readAllPages(read, (page) => page.approvals, PENDING)).rows };
    },

    async getApprovalFullDetail(approvalId: string): Promise<ApprovalFullDetailResponse> {
      // An observe read with no permission area: it never answers `202 approval_required`.
      return (await api.call('approvals.get_full_detail', {
        path: { id: approvalId },
      })) as ApprovalFullDetailResponse;
    },

    async grantApproval(
      approvalId: string,
      options?: { answer?: ApprovalAnswer }
    ): Promise<ApprovalDecisionResponse> {
      // A person's own answer: it never answers `202 approval_required`.
      return (await api.call('approvals.answer_approval', {
        path: { id: approvalId },
        body: { answer: options?.answer ?? 'once' },
      })) as ApprovalDecisionResponse;
    },

    async denyApproval(approvalId: string, reason?: string): Promise<ApprovalDecisionResponse> {
      return (await api.call('approvals.answer_approval', {
        path: { id: approvalId },
        body: reason ? { answer: 'deny', reason } : { answer: 'deny' },
      })) as ApprovalDecisionResponse;
    },

    async dismissAlwaysSuggestion(approvalId: string): Promise<{ ok: true; approvalId: string }> {
      return (await api.call('approvals.dismiss_suggestion', {
        path: { id: approvalId },
      })) as { ok: true; approvalId: string };
    },
  };
}
