/**
 * @vitest-environment jsdom
 *
 * A chat started on a picked account shows that account, never the agent's
 * default, from the first send on (DOR-5849). The header pill, the status-bar
 * chip and the usage item read the real send path, list cache and stream store.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { CREDITS_ACCOUNT_ID, type AccountUsage } from '@dorkos/shared/account-usage';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import type { ServerConfig, Session } from '@dorkos/shared/types';
import {
  createMockAccountUsage,
  createMockSession,
  createMockTransport,
} from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { sessionKeys, useSessionStreamStore } from '@/layers/entities/session';
import {
  AccountBadge,
  AccountItem,
  UsageStatusItem,
  useRuntimeChip,
  useSessionAccount,
  useSessionDiagnostics,
  useStatusUsage,
} from '@/layers/features/status';
import {
  TransportProvider,
  seedAccountUsage,
  useAppStore,
  useTransport,
} from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { useSessionSubmit } from '../use-session-submit';

const DRAFT = '11111111-1111-4111-8111-111111111111';
const CANONICAL = '22222222-2222-4222-8222-222222222222';
const CWD = '/projects/garden';
const NOW = new Date('2026-09-27T12:05:00.000Z');

const PICKED = createMockAccountUsage();
/** The agent's default: out for the week, and read more recently than the pick. */
const DEFAULT = createMockAccountUsage({
  accountId: 'acct-1',
  path: '/Users/test/.claude-acct-1',
  label: 'Acct 1',
  state: 'limited',
  limit: { window: 'seven_day', resetsAt: '2026-10-03T16:00:00.000Z' },
  updatedAt: '2026-09-27T12:04:00.000Z',
  windows: [
    {
      ...PICKED.windows[1]!,
      usedPct: 100,
      status: 'rejected',
      resetsAt: '2026-10-03T16:00:00.000Z',
      observedAt: '2026-09-27T12:04:00.000Z',
    },
  ],
});

const config = {
  claudeCode: {
    resolvedAccount: DEFAULT.path,
    inherited: false,
    accounts: [DEFAULT, PICKED].map(({ accountId, path, label, color }) => ({
      id: accountId,
      path,
      label,
      color,
      colorIsDefault: true,
      isAccountRoot: true,
    })),
    credits: { path: '/Users/test/.dork/credits', available: true, isDefault: false },
  },
} as unknown as ServerConfig;

/** What the server's snapshot says before the launch has told it the account. */
function snapshot(
  sessionId: string,
  accountUsage: AccountUsage,
  lifecycle: SessionStatus['lifecycle'] = 'idle'
) {
  const windowUsed = accountUsage.windows.at(-1)!.usedPct! / 100;
  act(() =>
    useSessionStreamStore.getState().applySnapshot(sessionId, {
      messages: [],
      inProgressTurn: null,
      pendingInteractions: [],
      queuedMessages: [],
      canvas: [],
      cursor: 0,
      status: {
        contextUsage: null,
        cost: null,
        usage: { kind: 'subscription', utilization: windowUsed, state: 'ok' },
        cacheStats: null,
        model: null,
        permissionMode: 'default',
        todoCounts: null,
        runningSubagentCount: 0,
        lifecycle,
        lastError: null,
        limit: null,
        accountUsage,
      },
    })
  );
}

function Chat({ initialId }: { initialId: string }) {
  const [sessionId, setSessionId] = useState(initialId);
  const transport = useTransport();
  const queryClient = useQueryClient();
  const pick = useAppStore((s) => s.pendingAccount);
  useRuntimeChip(sessionId);
  const account = useSessionAccount(sessionId);
  const diagnostics = useSessionDiagnostics(sessionId);
  const usage = useStatusUsage(sessionId, account, diagnostics.usage);
  const { submitContent } = useSessionSubmit({
    sessionId,
    input: '',
    status: 'idle',
    transport,
    queryClient,
    selectedCwd: CWD,
    onSessionIdChangeReplace: (id) => setSessionId(id),
    transformContent: undefined,
    launchRuntime: undefined,
    launchAccount: pick?.sessionId === sessionId ? pick.id : null,
    takeSeedContext: undefined,
    setInput: () => {},
    setError: () => {},
    tryNativeCommand: () => ({ handled: false, ran: false, confirmed: undefined }),
  });
  return (
    <>
      <AccountBadge sessionId={sessionId} />
      <AccountItem sessionId={sessionId} account={account} now={NOW} />
      <div data-testid="usage">
        {usage.usage && <UsageStatusItem usage={usage.usage} observedAt={usage.observedAt} />}
      </div>
      <button onClick={() => void submitContent('hello')}>Send</button>
    </>
  );
}

