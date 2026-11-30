/** The approval reads and decisions send exactly the requests the hand-written ones did (DOR-5473). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApprovalMethods } from '../approval-methods';
import { answer, firstRequest } from './request-stub';

/** The first request, with `fetch`'s own GET default named. */
function sent(fetchMock: ReturnType<typeof answer>) {
  const request = firstRequest(fetchMock);
  return { ...request, method: request.method ?? 'GET' };
}

afterEach(() => vi.unstubAllGlobals());

describe('createApprovalMethods', () => {
  const methods = createApprovalMethods('/api');

  it('reads approvals and decides them at the same paths and bodies', async () => {
    const calls: Array<[() => Promise<unknown>, ReturnType<typeof sent>]> = [
      [
        () => methods.listDeclinedHookApprovals(),
        { url: '/api/approvals/declined-hooks?limit=200', method: 'GET', body: undefined },
      ],
      [
        () => methods.listPendingApprovals(),
        { url: '/api/approvals/pending?limit=200', method: 'GET', body: undefined },
      ],
      [
        () => methods.getApprovalFullDetail('a 1/x'),
        { url: '/api/approvals/a%201%2Fx/full-detail', method: 'GET', body: undefined },
      ],
      [
        () => methods.denyApproval('a1', 'Not now'),
        {
          url: '/api/approvals/a1/decision',
          method: 'POST',
          body: '{"answer":"deny","reason":"Not now"}',
        },
      ],
      [
        () => methods.denyApproval('a1'),
        { url: '/api/approvals/a1/decision', method: 'POST', body: '{"answer":"deny"}' },
      ],
      [
        () => methods.grantApproval('a 1/x'),
        { url: '/api/approvals/a%201%2Fx/decision', method: 'POST', body: '{"answer":"once"}' },
      ],
      [
        () => methods.grantApproval('a1', { answer: 'always' }),
        { url: '/api/approvals/a1/decision', method: 'POST', body: '{"answer":"always"}' },
      ],
      [
        () => methods.askAgainHookApproval('a/1'),
        { url: '/api/approvals/a%2F1/ask-again', method: 'POST', body: undefined },
      ],
      [
        () => methods.dismissAlwaysSuggestion('a/1'),
        { url: '/api/approvals/a%2F1/dismiss-suggestion', method: 'POST', body: undefined },
      ],
    ];
    for (const [call, expected] of calls) {
      const fetchMock = answer({ approvals: [], nextCursor: null });
      await call();
      expect(sent(fetchMock)).toEqual(expected);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'include' });
    }
  });

  it('follows nextCursor to the last page, in server order', async () => {
    const pages = [
      { approvals: [{ approvalId: 'a1' }], nextCursor: 'c1' },
      { approvals: [{ approvalId: 'a2' }], nextCursor: null },
    ];
    const fetchMock = answer(null).mockImplementation(
      async () => new Response(JSON.stringify(pages.shift()))
    );
    const listed = (await methods.listPendingApprovals()).approvals.map((a) => a.approvalId);
    expect(listed).toEqual(['a1', 'a2']);
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/approvals/pending?limit=200&cursor=c1');
  });
});
