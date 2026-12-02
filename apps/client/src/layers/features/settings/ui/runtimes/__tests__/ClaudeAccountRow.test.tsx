/**
 * @vitest-environment jsdom
 *
 * A signed-out account row (DOR-3115): it says who waits on the account and
 * puts "Sign in again" where the usage bars stand, so stale bars never read
 * as healthy.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { createMockAccountUsage, createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { ClaudeAccountRow } from '../sections/ClaudeAccountRow';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    // Desktop: the waiting list opens as a popover.
    value: vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(cleanup);

const FOUR = '/Users/dev/.claude4';

function renderRow(signInState: AccountUsage['signInState']) {
  const transport = createMockTransport({
    getAccountWaits: vi.fn().mockResolvedValue({
      accounts: [{ accountId: 'four', agentIds: ['a-scribe', 'a-ledger'] }],
    }),
    listMeshAgents: vi.fn().mockResolvedValue({
      agents: [
        { id: 'a-scribe', name: 'scribe' },
        { id: 'a-ledger', name: 'ledger', displayName: 'Ledger' },
      ],
    }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ClaudeAccountRow
      name="Claude4"
      signInState={signInState}
      account={{ path: FOUR, color: '#aabbcc', colorIsDefault: true, isAccountRoot: true }}
      isActive={false}
      onChooseColor={vi.fn()}
      rule={{ accountId: 'four', onlyProjects: null }}
      disabled={false}
      identity={{ usage: createMockAccountUsage({ accountId: 'four', path: FOUR, signInState }) }}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <TransportProvider transport={transport}>
            <TooltipProvider>{children}</TooltipProvider>
          </TransportProvider>
        </QueryClientProvider>
      ),
    }
  );
  return transport;
}

describe('a signed-out account row', () => {
  it('names who waits on it and offers Sign in again in place of the bars', async () => {
    renderRow('signed-out');
    const row = screen.getByTestId('claude-account-row');
    expect(within(row).getByText('Signed out')).toBeInTheDocument();
    expect(within(row).queryByText('5h')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Sign in to Claude4' })).toHaveTextContent(
      'Sign in again'
    );

    await userEvent.click(await within(row).findByRole('button', { name: '2 agents waiting' }));
    const list = await screen.findByTestId('claude-account-waiting-list');
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['scribe', 'Ledger']);
  });

  it('keeps the bars and asks for no waits while the account is signed in', () => {
    const transport = renderRow('signed-in');
    expect(screen.getByText('5h')).toBeInTheDocument();
    expect(screen.queryByText('Signed out')).not.toBeInTheDocument();
    expect(transport.getAccountWaits).not.toHaveBeenCalled();
  });
});
