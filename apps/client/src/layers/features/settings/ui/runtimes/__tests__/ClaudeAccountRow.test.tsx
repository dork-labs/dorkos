/**
 * @vitest-environment jsdom
 *
 * A signed-out account row (DOR-3115): it says who waits on the account and
 * puts "Sign in again" where the usage bars stand, so stale bars never read
 * as healthy. Two folders on one Claude login share one plan, so the second
 * says so and shows no bars of its own.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockAccountUsage, createMockTransport } from '@dorkos/test-utils/mock-factories';
import { EventStreamProvider, TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { ClaudeAccountRow } from '../sections/ClaudeAccountRow';

/** Whether the window is phone-sized: what every width query answers from. */
let phone = false;
type Listener = (event: { matches: boolean }) => void;
const listeners = new Map<Listener, string>();
const matches = (query: string) => (query.includes('max-width') ? phone : !phone);

/** Cross the phone width while the row is on screen, as turning a phone does. */
function resizeTo(next: 'phone' | 'desktop') {
  phone = next === 'phone';
  act(() => listeners.forEach((query, listener) => listener({ matches: matches(query) })));
}

beforeAll(() => {
  // jsdom has no pointer capture; the phone's dialog sheet asks for it on press.
  Element.prototype.setPointerCapture = vi.fn();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return matches(query);
      },
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: (_: string, listener: Listener) => listeners.set(listener, query),
      removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(cleanup);

const FOUR = '/Users/dev/.claude4';

function renderRow(
  signInState: AccountUsage['signInState'],
  { isAccountRoot = true, ...answers }: { isAccountRoot?: boolean } & Partial<Transport> = {}
) {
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
    ...answers,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ClaudeAccountRow
      name="Claude4"
      signInState={signInState}
      account={{ path: FOUR, color: '#aabbcc', colorIsDefault: true, isAccountRoot }}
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
            <EventStreamProvider>
              <TooltipProvider>{children}</TooltipProvider>
            </EventStreamProvider>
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

describe('a signed-out account row with an API key saved', () => {
  const saved = vi.fn().mockResolvedValue({ key: { saved: true, last4: '1234' } });
  const nobody = vi.fn().mockResolvedValue({ accounts: [] });

  it('calmly says what its chats use when nobody waits', async () => {
    renderRow('signed-out', { getRuntimeKeyStatus: saved, getAccountWaits: nobody });
    expect(
      await screen.findByText('Chats here use your API key, billed per use.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('claude-account-signed-out')).not.toHaveClass('text-destructive');
    expect(screen.getByRole('button', { name: 'Sign in to Claude4' })).toBeInTheDocument();
  });

  it('keeps the warning colour while agents wait, and speaks only of new messages', async () => {
    renderRow('signed-out', { getRuntimeKeyStatus: saved });
    await screen.findByRole('button', { name: '2 agents waiting' });
    expect(
      await screen.findByText('New messages use your API key, billed per use.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('claude-account-signed-out')).toHaveClass('text-destructive');
  });

  it.each<[string, Partial<Transport>]>([
    [
      'no key is saved',
      { getRuntimeKeyStatus: vi.fn().mockResolvedValue({ key: { saved: false } }) },
    ],
    [
      'the saved key cannot be read',
      { getRuntimeKeyStatus: vi.fn().mockRejectedValue(new Error('no')) },
    ],
    [
      'its warning still stands',
      {
        getRuntimeKeyStatus: saved,
        listNotifications: vi.fn().mockResolvedValue({
          notifications: [
            {
              id: 'n-1',
              kind: 'signin.required',
              tier: 'blocking',
              subject: { type: 'system', id: `claude-code:${FOUR}` },
              title: 'Your Claude4 sign-in stopped working',
              createdAt: '2026-09-01T10:00:00.000Z',
            } satisfies NotificationDTO,
          ],
          nextCursor: null,
        }),
      },
    ],
  ])('says nothing of the key when %s', async (_case, answers) => {
    const transport = renderRow('signed-out', { ...answers, getAccountWaits: nobody });
    await waitFor(() => expect(transport.getRuntimeKeyStatus).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByTestId('claude-account-uses-key')).not.toBeInTheDocument();
    expect(screen.getByTestId('claude-account-signed-out')).toHaveClass('text-destructive');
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

/** Whether `first` comes before `second` on the page. */
function isBefore(first: HTMLElement, second: HTMLElement) {
  return !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe.each(['phone', 'desktop'] as const)('a folder with no account yet, on a %s', (width) => {
  beforeEach(() => {
    phone = width === 'phone';
  });
  afterEach(() => {
    phone = false;
  });

  it('says so before the rules, not after them', () => {
    renderRow('unknown', { isAccountRoot: false });
    const limit = screen.getByRole('button', { name: 'Limit to projects…' });
    expect(isBefore(screen.getByTestId('claude-account-not-ready'), limit)).toBe(true);
  });
});

describe('an account row on a phone', () => {
  beforeEach(() => {
    phone = true;
  });
  afterEach(() => {
    phone = false;
  });

  it('keeps the limits dialog and its choice when the phone turns sideways', async () => {
    renderRow('signed-in');
    await userEvent.click(screen.getByRole('button', { name: 'Limit to projects…' }));
    await userEvent.click(await screen.findByRole('radio', { name: /Only these/ }));

    resizeTo('desktop');

    expect(await screen.findByText('5h')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Only these/ })).toBeChecked();
  });

  it('writes out the usage a desktop keeps in a tooltip, under the name', async () => {
    renderRow('signed-in');
    const row = screen.getByTestId('claude-account-row');
    const fiveHour = await within(row).findByText('5-hour');
    expect(isBefore(within(row).getByText('Claude4'), fiveHour)).toBe(true);
    expect(
      isBefore(fiveHour, within(row).getByRole('button', { name: 'Limit to projects…' }))
    ).toBe(true);
    expect(within(row).getByText('Weekly')).toBeInTheDocument();
    expect(within(row).queryByTestId('claude-account-remove-spacer')).not.toBeInTheDocument();
  });

  it('puts Sign in again in place of the bars once signed out', async () => {
    renderRow('signed-out');
    expect(await screen.findAllByRole('button', { name: 'Sign in to Claude4' })).toHaveLength(1);
    expect(screen.queryByText('5-hour')).not.toBeInTheDocument();
  });
});
