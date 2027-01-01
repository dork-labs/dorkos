// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { afterEach, expect, it, vi } from 'vitest';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { beginSessionNavigation, useContinueOnRuntime } from '@/layers/entities/session';
import { useLimitBanner } from '../model/use-limit-banner';

const navigate = vi.fn();
const router = { state: { location: { pathname: '/session', search: { session: 'first' } } } };
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => router,
  useSearch: () => router.state.location.search,
  useNavigate: () => navigate,
}));

afterEach(() => {
  navigate.mockClear();
  router.state.location.search.session = 'first';
  useAppStore.getState().setPendingRuntime(null);
});

it.each([
  ['credits', 'current'],
  ['credits', 'left'],
  ['credits', 'late refusal'],
  ['runtime', 'current'],
  ['runtime', 'left'],
  ['runtime', 'newer click during folder lookup'],
] as const)('continues on %s with the original chat %s', async (kind, situation) => {
  const transport = createMockTransport();
  const client = createTestQueryClient();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const moved = { sessionId: 'moved', runtime: 'doe', cwd: '/fixture' };
  const atFolder = situation === 'newer click during folder lookup';
  vi.mocked(transport.continueSession).mockImplementation(async () => {
    await gate;
    if (situation === 'late refusal') throw new Error('Original session refused');
    return { sessionId: moved.sessionId };
  });
  vi.mocked(transport.continueOnRuntime).mockImplementation(async () => {
    if (!atFolder) await gate;
    return moved;
  });
  vi.mocked(transport.createSessionLocation).mockImplementation(async () => {
    await gate;
    return { id: 'target' };
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { result, unmount, rerender } = renderHook(
    (id: string) => ({
      account: useLimitBanner(id),
      runtime: useContinueOnRuntime(id),
    }),
    {
      initialProps: 'first',
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <TransportProvider transport={transport}>{children}</TransportProvider>
        </QueryClientProvider>
      ),
    }
  );
  act(() => {
    if (kind === 'credits') result.current.account.continueOn({ account: 'dorkos-credits' });
    else result.current.runtime.start('doe', vi.fn());
  });
  await waitFor(() => {
    expect(
      kind === 'credits' ? result.current.account.pending : result.current.runtime.isPending
    ).toBe(true);
    if (atFolder) expect(transport.createSessionLocation).toHaveBeenCalled();
  });
  if (situation === 'left' || situation === 'late refusal') {
    router.state.location.search.session = 'other';
    rerender('other');
  }
  if (atFolder) beginSessionNavigation(() => router.state.location);
  await act(async () => {
    finish();
    await gate;
  });
  await waitFor(() => {
    expect(result.current.account.pending || result.current.runtime.isPending).toBe(false);
  });
  expect(transport.allocateSession).not.toHaveBeenCalled();
  if (kind === 'runtime') {
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chat-links', 'first'] });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['chat-links', 'other'] });
  }
  expect(result.current.account.failure).toBeNull();
  expect(navigate).toHaveBeenCalledTimes(situation === 'current' ? 1 : 0);
  expect(useAppStore.getState().pendingRuntime).toEqual(
    kind === 'runtime' && situation === 'current' ? { sessionId: 'moved', type: 'doe' } : null
  );
  unmount();
});
