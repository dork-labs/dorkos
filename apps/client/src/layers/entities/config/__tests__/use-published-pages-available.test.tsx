/**
 * @vitest-environment jsdom
 */
/**
 * Whether published pages can show (DOR-5779, DOR-5780): a room's Pages tab and
 * an agent's Published pages row hide when the feature is off or there is no
 * DorkOS Publish account.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { usePublishedPagesAvailable } from '../model/use-published-pages-available';

/** Read the answer with published pages on or off, over this page list. */
function read(on: boolean, listPages: Transport['listPages']) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue({ publishedPages: { enabled: on } }),
    listPages,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { ...renderHook(() => usePublishedPagesAvailable(), { wrapper }), queryClient };
}

const pages = () => vi.fn().mockResolvedValue({ items: [], nextCursor: null });

describe('usePublishedPagesAvailable', () => {
  it('is yes once DorkOS Publish answers with an account', async () => {
    const { result } = read(true, pages());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('is no while published pages are off, and never asks DorkOS Publish', async () => {
    const listPages = pages();
    const { result } = read(false, listPages);
    await waitFor(() => expect(result.current).toBe(false));
    expect(listPages).not.toHaveBeenCalled();
  });

  it('is no when there is no DorkOS Publish account', async () => {
    const noAccount = Object.assign(new Error('no account'), {
      status: 503,
      code: 'publishing_unavailable',
      body: { reason: 'no_account' },
    });
    const { result, queryClient } = read(true, vi.fn().mockRejectedValue(noAccount));
    // Wait for DorkOS Publish's answer, not the "still asking" no before it.
    await waitFor(() =>
      expect(queryClient.getQueryState(['published-pages', 'available'])?.status).toBe('error')
    );
    expect(result.current).toBe(false);
  });
});
