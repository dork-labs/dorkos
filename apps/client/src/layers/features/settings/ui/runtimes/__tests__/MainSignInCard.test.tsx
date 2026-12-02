/**
 * @vitest-environment jsdom
 */
/**
 * The main sign-in switch (DOR-5190): it shows the server's setting and writes
 * only `runtimes.agentsUseMainSignIn` when a person turns it on.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import type { ServerConfig } from '@dorkos/shared/schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { MainSignInCard } from '../MainSignInCard';

afterEach(cleanup);

describe('MainSignInCard', () => {
  it('shows the switch off, and writes only the one setting when turned on', async () => {
    const transport = createMockTransport();
    vi.mocked(transport.getConfig).mockResolvedValue({
      agentsUseMainSignIn: false,
    } as ServerConfig);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <MainSignInCard />
        </TransportProvider>
      </QueryClientProvider>
    );

    const toggle = await screen.findByRole('switch', {
      name: 'Let agents move onto your main sign-in',
    });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        runtimes: { agentsUseMainSignIn: true },
      })
    );
  });
});
