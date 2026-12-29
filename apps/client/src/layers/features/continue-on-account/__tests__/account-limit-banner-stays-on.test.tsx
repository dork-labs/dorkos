/**
 * @vitest-environment jsdom
 *
 * The out-of-usage banner's Continue in a chat that stays on a computer its
 * agent has left (W18): closed, like the message box under it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { Session } from '@dorkos/shared/types';
import {
  createMockSession,
  createMockSessionLimit,
  createMockTransport,
} from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { sessionKeys } from '@/layers/entities/session';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { AccountLimitBanner } from '../ui/AccountLimitBanner';

const SID = '22222222-2222-4222-8222-222222222222';
const CWD = '/projects/garden';
const STAYS = { staysOn: { computerName: 'Garage box' } };

/** What the server says about the chat now. */
const getSession = vi.fn<() => Promise<Session>>();
const onSend = vi.fn();

const HOUR = 60 * 60_000;

/** The chat, waiting to continue by itself at its account's reset, or just past it. */
function chat(state: 'waiting-reset' | 'reset-ready', extra: Partial<Session> = {}): Session {
  const limit = createMockSessionLimit('waiting', {
    state,
    plan: {
      mode: 'waiting',
      resumeAt: new Date(Date.now() + (state === 'waiting-reset' ? HOUR : 0)).toISOString(),
      autoResume: true,
    },
  });
  const status = { lifecycle: 'idle', limit };
  return createMockSession({ id: SID, cwd: CWD, status, ...extra } as Partial<Session>);
}

/** Show the banner over `row`; the answer changes the row, as the live list does. */
async function show(row: Session) {
  const client = createTestQueryClient();
  client.setQueryData(sessionKeys.list(CWD), [row]);
  const transport = createMockTransport({
    getSession,
    listSessions: vi.fn(async () => [row]),
  } as never);
  const root = createRootRoute({ staticData: { header: null } });
  const session = createRoute({
    staticData: { header: null },
    getParentRoute: () => root,
    path: '/session',
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <AccountLimitBanner sessionId={SID} onSend={onSend} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([session]),
    history: createMemoryHistory({ initialEntries: [`/session?session=${SID}`] }),
  });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  await waitFor(() => expect(getSession).toHaveBeenCalled());
  return (next: Session) => act(() => client.setQueryData(sessionKeys.list(CWD), [next]));
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ selectedCwd: CWD });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAppStore.setState({ selectedCwd: null });
});

it('closes Continue in a chat that stays on a computer its agent left', async () => {
  getSession.mockResolvedValue(chat('reset-ready', STAYS));
  await show(chat('reset-ready'));
  const button = await screen.findByRole('button', { name: 'Continue' });
  await waitFor(() => expect(button).toBeDisabled());
  await userEvent.click(button);
  expect(onSend).not.toHaveBeenCalled();
});

it('reads the chat again when its wait ends, in case its agent moved meanwhile', async () => {
  getSession.mockResolvedValue(chat('waiting-reset'));
  const update = await show(chat('waiting-reset'));
  getSession.mockResolvedValue(chat('reset-ready', STAYS));
  update(chat('reset-ready'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled());
});

const TICK = { name: 'Continue automatically when it resets' };

it('offers no automatic continue before the reset, once the agent has moved', async () => {
  getSession.mockResolvedValue(chat('waiting-reset', STAYS));
  await show(chat('waiting-reset'));
  expect(await screen.findByText(/^Waiting for/, { selector: '[aria-hidden]' })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('checkbox', TICK)).not.toBeInTheDocument());
});

it('takes the tick away in an open window within a minute of the move', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  getSession.mockResolvedValue(chat('waiting-reset'));
  await show(chat('waiting-reset'));
  expect(await screen.findByRole('checkbox', TICK)).toBeChecked();
  getSession.mockResolvedValue(chat('waiting-reset', STAYS));
  await act(() => vi.advanceTimersByTimeAsync(61_000));
  await waitFor(() => expect(screen.queryByRole('checkbox', TICK)).not.toBeInTheDocument());
});

it('leaves Continue open while the agent is still there', async () => {
  getSession.mockResolvedValue(chat('reset-ready'));
  await show(chat('reset-ready'));
  const button = await screen.findByRole('button', { name: 'Continue' });
  await userEvent.click(button);
  expect(onSend).toHaveBeenCalledOnce();
});
