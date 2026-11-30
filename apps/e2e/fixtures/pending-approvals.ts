/**
 * The approvals waiting on a person, read the way the app reads them: every
 * page of `GET /api/approvals/pending`, oldest first, following `nextCursor`
 * (DOR-4982). A spec that checks a card is gone must read them all, or a card
 * past the first page would look answered.
 *
 * @module fixtures/pending-approvals
 */
import type { APIRequestContext } from '@playwright/test';

/** The most pages one read follows before it calls the list endless. */
const PAGE_CAP = 50;

/**
 * The ids of every approval still waiting on a person, in the server's order.
 *
 * @param request - The API context to read with.
 * @throws {Error} When a page can't be read, or the list never ends.
 */
export async function pendingApprovalIds(request: APIRequestContext): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < PAGE_CAP; pages++) {
    const query = new URLSearchParams({ limit: '200', ...(cursor ? { cursor } : {}) });
    const res = await request.get(`/api/approvals/pending?${query.toString()}`);
    if (!res.ok()) throw new Error(`Could not read approvals: ${await res.text()}`);
    const page = (await res.json()) as {
      approvals: { approvalId: string }[];
      nextCursor: string | null;
    };
    ids.push(...page.approvals.map((approval) => approval.approvalId));
    if (!page.nextCursor) return ids;
    cursor = page.nextCursor;
  }
  throw new Error(`The pending approvals kept giving more pages; stopped after ${PAGE_CAP}.`);
}
