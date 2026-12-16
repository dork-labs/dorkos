/**
 * @vitest-environment jsdom
 */
/**
 * Closing the explicit-choice sharing card (ADR 261122-133041) is not an
 * answer: the ✕ button and Esc take it down without writing the config, so
 * `userHasDecided` stays unset, nothing is sent, and the card is owed again
 * on the next launch. Through the real rail, collector and config hooks; only
 * the Transport is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';

import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { MomentHost } from '@/layers/widgets/moments';

/**
 * A config the server confirmed this launch: onboarding done, the trust notice
 * already seen (it outranks this card), and the choice owed.
 */
const CONFIG = {
  onboarding: { completedAt: '2026-08-01T10:00:00.000Z', dismissedAt: null },
  ui: { trustNoticeSeenAt: '2026-08-01T10:00:00.000Z' },
  telemetry: { userHasDecided: false, channelDefault: 'choice', channelNotice: null },
};

/** One app launch: a fresh rail and query cache over the same transport. */
function launch(transport: ReturnType<typeof createMockTransport>) {
  useAppStore.setState({ momentShownThisLaunch: false });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <MomentHost />
      </TransportProvider>
    </QueryClientProvider>
  );
}

let transport: ReturnType<typeof createMockTransport>;
beforeEach(() => {
  transport = createMockTransport();
  vi.mocked(transport.getConfig).mockResolvedValue(CONFIG as never);
});
afterEach(cleanup);

describe('closing the explicit-choice card', () => {
  it.each([
    [
      'the ✕ button',
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: /close/i })),
    ],
    ['Esc', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('with %s records no answer, and the card is owed again next launch', async (_how, close) => {
    const user = userEvent.setup();
    const first = launch(transport);
    expect(await screen.findByText('Share anonymous usage data?')).toBeInTheDocument();

    await close(user);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(transport.updateConfig).not.toHaveBeenCalled();
    first.unmount();

    launch(transport);
    expect(await screen.findByText('Share anonymous usage data?')).toBeInTheDocument();
    expect(transport.updateConfig).not.toHaveBeenCalled();
  });
});
