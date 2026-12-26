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

/** A build that can forget a linked computer too; the switch-off tests turn that off. */
const ON: TelemetryForgetStatus = {
  available: true,
  linkedAvailable: true,
  account: 'none',
  forgottenAt: null,
};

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
    renderCard({ ...ON, linkedAvailable: false });
    expect(await screen.findByText('Forget this install')).toBeInTheDocument();
    expect(
      screen.getByText('Get a new anonymous id. dorkos.ai deletes this computer’s past usage data.')
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Forget…' });
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it.each(['linked', 'was_linked', 'linking'] as const)(
    'turns the button off when %s, while linked computers can’t be forgotten',
    async (account) => {
      renderCard({ ...ON, linkedAvailable: false, account });
      const button = await screen.findByRole('button', { name: 'Forget…' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(
        'Not available while this computer is linked to a DorkOS account. Its usage data stays until you delete the account (Settings › DorkOS account).'
      );
      // Nothing about the account path shows.
      expect(document.body).not.toHaveTextContent('removed from your account');

      await userEvent.click(button);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    }
  );

  it.each([
    ['linking', 'A link to a DorkOS account is waiting for approval. Finish or cancel it first.'],
    [
      'was_linked',
      'This computer was linked to a DorkOS account, but isn’t now. Link it to that account again to use this (Settings › DorkOS account).',
    ],
  ] as const)('turns the button off, still focusable, when %s', async (account, line) => {
    renderCard({ ...ON, account });
    const button = await screen.findByRole('button', { name: 'Forget…' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription(line);

    await userEvent.click(button);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('never says dorkos.ai deletes the data of a computer that was linked once', async () => {
    renderCard({ ...ON, account: 'was_linked' });
    expect(await screen.findByText(/removed from your account/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('dorkos.ai');
  });

  it('offers it to a linked computer, in words about the account and never dorkos.ai', async () => {
    renderCard({ ...ON, account: 'linked' });
    const button = await screen.findByRole('button', { name: 'Forget…' });
    expect(button).not.toHaveAttribute('aria-disabled');
    await userEvent.click(button);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('This computer’s usage events leave your account.');
    // What stays is said before the person confirms.
    expect(dialog).toHaveTextContent('Daily ping and install records stay.');
    expect(dialog).toHaveTextContent('Its saved facts, such as system and app version, stay too.');
    // What came before the link is not promised.
    expect(dialog).toHaveTextContent('Usage events from before you linked may stay.');
    expect(document.body).not.toHaveTextContent('dorkos.ai');
  });

  it.each([
    [
      'not_linked',
      [
        'Use Link again in Settings › DorkOS account, then forget this install.',
        'If you use remote access through your account, linking again turns it off.',
      ],
    ],
    [
      'not_linked_sharing_off',
      [
        'Turn on feature-usage events and “Link usage data to your account” in Privacy & data.',
        'If you use remote access through your account, linking again turns it off.',
      ],
    ],
    [
      'key_refused',
      [
        'Your DorkOS account didn’t accept this computer. Nothing was forgotten.',
        'Use Link again in Settings › DorkOS account, then forget this install.',
        'If you use remote access through your account, linking again turns it off.',
      ],
    ],
    ['not_tied', ['isn’t tied to your account.', 'There’s nothing there to remove.']],
    ['rate_limited', ['Too many tries. Nothing changed. Try again later.']],
    ['unavailable', ['Linked computers can’t be forgotten yet. Nothing changed.']],
    ['unreachable', ['Couldn’t confirm this with your DorkOS account.', 'Try again.']],
  ] as const)('says what to do when a linked computer is answered %s', async (reason, lines) => {
    renderCard(
      { ...ON, account: 'linked' },
      { forgetTelemetryInstall: vi.fn().mockResolvedValue({ ok: false, reason }) }
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Forget…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Forget this install' }));

    const alert = await screen.findByRole('alert');
    for (const line of lines) expect(alert).toHaveTextContent(line);
    // With no clear answer the account may have taken it, so that one never says nothing changed.
    if (reason === 'unreachable') expect(alert).not.toHaveTextContent('Nothing changed');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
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
