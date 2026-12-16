// @vitest-environment jsdom
/**
 * The Published pages screen reads the graduated setting (DOR-5302, 0.153.2),
 * not the Experiments list: off, it sends a person to the Control Center.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ServerConfig } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider, useAppStore } from '@/layers/shared/model';

import { PublishedPagesPage } from '../ui/PublishedPagesPage';

/** The screen over a config answer. */
function renderWith(config: Partial<ServerConfig>) {
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue(config as ServerConfig),
    listPages: vi.fn().mockResolvedValue({ pages: [], nextCursor: null }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    );
  }
  render(<PublishedPagesPage />, { wrapper: Wrapper });
  return transport;
}

afterEach(() => {
  cleanup();
  useAppStore.getState().setControlCenterOpen(false);
});

describe('PublishedPagesPage', () => {
  it('lists the pages when Published pages is on', async () => {
    // Purpose: fails if the screen still reads the Experiments list.
    const transport = renderWith({ publishedPages: { enabled: true }, experiments: [] });
    await waitFor(() => expect(transport.listPages).toHaveBeenCalled());
    expect(screen.queryByText('Published pages is off')).not.toBeInTheDocument();
  });

  it('says it is off and opens the Control Center when a person has it off', async () => {
    // Purpose: fails if the off state still points at Settings → Experiments.
    renderWith({ publishedPages: { enabled: false } });
    expect(await screen.findByText('Published pages is off')).toBeInTheDocument();
    expect(screen.getByText('Turn it on in the Control Center.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Control Center' }));
    expect(useAppStore.getState().controlCenterOpen).toBe(true);
  });
});
