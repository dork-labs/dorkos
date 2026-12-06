/**
 * @vitest-environment jsdom
 *
 * A transcript notice can outlive the selection that produced it (DOR-1692).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TransportProvider } from '@/layers/shared/model';
import { createMockSession, createMockTransport } from '@dorkos/test-utils/mock-factories';
import { useSessionStatus } from '../use-session-status';
import { sessionKeys } from '../../../api/query-keys';
import {
  useSessionStreamStore,
  DEFAULT_SESSION_STREAM_STATE,
} from '../../stream/session-stream-store';

vi.mock('@/layers/shared/model', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/layers/shared/model')>();
  return {
    ...original,
    useAppStore: (selector?: (s: Record<string, unknown>) => unknown) => {
      const state = { selectedCwd: '/test/cwd', pendingAccount: null };
      return selector ? selector(state) : state;
    },
  };
});

const SESSION_ID = '11111111-1111-4111-8111-111111111111';

function wrapper(
  transport: ReturnType<typeof createMockTransport>,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
}

function withHistoryNotice(from: string, to: string) {
  useSessionStreamStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [SESSION_ID]: {
        ...DEFAULT_SESSION_STREAM_STATE,
        messages: [
          {
            id: 'model-substituted-3',
            role: 'assistant',
            content: '',
            parts: [
              {
                type: 'model_substituted',
                from,
                fromName: 'Opus',
                to,
                toName: 'Suggested',
                reason: 'credits-not-covered',
              },
            ],
          },
        ],
      },
    },
  }));
}

describe('useSessionStatus with a model notice', () => {
  beforeEach(() => {
    useSessionStreamStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it('shows the saved choice on reopen, even when it matches the original model in the notice', async () => {
    withHistoryNotice('opus', 'md_suggested');
    const transport = createMockTransport({
      getSession: vi.fn().mockResolvedValue(createMockSession({ id: SESSION_ID, model: 'opus' })),
    });
    const live = { sessionId: SESSION_ID, model: 'md_live' };
    const { result, rerender } = renderHook(
      (streaming) => useSessionStatus(SESSION_ID, live, streaming, 'claude-code'),
      { wrapper: wrapper(transport), initialProps: false }
    );
    await waitFor(() => expect(result.current.model).toBe('opus'));
    rerender(true);
    expect(result.current.model).toBe('md_live');
    rerender(false);
    expect(result.current.model).toBe('opus');
  });

  it('keeps a confirmed menu choice when a refresh from an earlier turn returns late', async () => {
    withHistoryNotice('opus', 'md_suggested');
    const queryClient = new QueryClient();
    const saved = createMockSession({ id: SESSION_ID, model: 'md_suggested' });
    let finish!: () => void;
    const delayed = new Promise<typeof saved>((resolve) => {
      finish = () => resolve(saved);
    });
    const getSession = vi.fn().mockResolvedValue(saved);
    const transport = createMockTransport({
      getSession,
      updateSession: vi.fn().mockResolvedValue({ ...saved, model: 'md_other' }),
    });
    const { result } = renderHook(() => useSessionStatus(SESSION_ID, null, false, 'claude-code'), {
      wrapper: wrapper(transport, queryClient),
    });
    await waitFor(() => expect(result.current.model).toBe('md_suggested'));
    getSession.mockReturnValue(delayed);
    const refresh = queryClient.invalidateQueries({ queryKey: sessionKeys.bySession(SESSION_ID) });
    await act(async () => {
      await result.current.updateSession({ model: 'md_other' });
    });
    await waitFor(() => expect(result.current.model).toBe('md_other'));
    await act(async () => {
      finish();
      await refresh;
    });
    for (const [, row] of queryClient.getQueriesData<typeof saved>({
      queryKey: sessionKeys.bySession(SESSION_ID),
    })) {
      expect(row?.model).toBe('md_other');
    }
  });
});
