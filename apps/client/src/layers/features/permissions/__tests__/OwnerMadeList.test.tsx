/**
 * @vitest-environment jsdom
 */
/**
 * Settings → "Agents you made": DorkBot first then A–Z, a filter only for a long
 * list, and each switch writes the mark it shows.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { OwnerMadeList } from '../ui/OwnerMadeList';

/** The list shows its filter from this many agents (designer, Dec 22). */
const OWNER_MADE_FILTER_AT = 12;

afterEach(() => cleanup());

function agent(id: string, name: string, overrides: Partial<OwnerMadeAgent> = {}): OwnerMadeAgent {
  return {
    id,
    name,
    origin: { kind: 'made-here' },
    ownerMade: false,
    mark: null,
    moved: false,
    movedNotice: false,
    folder: `/Users/test/agents/${id}`,
    madeAgents: 0,
    canUnmark: true,
    ...overrides,
  };
}

const DORKBOT = agent('dorkbot', 'DorkBot', {
  origin: { kind: 'dorkos' },
  ownerMade: true,
  canUnmark: false,
});

function renderList(agents: OwnerMadeAgent[]) {
  const transport = createMockTransport();
  vi.mocked(transport.listOwnerMade).mockResolvedValue({
    agents,
    askPerson: false,
    nextCursor: null,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <OwnerMadeList />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('OwnerMadeList', () => {
  it('pins DorkBot first, then sorts A–Z, with no filter for a short list', async () => {
    renderList([
      agent('z', 'zeta-writer'),
      DORKBOT,
      agent('a', 'Alpha-helper', { origin: { kind: 'package', packageName: 'helpers' } }),
      agent('m', 'mid-bot'),
    ]);
    const list = await screen.findByTestId('owner-made-list');
    const names = within(list)
      .getAllByRole('listitem')
      .map((row) => row.getAttribute('data-testid'));
    expect(names).toEqual(['owner-made-dorkbot', 'owner-made-a', 'owner-made-m', 'owner-made-z']);
    expect(screen.getByText('From package: helpers')).toBeInTheDocument();
    expect(screen.getByText('Built in')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    // DorkBot always counts: on, and locked.
    const bot = within(screen.getByTestId('owner-made-dorkbot')).getByRole('switch');
    expect(bot).toBeChecked();
    expect(bot).toBeDisabled();
  });

  it('shows a filter once the list is long, and it narrows by name', async () => {
    const many = Array.from({ length: OWNER_MADE_FILTER_AT }, (_, i) =>
      agent(`agent-${i}`, `agent-${String(i).padStart(2, '0')}`)
    );
    renderList(many);
    const filter = await screen.findByRole('searchbox', { name: 'Filter agents' });
    await userEvent.type(filter, 'agent-07');
    expect(screen.getAllByRole('switch')).toHaveLength(1);
  });

  it('writes the mark each switch flips to', async () => {
    const transport = renderList([
      agent('on', 'marked-agent', { ownerMade: true, mark: 'marked' }),
      agent('off', 'other-agent'),
    ]);
    const on = within(await screen.findByTestId('owner-made-on')).getByRole('switch');
    await userEvent.click(on);
    await waitFor(() =>
      expect(transport.setOwnerMade).toHaveBeenCalledWith('on', {
        made: false,
        surface: 'settings',
      })
    );
    const off = within(screen.getByTestId('owner-made-off')).getByRole('switch');
    await userEvent.click(off);
    await waitFor(() =>
      expect(transport.setOwnerMade).toHaveBeenCalledWith('off', {
        made: true,
        surface: 'settings',
      })
    );
  });
});
