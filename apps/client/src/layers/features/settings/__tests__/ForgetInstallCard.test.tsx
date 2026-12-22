/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { TelemetryForgetStatus } from '@dorkos/shared/telemetry-forget';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { ForgetInstallCard } from '../ui/privacy/ForgetInstallCard';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// Radix pieces read matchMedia.
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const ON: TelemetryForgetStatus = { available: true, linked: false, forgottenAt: null };

/** The card over a mock transport answering `status`, with any forget answer given. */
function renderCard(status: TelemetryForgetStatus, overrides: Partial<Transport> = {}) {
  const transport = createMockTransport({
    getTelemetryForgetStatus: vi.fn().mockResolvedValue(status),
    ...overrides,
  });
  const { container } = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider transport={transport}>
        <ForgetInstallCard />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, container };
}

describe('ForgetInstallCard', () => {
  it('draws nothing while the build does not offer it', async () => {
    const { transport, container } = renderCard({ ...ON, available: false });
    await waitFor(() => expect(transport.getTelemetryForgetStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the row and its button when offered', async () => {
    renderCard(ON);
    expect(await screen.findByText('Forget this install')).toBeInTheDocument();
    expect(
      screen.getByText('Get a new anonymous id. dorkos.ai deletes this computer’s past usage data.')
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Forget…' });
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it('turns the button off, still focusable, while linked to an account', async () => {
    renderCard({ ...ON, linked: true });
    const button = await screen.findByRole('button', { name: 'Forget…' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      'Not available while this computer is linked to a DorkOS account. Its usage data stays until you delete the account (Settings › DorkOS account).'
    );

    await userEvent.click(button);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('asks first, with focus on Cancel', async () => {
    renderCard(ON);
    await userEvent.click(await screen.findByRole('button', { name: 'Forget…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('Forget this install?');
    expect(
      screen.getByText('You get a new anonymous id. dorkos.ai deletes past usage data.')
    ).toBeInTheDocument();
    expect(screen.getByText('Deleting can take several days or more.')).toBeInTheDocument();
    expect(
      screen.getByText('Your chats and the usage history on this computer stay.')
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('closes, toasts and shows the forgotten line on success', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Local noon, so the date reads the same in every time zone.
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const forgottenAt = new Date(2026, 11, 18, 12).toISOString();
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce(ON)
      .mockResolvedValue({ ...ON, forgottenAt });
    renderCard(ON, {
      getTelemetryForgetStatus: getStatus,
      forgetTelemetryInstall: vi.fn().mockResolvedValue({ ok: true, forgottenAt }),
    });

    await userEvent.click(await screen.findByRole('button', { name: 'Forget…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Forget this install' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith('This install is forgotten.');
    expect(
      await screen.findByText(
        'Forgotten on Dec 18. Old data can take several days or more to delete.'
      )
    ).toBeInTheDocument();
  });

  it('stays open with an inline error, and no toast, when the forget is refused', async () => {
    renderCard(ON, {
      forgetTelemetryInstall: vi.fn().mockResolvedValue({ ok: false, reason: 'unreachable' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Forget…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Forget this install' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t reach dorkos.ai. Nothing changed. Try again.'
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByText(/Forgotten on/)).not.toBeInTheDocument();
  });

  it('says dorkos.ai cannot forget yet, not that it was unreachable, when it answers unavailable', async () => {
    renderCard(ON, {
      forgetTelemetryInstall: vi.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Forget…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Forget this install' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'dorkos.ai can’t forget this install right now. Nothing changed. Try again later.'
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('drops the deleting promise once 9 days have passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 20, 12));
    renderCard({ ...ON, forgottenAt: new Date(2026, 11, 10, 12).toISOString() });
    expect(await screen.findByText('Forgotten on Dec 10.')).toBeInTheDocument();
  });
});
