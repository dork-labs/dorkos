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
      screen.getByText('Sharing includes tying this data to your DorkOS account, if you link one.')
    ).toBeInTheDocument();
    await waitFor(() => expect(transport.reportTelemetryCardShown).toHaveBeenCalledTimes(1));
  });

  it('turns everything off in one click, the account link included', async () => {
    const onClose = vi.fn();
    const transport = renderCard(<TelemetryInformMoment onClose={onClose} linkTurnedOff={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off sharing' }));
    await waitFor(() => expect(transport.updateConfig).toHaveBeenCalledWith(OFF));
  });

  it('shows a failed turn-off as a notice, not an error', async () => {
    const transport = renderCard(<TelemetryInformMoment onClose={vi.fn()} linkTurnedOff={false} />);
    vi.mocked(transport.updateConfig).mockRejectedValue(new Error('500'));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off sharing' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t turn it off. Try again.');
    expect(alert).toHaveClass('text-status-warning-fg');
    expect(alert).not.toHaveClass('text-destructive');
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
      screen.getByText('Not tied to your DorkOS account. You turned that off.')
    ).toBeInTheDocument();
  });

  it('says nothing about linking when the file turns feature use off', () => {
    renderCard(
      <TelemetryInformMoment
        onClose={vi.fn()}
        linkTurnedOff={false}
        facts={{ repeated: false, keptOff: ['usage'] }}
      />
    );
    expect(screen.getByText(/Off in your config\.json.*feature use/)).toBeInTheDocument();
    expect(screen.queryByText(/DorkOS account/)).not.toBeInTheDocument();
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
    expect(screen.getByText('Nothing is sent until you choose.', { selector: 'p' })).toBeVisible();
    const decline = screen.getByRole('button', { name: 'Don’t share' });
    const share = screen.getByRole('button', { name: 'Share' });
    expect(decline.className).toBe(share.className);
    await waitFor(() => expect(transport.reportTelemetryCardShown).toHaveBeenCalledTimes(1));
  });

  it('announces that nothing is sent with the dialog itself', () => {
    renderCard(<TelemetryChoiceMoment linkTurnedOff={false} />);
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      /Never your prompts, code or files\. Nothing is sent until you choose\.$/
    );
  });

  it('shows a failed save as a notice, not an error', async () => {
    const transport = renderCard(<TelemetryChoiceMoment linkTurnedOff={false} />);
    vi.mocked(transport.updateConfig).mockRejectedValue(new Error('500'));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t save your choice. Try again.');
    expect(alert).toHaveClass('text-status-warning-fg');
    expect(alert).not.toHaveClass('text-destructive');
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

describe('the payload links (DOR-5052)', () => {
  it('gives See what’s sent and Full contract at least the 24px target floor', () => {
    renderCard(<TelemetryChoiceMoment linkTurnedOff={false} />);
    expect(screen.getByRole('button', { name: /See what’s sent/ })).toHaveClass('min-h-6');
    expect(screen.getByRole('link', { name: 'Full contract' })).toHaveClass(
      'inline-flex',
      'min-h-6',
      'items-center'
    );
  });
});
