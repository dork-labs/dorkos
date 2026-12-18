/**
 * @vitest-environment jsdom
 *
 * The Activity page's Usage view (DOR-5016): what agent turns used, from the
 * local usage history. It is honest about turns with no price, says so when
 * there is nothing to show, and keeps its range and filters in the URL.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { zodValidator } from '@tanstack/zod-adapter';
import type { TurnUsageGroup, TurnUsageReadQuery } from '@dorkos/shared/turn-port';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { activitySearchSchema } from '@/app/route-search';

import { ActivityPage } from '../ActivityPage';

/** One group of made-up turns. */
function group(over: Partial<TurnUsageGroup>): TurnUsageGroup {
  return {
    key: null,
    name: null,
    removed: false,
    agentName: null,
    startedAt: null,
    turns: 1,
    unpricedTurns: 0,
    inputTokens: 1_000,
    outputTokens: 200,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0.5,
    durationMs: 1_000,
    toolCalls: 0,
    ...over,
  };
}

/** What the made-up history holds, per grouping. */
const HISTORY: Record<string, TurnUsageGroup[]> = {
  runtime: [group({ key: 'claude-code', turns: 3, unpricedTurns: 1, costUsd: 1.25 })],
  agent: [group({ key: 'agent-scout', name: 'Scout', turns: 3, costUsd: 1.25 })],
  model: [group({ key: 'claude-opus-5-5', turns: 3, costUsd: 1.25 })],
  chat: [group({ key: 'chat-demo', agentName: 'Scout', startedAt: '2026-12-14T21:20:00.000Z' })],
  day: [],
};

const SlotContext = createContext<ReactNode>(null);
function Slot() {
  return <>{useContext(SlotContext)}</>;
}

/** Mount the page with a usage history that answers `groups` and `since`. */
function renderPage(
  initialUrl: string,
  history: Record<string, TurnUsageGroup[]>,
  since: string | null,
  clearTurnUsage = vi.fn(async () => ({ removed: 3 }))
) {
  // A clear that worked empties the history the next read sees.
  let cleared = false;
  const getTurnUsage = vi.fn(async (query: TurnUsageReadQuery) => ({
    groupBy: query.groupBy,
    from: query.from,
    to: query.to,
    groups: cleared ? [] : (history[query.groupBy] ?? []),
    nextCursor: null,
    since: cleared ? null : since,
  }));
  const clear = vi.fn(async () => {
    const answer = await clearTurnUsage();
    cleared = true;
    return answer;
  });
  const transport = createMockTransport({ getTurnUsage, clearTurnUsage: clear });
  const rootRoute = createRootRoute({ staticData: { header: null }, component: () => <Outlet /> });
  const activityRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/activity',
    staticData: { header: null },
    validateSearch: zodValidator(activitySearchSchema),
    component: Slot,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([activityRoute]),
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <SlotContext.Provider value={<ActivityPage />}>
            <RouterProvider router={router} />
          </SlotContext.Provider>
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, router, getTurnUsage, clearTurnUsage: clear };
}

const search = (router: { state: { location: { search: unknown } } }) =>
  router.state.location.search as Record<string, string | undefined>;

afterEach(() => cleanup());

describe('ActivityPage — Usage', () => {
  it('shows estimated cost, tokens and turns, and counts turns with no price', async () => {
    const { transport } = renderPage('/activity?view=usage', HISTORY, '2026-01-01T00:00:00.000Z');

    expect(await screen.findByText('$1.25', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getAllByText('Estimated at API prices').length).toBeGreaterThan(0);
    expect(screen.getByText('1 turn has no price.')).toBeInTheDocument();
    expect(screen.getByText('Counted on this computer. None of it leaves.')).toBeInTheDocument();
    expect(screen.getByText('Scout')).toBeInTheDocument();
    // The feed is another view: it is never read here.
    expect(transport.listActivityEvents).not.toHaveBeenCalled();
  });

  it('says so when no agent has finished a turn yet', async () => {
    renderPage('/activity?view=usage', {}, null);

    expect(await screen.findByText('No agent turns yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a chat' })).toBeInTheDocument();
    // Nothing to range over yet, so the range and the note stay away.
    expect(screen.queryByText('Counted on this computer. None of it leaves.')).toBeNull();
  });

  it('drops the comparison on All time instead of keeping the last range’s', async () => {
    renderPage('/activity?view=usage', HISTORY, '2026-01-01T00:00:00.000Z');

    // Both periods answer the same history, so each tile reads 0%.
    expect((await screen.findAllByText('0%')).length).toBe(3);
    await userEvent.click(screen.getByRole('radio', { name: 'All' }));
    await waitFor(() => expect(screen.queryByText('0%')).toBeNull());
  });

  it('names a chat with no title by its agent and when it started', async () => {
    renderPage('/activity?view=usage&group=chat', HISTORY, '2026-01-01T00:00:00.000Z');

    expect(await screen.findByText(/^Scout · Dec 14/)).toBeInTheDocument();
  });

  it('offers all time when the range is empty, and keeps the range in the URL', async () => {
    const { router } = renderPage('/activity?view=usage', {}, '2026-01-01T00:00:00.000Z');

    expect(await screen.findByText('Nothing in the last 7 days.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all time' }));
    await waitFor(() => expect(search(router).range).toBe('all'));
    expect(await screen.findByText('Nothing yet.')).toBeInTheDocument();
  });

  it('filters by a model row, and the chip takes the filter away', async () => {
    const { router, getTurnUsage } = renderPage(
      '/activity?view=usage&group=model',
      HISTORY,
      '2026-01-01T00:00:00.000Z'
    );

    const breakdown = await screen.findByRole('table', { name: 'Usage by group' });
    await userEvent.click(within(breakdown).getByText('claude-opus-5-5'));
    await waitFor(() => expect(search(router).model).toBe('claude-opus-5-5'));
    await waitFor(() =>
      expect(getTurnUsage).toHaveBeenCalledWith(
        expect.objectContaining({ groupBy: 'runtime', model: 'claude-opus-5-5' })
      )
    );

    await userEvent.click(screen.getByRole('button', { name: 'Remove model filter' }));
    await waitFor(() => expect(search(router).model).toBeUndefined());
  });

  it('clears the whole history after a confirm, and shows the empty state', async () => {
    const { clearTurnUsage } = renderPage(
      '/activity?view=usage',
      HISTORY,
      '2026-01-01T00:00:00.000Z'
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Usage options' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Clear usage history…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Clear usage history?' });
    // A destructive confirm starts on the safe answer.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }));

    expect(clearTurnUsage).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('No agent turns yet.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usage options' })).toBeNull();
  });

  it('keeps the dialog open and says so when the clear fails', async () => {
    renderPage(
      '/activity?view=usage',
      HISTORY,
      '2026-01-01T00:00:00.000Z',
      vi.fn(async () => {
        throw new Error('refused');
      })
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Usage options' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Clear usage history…' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Couldn’t clear usage history. Try again.'
    );
    expect(screen.getByText('$1.25', { selector: 'p' })).toBeInTheDocument();
  });
});
