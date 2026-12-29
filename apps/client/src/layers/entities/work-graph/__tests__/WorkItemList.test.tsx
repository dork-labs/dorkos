/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { WorkItem } from '@dorkos/shared/work-graph-reads';
import { TransportProvider } from '@/layers/shared/model';
import { WorkItemList } from '../index';
import type { PullRequestsQuery } from '../model/use-pull-requests';
import { WORK_ITEM_ROW_SLOT } from '../ui/WorkItemList';

afterEach(() => cleanup());

/** A pull request with these links. */
function pr(id: string, text: string, links: WorkItem['links'], day = '2026-11-24'): WorkItem {
  return { ref: { kind: 'pr', id }, text, firstRecordedOn: day, links };
}

function query(items: WorkItem[], extra: Partial<PullRequestsQuery> = {}): PullRequestsQuery {
  return {
    items,
    isLoading: false,
    isError: false,
    hasMore: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
    ...extra,
  };
}

/** Draw a list whose states read answers with this. */
function renderList(
  ui: ReactNode,
  getPullRequestStates = vi.fn().mockResolvedValue({ states: [] })
) {
  const transport = createMockTransport({ getPullRequestStates });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { ...render(ui, { wrapper }), getPullRequestStates };
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-slot="${WORK_ITEM_ROW_SLOT}"]`));
}

describe('WorkItemList', () => {
  it('links a pull request to GitHub when its repository is known, and says how the chats came to it', () => {
    renderList(
      <WorkItemList
        emptyText="None yet."
        chatId="mine"
        query={query([
          pr('dork-labs/dorkos#42', 'dork-labs/dorkos#42', [
            { relation: 'opened', chatId: 'mine', recordedAt: '2026-11-24T10:00:00.000Z' },
            { relation: 'works_on', chatId: null, recordedOn: '2026-11-25' },
          ]),
          pr(
            '#7',
            'PR #7',
            [{ relation: 'works_on', chatId: 'child', recordedAt: '2026-11-20T10:00:00.000Z' }],
            '2025-11-20'
          ),
        ])}
      />
    );
    const [first, second] = rows();
    expect(first?.querySelector('a')).toHaveAttribute(
      'href',
      'https://github.com/dork-labs/dorkos/pull/42'
    );
    expect(first).toHaveTextContent('Opened · Works on · Nov 24');
    expect(first).not.toHaveTextContent('In a spin-off');
    // No repository, so no page to point at; and only a chat below this one is linked.
    expect(second?.querySelector('a')).toBeNull();
    expect(second).toHaveTextContent('Works on · Nov 20, 2025 · In a spin-off');
  });

  it('says a claimed pull request was claimed', () => {
    renderList(
      <WorkItemList
        emptyText="None yet."
        chatId="mine"
        query={query([
          pr('#9', 'PR #9', [
            { relation: 'claims', chatId: 'mine', recordedAt: '2026-11-24T10:00:00.000Z' },
          ]),
        ])}
      />
    );
    expect(rows()[0]).toHaveTextContent('Claimed · Nov 24');
  });

  it('says so when there are none, and offers the next page while one waits', async () => {
    const { rerender } = renderList(<WorkItemList emptyText="None yet." query={query([])} />);
    expect(screen.getByText('None yet.')).toBeInTheDocument();

    const more = query([pr('#1', 'PR #1', [])], { hasMore: true });
    rerender(<WorkItemList emptyText="None yet." query={more} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(more.loadMore).toHaveBeenCalledOnce();
  });

  it('adds Open, Merged or Closed once each is known, and asks only about ones on GitHub', async () => {
    let answer: (states: unknown) => void = () => {};
    const waiting = new Promise((resolve) => {
      answer = resolve;
    });
    const { getPullRequestStates } = renderList(
      <WorkItemList
        emptyText="None yet."
        agentId="agent-wren"
        query={query([
          pr('example-org/northwind#1', 'one', []),
          pr('example-org/northwind#2', 'two', []),
          pr('example-org/northwind#3', 'three', []),
          pr('example-org/northwind#4', 'four', []),
          pr('#5', 'five', []),
        ])}
      />,
      vi.fn(() => waiting)
    );
    // The list doesn't wait for the states, and says nothing about waiting.
    expect(rows().map((row) => row.querySelector('[data-slot="work-item-state"]'))).toEqual(
      Array(5).fill(null)
    );
    expect(getPullRequestStates).toHaveBeenCalledExactlyOnceWith(
      [1, 2, 3, 4].map((n) => `example-org/northwind#${n}`),
      { agentId: 'agent-wren', chatId: undefined }
    );
    answer({
      states: [
        { ref: 'example-org/northwind#1', state: 'open' },
        { ref: 'example-org/northwind#2', state: 'merged' },
        { ref: 'example-org/northwind#3', state: 'closed' },
      ],
    });
    await waitFor(() =>
      expect(
        rows().map((row) => row.querySelector('[data-slot="work-item-state"]')?.textContent)
      ).toEqual(['Open', 'Merged', 'Closed', undefined, undefined])
    );
  });

  it('looks as it does without states when they can’t be read, and doesn’t ask again', async () => {
    const list = (
      <WorkItemList
        emptyText="None yet."
        query={query([pr('example-org/northwind#1', 'one', [])])}
      />
    );
    renderList(list);
    const plain = rows()[0]?.innerHTML;
    cleanup();
    const failing = vi.fn().mockRejectedValue(new Error('GitHub is down'));
    renderList(list, failing);
    await waitFor(() => expect(failing).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rows()[0]?.innerHTML).toBe(plain);
    expect(failing).toHaveBeenCalledOnce();
  });
});
