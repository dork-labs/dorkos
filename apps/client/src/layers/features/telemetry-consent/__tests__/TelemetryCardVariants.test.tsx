/**
 * @vitest-environment jsdom
 */
/**
 * The informing and explicit-choice first-run cards (ADR 261122-133041): their
 * words, what each button writes, and that a render reports once, never from
 * an automated page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { Dialog, DialogContent } from '@/layers/shared/ui';
import { TransportProvider } from '@/layers/shared/model';

import { TelemetryChoiceMoment, TelemetryInformMoment } from '../index';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCard(card: ReactNode) {
  const transport = createMockTransport();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <Dialog open>
          <DialogContent>{card}</DialogContent>
        </Dialog>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

const OFF = {
  telemetry: {
    install: false,
    heartbeat: false,
    usage: false,
    linkAnalyticsToAccount: false,
    userHasDecided: true,
  },
};

describe('TelemetryInformMoment', () => {
  it('says sharing is on, discloses the account link, and reports its render once', async () => {
    const transport = renderCard(<TelemetryInformMoment onClose={vi.fn()} linkTurnedOff={false} />);
    expect(screen.getByText('DorkOS shares anonymous usage data')).toBeInTheDocument();
    expect(
      screen.getByText('If you link a DorkOS account, this data is joined to it.')
    ).toBeInTheDocument();
    await waitFor(() => expect(transport.reportTelemetryCardShown).toHaveBeenCalledTimes(1));
  });

  it('turns everything off in one click, the account link included', async () => {
    const onClose = vi.fn();
    const transport = renderCard(<TelemetryInformMoment onClose={onClose} linkTurnedOff={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off sharing' }));
    await waitFor(() => expect(transport.updateConfig).toHaveBeenCalledWith(OFF));
  });

  it('closes on "Got it" without writing anything', () => {
    const onClose = vi.fn();
    const transport = renderCard(<TelemetryInformMoment onClose={onClose} linkTurnedOff={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(transport.updateConfig).not.toHaveBeenCalled();
  });

  it('shows a stored no to linking as off', () => {
    renderCard(<TelemetryInformMoment onClose={vi.fn()} linkTurnedOff />);
    expect(
      screen.getByText('Not joined to your DorkOS account. You turned that off.')
    ).toBeInTheDocument();
  });

  it('does not report from an automated page', async () => {
    vi.stubGlobal('navigator', { ...navigator, webdriver: true, language: 'en-US' });
    const transport = renderCard(<TelemetryInformMoment onClose={vi.fn()} linkTurnedOff={false} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transport.reportTelemetryCardShown).not.toHaveBeenCalled();
  });
});

describe('TelemetryChoiceMoment', () => {
  it('asks with two equal buttons and says nothing is sent until then', async () => {
    const transport = renderCard(<TelemetryChoiceMoment linkTurnedOff={false} />);
    expect(screen.getByText('Share anonymous usage data?')).toBeInTheDocument();
    expect(screen.getByText('Nothing is sent until you choose.')).toBeInTheDocument();
    const decline = screen.getByRole('button', { name: 'Don’t share' });
    const share = screen.getByRole('button', { name: 'Share' });
    expect(decline.className).toBe(share.className);
    await waitFor(() => expect(transport.reportTelemetryCardShown).toHaveBeenCalledTimes(1));
  });

  it('shares the three channels, or declines with the account link off too', async () => {
    const transport = renderCard(<TelemetryChoiceMoment linkTurnedOff={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        telemetry: { install: true, heartbeat: true, usage: true, userHasDecided: true },
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Don’t share' }));
    await waitFor(() => expect(transport.updateConfig).toHaveBeenCalledWith(OFF));
  });
});