const postMessage = vi.fn();

/** Open the chat in a fresh window whose server lists `rows`. */
function openWindow(sessionId: string, rows: Session[] = [], usage: AccountUsage[] = []) {
  const queryClient = createTestQueryClient();
  seedAccountUsage(queryClient, usage);
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue(config),
    getSession: vi.fn().mockRejectedValue(new Error('not found')),
    getAgentByPath: vi.fn().mockResolvedValue(null),
    listSessions: vi.fn().mockResolvedValue({ sessions: rows }),
    getAccountUsage: vi.fn().mockResolvedValue({ accounts: usage }),
    postMessage,
  } as never);
  const root = createRootRoute({ staticData: { header: null } });
  const session = createRoute({
    staticData: { header: null },
    getParentRoute: () => root,
    path: '/session',
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <Chat initialId={sessionId} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([session]),
    history: createMemoryHistory({ initialEntries: [`/session?session=${sessionId}`] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return queryClient;
}

/** The header, the chip (name, usage, reset) and the usage item all say the pick. */
async function expectPicked() {
  expect(await screen.findByRole('button', { name: /^Acct 2/ })).toHaveAccessibleName(
    /5-hour window 40% used, weekly 72% used$/
  );
  expect(screen.getByRole('group', { name: 'Acct 2' })).toBeInTheDocument();
  expect(screen.queryByText(/Acct 1/)).not.toBeInTheDocument();
  expect(screen.getByTestId('usage')).not.toHaveTextContent('100%');
}

/** Pick Acct 2 in a new chat whose stream already carries the server's guess, and send. */
async function sendOnPicked(usage: AccountUsage[]) {
  useAppStore.setState({ pendingAccount: { id: 'acct-2', sessionId: DRAFT } });
  const queryClient = openWindow(DRAFT, [], usage);
  await screen.findByRole('group', { name: 'Acct 2' });
  snapshot(DRAFT, DEFAULT);
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(postMessage).toHaveBeenCalled());
  return queryClient;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  postMessage.mockReset().mockResolvedValue({ sessionId: DRAFT });
  useAppStore.setState({ selectedCwd: CWD, pendingAccount: null, pendingRuntime: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const id of [DRAFT, CANONICAL]) useSessionStreamStore.getState().removeSession(id);
  useAppStore.setState({ selectedCwd: null, pendingAccount: null, retryAccount: null });
});

describe('a chat started on a picked account that is not the default', () => {
  it('sends the pick and keeps showing it while the first turn waits and runs', async () => {
    await sendOnPicked([DEFAULT, PICKED]);
    expect(postMessage.mock.calls[0]![3]).toMatchObject({ create: true, account: 'acct-2' });
    await expectPicked();

    snapshot(DRAFT, DEFAULT, 'streaming');
    await expectPicked();
  });

  it('keeps showing it when the chat gets its real id', async () => {
    postMessage.mockResolvedValue({ sessionId: CANONICAL });
    const queryClient = await sendOnPicked([DEFAULT, PICKED]);
    await waitFor(() =>
      expect(queryClient.getQueryData<Session[]>(sessionKeys.list(CWD))?.[0]?.id).toBe(CANONICAL)
    );
    snapshot(CANONICAL, DEFAULT, 'streaming');
    await expectPicked();
  });

  it('keeps showing it when the turn ends and the saved row names the account by folder', async () => {
    const queryClient = await sendOnPicked([DEFAULT, PICKED]);
    act(() => {
      queryClient.setQueryData<Session[]>(sessionKeys.list(CWD), [
        createMockSession({ id: DRAFT, cwd: CWD, runtime: 'claude-code', account: PICKED.path! }),
      ]);
    });
    snapshot(DRAFT, DEFAULT, 'idle');
    await expectPicked();
  });

  it("says its usage is unknown rather than showing the default's numbers", async () => {
    await sendOnPicked([DEFAULT]);
    expect(await screen.findByRole('group', { name: 'Acct 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Acct 2/ })).not.toHaveAccessibleName(/out/);
    expect(screen.getByTestId('usage')).toBeEmptyDOMElement();
  });

  it('shows the account a one-time retry names instead', async () => {
    await sendOnPicked([DEFAULT, PICKED]);
    act(() => useAppStore.getState().setRetryAccount({ id: 'acct-1', sessionId: DRAFT }));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    expect(postMessage.mock.calls[1]![3]).toMatchObject({ account: 'acct-1' });
    expect(await screen.findByRole('group', { name: 'Acct 1' })).toBeInTheDocument();
    expect(screen.queryByText(/Acct 2/)).not.toBeInTheDocument();
  });

  it('names the account the server reports when a retry asks for "your own sign-in"', async () => {
    useAppStore.setState({ pendingAccount: { id: CREDITS_ACCOUNT_ID, sessionId: DRAFT } });
    openWindow(DRAFT, [], [DEFAULT, PICKED]);
    await screen.findByRole('group', { name: 'DorkOS credits' });
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    // What the button sends: this computer's own sign-in, whichever row that is.
    act(() => useAppStore.getState().setRetryAccount({ id: 'default', sessionId: DRAFT }));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    snapshot(DRAFT, DEFAULT, 'streaming');
    expect(await screen.findByRole('group', { name: 'Acct 1' })).toBeInTheDocument();
    expect(screen.queryByText('default')).not.toBeInTheDocument();
  });

  it('asks for the one-time account again when that send never reached the server', async () => {
    await sendOnPicked([DEFAULT, PICKED]);
    act(() => useAppStore.getState().setRetryAccount({ id: 'acct-1', sessionId: DRAFT }));
    postMessage.mockRejectedValueOnce(new Error('offline'));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    // Nothing runs on it yet, so the label has not moved.
    expect(await screen.findByRole('group', { name: 'Acct 2' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
    expect(postMessage.mock.calls[2]![3]).toMatchObject({ account: 'acct-1' });
    await waitFor(() => expect(useAppStore.getState().retryAccount).toBeNull());
  });

  it('never asks for DorkOS credits again on a later send, when that one failed', async () => {
    await sendOnPicked([DEFAULT, PICKED]);
    act(() => useAppStore.getState().setRetryAccount({ id: CREDITS_ACCOUNT_ID, sessionId: DRAFT }));
    postMessage.mockRejectedValueOnce(new Error('offline'));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    expect(postMessage.mock.calls[1]![3]).toMatchObject({ account: CREDITS_ACCOUNT_ID });
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
    expect(postMessage.mock.calls[2]![3]).not.toMatchObject({ account: CREDITS_ACCOUNT_ID });
  });

  it('keeps the account a started chat is on, whatever a retry asked for', async () => {
    openWindow(
      DRAFT,
      [createMockSession({ id: DRAFT, cwd: CWD, runtime: 'claude-code', account: PICKED.path! })],
      [DEFAULT, PICKED]
    );
    await screen.findByRole('group', { name: 'Acct 2' });
    act(() => useAppStore.getState().setRetryAccount({ id: 'acct-1', sessionId: DRAFT }));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalled());
    expect(screen.getByRole('group', { name: 'Acct 2' })).toBeInTheDocument();
  });

  it('names DorkOS credits in words when those were picked', async () => {
    useAppStore.setState({ pendingAccount: { id: CREDITS_ACCOUNT_ID, sessionId: DRAFT } });
    openWindow(DRAFT, [], [DEFAULT, PICKED]);
    await screen.findByRole('group', { name: 'DorkOS credits' });
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalled());
    expect(await screen.findByRole('group', { name: 'DorkOS credits' })).toBeInTheDocument();
    expect(screen.queryByText(CREDITS_ACCOUNT_ID)).not.toBeInTheDocument();
  });

  it('shows it after a reload, and while a later turn runs', async () => {
    openWindow(
      DRAFT,
      [createMockSession({ id: DRAFT, cwd: CWD, runtime: 'claude-code', accountId: 'acct-2' })],
      [PICKED]
    );
    snapshot(DRAFT, PICKED);
    await expectPicked();
    snapshot(DRAFT, PICKED, 'streaming');
    await expectPicked();
  });

  it('shows it after a reload before the chat has a saved row', async () => {
    openWindow(DRAFT, [], [DEFAULT, PICKED]);
    await screen.findByRole('button', { name: /^Acct 1/ });
    // The turn launched on the pick, so a fresh snapshot names it.
    snapshot(DRAFT, PICKED, 'streaming');
    await expectPicked();
  });
});
