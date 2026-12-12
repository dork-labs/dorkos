// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockSession, createMockTransport } from '@dorkos/test-utils/mock-factories';
import { afterEach, expect, it, vi } from 'vitest';
import type { PendingSessionStart } from '@/layers/entities/session';
import { errorFromReading } from '@/layers/shared/lib/response-error';
import { TransportProvider } from '@/layers/shared/model';
import { PendingStartPage } from '../ui/PendingStartPage';

const start: PendingSessionStart = {
  sessionId: 'mini-app-chat',
  runId: '01M8ZTWNMWH3GTS6QW70N5S4YW',
  state: 'starting',
};

function pending(state: PendingSessionStart['state']) {
  return errorFromReading({
    status: 409,
    code: 'session_start_pending',
    message: 'Starting chat',
    body: { runId: start.runId, startState: state },
  });
}

function mount(transport: ReturnType<typeof createMockTransport>, onReady = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <PendingStartPage start={start} onReady={onReady} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return queryClient;
}

afterEach(cleanup);

it('stops only the queued original and waits for the computer to confirm', async () => {
  const transport = createMockTransport();
  vi.mocked(transport.getSession).mockRejectedValue(pending('starting'));
  vi.mocked(transport.interruptSession).mockResolvedValue({
    receipt: { outcome: 'unconfirmed', runtime: 'unknown' },
    cancelledQueued: [],
    pendingConfirmation: true,
  });
  const queryClient = mount(transport);
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(transport.interruptSession).toHaveBeenCalledExactlyOnceWith(start.sessionId, start.runId);
  expect(await screen.findByText('Waiting for the computer to confirm.')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Chat stopped' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

  vi.mocked(transport.getSession).mockRejectedValue(pending('stopped'));
  await act(() => queryClient.invalidateQueries());
  expect(await screen.findByRole('heading', { name: 'Chat stopped' })).toBeTruthy();
});

it('asks the same route to open once a real session can be read', async () => {
  const transport = createMockTransport();
  const onReady = vi.fn();
  vi.mocked(transport.getSession).mockResolvedValue(createMockSession({ id: start.sessionId }));
  mount(transport, onReady);
  await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  expect(transport.getSession).toHaveBeenCalledExactlyOnceWith(start.sessionId);
});
