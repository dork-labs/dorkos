/**
 * @vitest-environment jsdom
 *
 * The account-link box starts from the link in force, and withdrawing a stored
 * "yes" is saved before the link starts (DOR-4999).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import { TransportProvider } from '@/layers/shared/model';
import { CloudLinkPanel } from '../ui/CloudLinkPanel';

function renderPanel(transport: Transport) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <CloudLinkPanel signedOut={<p>What an account adds here</p>}>
          <p>Plan sections</p>
        </CloudLinkPanel>
      </TransportProvider>
    </QueryClientProvider>
  );
}

describe('CloudLinkPanel account-link box', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('starts checked from a stored yes, and saves an untick before the link starts', async () => {
    const user = userEvent.setup();
    const transport = createMockTransport();
    const base = await transport.getConfig();
    vi.mocked(transport.getConfig).mockResolvedValue({
      ...base,
      telemetry: {
        userHasDecided: true,
        install: false,
        heartbeat: false,
        errorReporting: false,
        linkAnalyticsToAccount: true,
      },
    });
    vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({
      state: 'idle',
      suggestedDeviceName: 'Linux 4F2',
    });
    vi.mocked(transport.startCloudLink).mockResolvedValue({
      userCode: 'WXYZ7890',
      verificationUri: 'https://dorkos.ai/activate',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    });
    renderPanel(transport);

    const checkbox = await screen.findByRole('checkbox', {
      name: /link usage counts to your account/i,
    });
    await waitFor(() => expect(checkbox).toBeChecked());

    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: /link this computer/i }));

    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        telemetry: { linkAnalyticsToAccount: false },
      })
    );
    const writeOrder = vi.mocked(transport.updateConfig).mock.invocationCallOrder[0];
    const linkOrder = vi.mocked(transport.startCloudLink).mock.invocationCallOrder[0];
    expect(writeOrder).toBeLessThan(linkOrder);
  });
});
