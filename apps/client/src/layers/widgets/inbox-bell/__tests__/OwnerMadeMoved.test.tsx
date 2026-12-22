/**
 * The Inbox notice for marked agents that moved (spec `fewer-asks`): one row
 * however many moved, answered on the row for one agent, and never shown for an
 * agent nobody marked or one a person already left as it is.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

import { toast } from 'sonner';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { ownerMadeMovedAgents, useOwnerMade } from '@/layers/entities/permissions';
import { OwnerMadeMovedItem } from '../ui/OwnerMadeMoved';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function agent(id: string, name: string, overrides: Partial<OwnerMadeAgent> = {}): OwnerMadeAgent {
  return {
    id,
    name,
    origin: { kind: 'made-here' },
    ownerMade: false,
    mark: 'marked',
    moved: true,
    movedNotice: true,
    folder: `/Users/test/agents/${id}`,
    madeAgents: 0,
    canUnmark: true,
    ...overrides,
  };
}

/** The row as the Inbox feeds it: the moved agents from the "Agents you made" list. */
function Harness() {
  const { data } = useOwnerMade();
  return <OwnerMadeMovedItem agents={ownerMadeMovedAgents(data)} onChoose={() => {}} />;
}

function renderNotice(agents: OwnerMadeAgent[]) {
  const transport = createMockTransport();
  vi.mocked(transport.listOwnerMade).mockResolvedValue({
    agents,
    askPerson: false,
    nextCursor: null,
  });
  vi.mocked(transport.answerOwnerMadeMoved).mockResolvedValue({
    changes: [],
    agents: [],
    eventId: 'evt-1',
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <Harness />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('OwnerMadeMovedItem', () => {
  it('names one moved agent and where it is now; Mark again marks it and offers Undo', async () => {
    const user = userEvent.setup();
    const transport = renderNotice([agent('scout', 'Scout')]);

    expect(
      await screen.findByText('Scout moved, so your mark stopped counting')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Its folder changed. Mark it again if it’s still yours.')
    ).toBeInTheDocument();
    expect(screen.getByText('Now in ~/agents/scout')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark again' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadeMoved).toHaveBeenCalledWith({ marked: ['scout'], left: [] })
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Scout is marked as made by you again.',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })
      )
    );
  });

  it('Leave it leaves the agent as it is, without a toast', async () => {
    const user = userEvent.setup();
    const transport = renderNotice([agent('scout', 'Scout')]);

    await user.click(await screen.findByRole('button', { name: 'Leave it' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadeMoved).toHaveBeenCalledWith({ marked: [], left: ['scout'] })
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('shows nothing for an agent nobody marked, one that did not move, or one already left', async () => {
    const transport = renderNotice([
      agent('found', 'found-bot', { mark: null, moved: false, movedNotice: false }),
      agent('stayed', 'stayed-bot', { moved: false, movedNotice: false }),
      agent('left', 'left-bot', { movedNotice: false }),
    ]);
    await waitFor(() => expect(transport.listOwnerMade).toHaveBeenCalled());
    // Let the list land before checking nothing was drawn from it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('owner-made-moved')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark again' })).not.toBeInTheDocument();
  });

  it('groups two moved agents in one row; Leave them leaves both', async () => {
    const user = userEvent.setup();
    const transport = renderNotice([agent('scout', 'Scout'), agent('relay', 'Relay')]);

    expect(
      await screen.findByText('2 agents moved, so your marks stopped counting')
    ).toBeInTheDocument();
    expect(screen.getAllByTestId('owner-made-moved')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Choose' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Leave them' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadeMoved).toHaveBeenCalledWith({
        marked: [],
        left: ['scout', 'relay'],
      })
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
