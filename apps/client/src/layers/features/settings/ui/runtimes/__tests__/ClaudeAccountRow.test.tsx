/**
 * @vitest-environment jsdom
 *
 * A signed-out account row (DOR-3115): it says who waits on the account and
 * puts "Sign in again" where the usage bars stand, so stale bars never read
 * as healthy. Two folders on one Claude login share one plan, so the second
 * says so and shows no bars of its own.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, render, screen, cleanup, waitFor, within } from '@testing-library/react';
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

const WORK = '/Users/dev/.claude-work';
const SPARE = '/Users/dev/.claude-spare';

/** Two rows, Work then Spare, with the logins the server's sign-in list reports. */
function renderPair(logins: { work?: string; spare?: string }) {
  const account = (accountId: string, path: string, name: string, login?: string) => ({
    accountId,
    path,
    name,
    identity: { state: 'confirmed' as const },
    ...(login ? { login } : {}),
  });
  const transport = createMockTransport({
    getClaudeSigninPolicy: vi.fn().mockResolvedValue({
      deniedOrganizations: [],
      folders: [],
      accounts: [
        account('work', WORK, 'Work', logins.work),
        account('spare', SPARE, 'Spare', logins.spare),
      ],
    }),
    getConfig: vi.fn().mockResolvedValue({
      claudeCode: {
        resolvedAccount: WORK,
        inherited: false,
        accounts: [WORK, SPARE].map((path, i) => ({
          id: i === 0 ? 'work' : 'spare',
          path,
          label: i === 0 ? 'Work' : 'Spare',
          color: '#aabbcc',
          colorIsDefault: true,
          isAccountRoot: true,
        })),
      },
    }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const row = (accountId: string, path: string, name: string) => (
    <ClaudeAccountRow
      name={name}
      signInState="signed-in"
      account={{ path, color: '#aabbcc', colorIsDefault: true, isAccountRoot: true }}
      isActive={false}
      onChooseColor={vi.fn()}
      rule={{ accountId, onlyProjects: null }}
      disabled={false}
      identity={{ usage: createMockAccountUsage({ accountId, path, signInState: 'signed-in' }) }}
    />
  );
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          {row('work', WORK, 'Work')}
          {row('spare', SPARE, 'Spare')}
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  const [work, spare] = screen.getAllByTestId('claude-account-row');
  return { work, spare, transport };
}

describe('two folders on one Claude login', () => {
  it('the second says so and leaves one set of bars between them', async () => {
    const { work, spare } = renderPair({ work: 'login-a', spare: 'login-a' });
    expect(await within(spare).findByText('Same account as Work · one plan')).toBeInTheDocument();
    expect(within(spare).queryByText('5h')).not.toBeInTheDocument();
    expect(within(work).getByText('5h')).toBeInTheDocument();
    expect(within(work).queryByTestId('claude-account-same-login')).not.toBeInTheDocument();
  });

  it.each([
    ['two different logins', { work: 'login-a', spare: 'login-b' }],
    ['two logins it could not read', {}],
  ])('keeps both sets of bars for %s', async (_case, logins) => {
    const { work, spare, transport } = renderPair(logins);
    // Let the sign-in list arrive, so a note would have had its chance.
    await waitFor(() => expect(transport.getClaudeSigninPolicy).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(within(spare).getByText('5h')).toBeInTheDocument();
    expect(within(work).getByText('5h')).toBeInTheDocument();
    expect(screen.queryByTestId('claude-account-same-login')).not.toBeInTheDocument();
  });
});
