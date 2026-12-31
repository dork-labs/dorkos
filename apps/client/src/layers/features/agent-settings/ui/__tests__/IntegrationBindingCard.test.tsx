// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { TooltipProvider } from '@/layers/shared/ui';
import type { AdapterBinding } from '@dorkos/shared/relay-schemas';
import { IntegrationBindingCard } from '../IntegrationBindingCard';
import type { CardAdapterState } from '../IntegrationBindingCard';

// Mock AdapterIcon to avoid logo resolution in tests. `ADAPTER_STATE_DOT_CLASS`
// mirrors its real values (STATUS_TONE_DOT + STATUS_DOT_PULSE) rather than a
// hand-picked palette, so a selector this suite queries for is a class the app
// actually paints, not a fiction the real component stopped emitting.
vi.mock('@/layers/features/relay', () => ({
  AdapterIcon: ({ adapterType }: { adapterType?: string }) => (
    <span data-testid="adapter-icon" data-adapter-type={adapterType} />
  ),
  ADAPTER_STATE_DOT_CLASS: {
    connected: 'bg-status-success',
    disconnected: 'bg-muted-foreground',
    error: 'bg-status-error',
    starting: 'bg-status-warning-dot motion-safe:animate-pulse',
    stopping: 'bg-status-warning-dot motion-safe:animate-pulse',
    reconnecting: 'bg-status-warning-dot motion-safe:animate-pulse',
  },
}));

// Mock formatRelativeTime so tests are time-independent. A hoisted handle lets
// the tick test change the relative label across the 60s interval.
const { mockFormatRelativeTime } = vi.hoisted(() => ({
  mockFormatRelativeTime: vi.fn(() => '5m ago'),
}));
// We mock the source module so the barrel re-export picks it up without disrupting cn/other utils.
vi.mock('@/layers/shared/lib/session-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/layers/shared/lib/session-utils')>();
  return {
    ...actual,
    formatRelativeTime: mockFormatRelativeTime,
  };
});

// --- Test fixtures ---

function makeBinding(overrides: Partial<AdapterBinding> = {}): AdapterBinding {
  return {
    id: 'b-001',
    adapterId: 'telegram-1',
    agentId: 'agent-001',
    sessionStrategy: 'per-chat',
    label: '',
    permissionMode: 'acceptEdits',
    enabled: true,
    canInitiate: false,
    canReply: true,
    canReceive: true,
    notifyOnTaskComplete: true,
    bridge: 'off',
    roomId: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderCard(props: Partial<React.ComponentProps<typeof IntegrationBindingCard>> = {}) {
  const defaultProps: React.ComponentProps<typeof IntegrationBindingCard> = {
    binding: makeBinding(),
    integrationName: 'Telegram',
    integrationAdapterType: 'telegram',
    adapterState: 'connected',
    onTogglePause: vi.fn(),
    onTest: vi.fn().mockResolvedValue({ ok: true, resolved: true, latencyMs: 42 }),
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    ...props,
  };
  const { container } = render(
    <TooltipProvider>
      <IntegrationBindingCard {...defaultProps} />
    </TooltipProvider>
  );
  return { view: within(container), container, props: defaultProps };
}

// --- Tests ---

describe('IntegrationBindingCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFormatRelativeTime.mockReturnValue('5m ago');
  });

  it('renders integration name as primary text', () => {
    const { view } = renderCard();
    expect(view.getByText('Telegram')).toBeInTheDocument();
  });

  it('renders integration name + chat display name, joined by a middot, when chatDisplayName provided', () => {
    const { view } = renderCard({ chatDisplayName: 'Dev chat' });
    expect(view.getByText('Telegram · Dev chat')).toBeInTheDocument();
  });

  it('renders AdapterIcon with integrationAdapterType', () => {
    const { view } = renderCard({ integrationAdapterType: 'telegram' });
    const icon = view.getByTestId('adapter-icon');
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('data-adapter-type', 'telegram');
  });

  it('renders preview sentence from buildPreviewSentence', () => {
    const { view } = renderCard();
    expect(view.getByText('One shared chat per group or channel')).toBeInTheDocument();
  });

  it('says a saved chat type gets no messages, and what to choose', () => {
    renderCard({ binding: makeBinding({ channelType: 'channel' }) });
    expect(
      screen.getByText(/gets no messages\. Edit it and set Chat type to Group/)
    ).toBeInTheDocument();
  });

  it('never renders raw sessionStrategy text', () => {
    const { view } = renderCard({ binding: makeBinding({ sessionStrategy: 'per-chat' }) });
    expect(view.queryByText('per-chat')).not.toBeInTheDocument();
  });

  it('never renders raw chatId text', () => {
    const { view } = renderCard({ binding: makeBinding({ chatId: '-100123456' }) });
    expect(view.queryByText('-100123456')).not.toBeInTheDocument();
  });

  describe('status dot overlay', () => {
    it('shows green dot when connected', () => {
      const { container } = renderCard({ adapterState: 'connected' });
      expect(container.querySelector('.bg-status-success')).toBeInTheDocument();
    });

    it('shows amber dot when disconnected (dropped binding warrants attention)', () => {
      const { container } = renderCard({ adapterState: 'disconnected' });
      expect(container.querySelector('.bg-status-warning-dot')).toBeInTheDocument();
      // Held state, not a transition — it must NOT wear the pulse 'connecting' does.
      expect(container.querySelector('.motion-safe\\:animate-pulse')).not.toBeInTheDocument();
    });

    it('shows red dot when error', () => {
      const { container } = renderCard({ adapterState: 'error' });
      expect(container.querySelector('.bg-status-error')).toBeInTheDocument();
    });

    it('shows amber pulse dot when connecting', () => {
      const { container } = renderCard({ adapterState: 'connecting' });
      expect(container.querySelector('.bg-status-warning-dot')).toBeInTheDocument();
      expect(container.querySelector('.motion-safe\\:animate-pulse')).toBeInTheDocument();
    });
  });

  describe('error state', () => {
    it('shows error message (not preview sentence) when adapter is in error state', () => {
      const { view } = renderCard({
        adapterState: 'error',
        errorMessage: 'Connection refused',
      });
      expect(view.getByText('Connection refused')).toBeInTheDocument();
      expect(view.queryByText('One shared chat per group or channel')).not.toBeInTheDocument();
    });

    it('does not show error message when adapter is connected', () => {
      const { view } = renderCard({
        adapterState: 'connected',
        errorMessage: 'some error',
      });
      expect(view.queryByText('some error')).not.toBeInTheDocument();
    });

    it('applies error border class when in error state', () => {
      const { container } = renderCard({ adapterState: 'error' });
      expect(container.querySelector('.border-red-500\\/50')).toBeInTheDocument();
    });
  });

  describe('Restricted pill', () => {
    it('does not show Restricted pill when all permissions are default', () => {
      const { view } = renderCard({
        binding: makeBinding({ canInitiate: false, canReply: true, canReceive: true }),
      });
      expect(view.queryByText('Restricted')).not.toBeInTheDocument();
    });

    it('shows Restricted pill when canInitiate is true', () => {
      const { view } = renderCard({ binding: makeBinding({ canInitiate: true }) });
      expect(view.getByText('Restricted')).toBeInTheDocument();
    });

    it('shows Restricted pill when canReply is false', () => {
      const { view } = renderCard({ binding: makeBinding({ canReply: false }) });
      expect(view.getByText('Restricted')).toBeInTheDocument();
    });

    it('shows Restricted pill when canReceive is false', () => {
      const { view } = renderCard({ binding: makeBinding({ canReceive: false }) });
      expect(view.getByText('Restricted')).toBeInTheDocument();
    });

    it('does not show per-permission icons (zap, message-square-off, bell-off)', () => {
      const { container } = renderCard({
        binding: makeBinding({ canInitiate: true, canReply: false, canReceive: false }),
      });
      expect(container.querySelector('.lucide-zap')).not.toBeInTheDocument();
      expect(container.querySelector('.lucide-message-square-off')).not.toBeInTheDocument();
      expect(container.querySelector('.lucide-bell-off')).not.toBeInTheDocument();
    });
  });

  describe('kebab menu actions', () => {
    it('renders an always-visible Actions button', () => {
      const { view } = renderCard();
      expect(view.getByRole('button', { name: 'Actions' })).toBeInTheDocument();
    });

    it('calls onEdit when Edit is clicked in the kebab menu', async () => {
      const user = userEvent.setup();
      const onEdit = vi.fn();
      const { view } = renderCard({ onEdit });
      // userEvent opens the Radix dropdown; fireEvent bypasses pointer-events:none on portal items
      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByText('Edit'));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it('shows remove confirmation dialog when Remove is clicked in the kebab menu', async () => {
      const user = userEvent.setup();
      const { view } = renderCard({ integrationName: 'Telegram' });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
      expect(screen.getByText('Remove the Telegram connection?')).toBeInTheDocument();
      expect(screen.getByText(/This agent stops getting messages from it./)).toBeInTheDocument();
    });

    it('calls onRemove when removal is confirmed', async () => {
      // pointerEventsCheck: 0 because the AlertDialog traps pointer-events on the rest of the DOM
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onRemove = vi.fn();
      const { view } = renderCard({ onRemove });

      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));

      const dialogContent = screen.getByRole('alertdialog');
      const confirmButton = within(dialogContent)
        .getAllByRole('button')
        .find((el) => el.textContent === 'Remove connection');
      expect(confirmButton).toBeDefined();
      fireEvent.click(confirmButton!);
      expect(onRemove).toHaveBeenCalledTimes(1);
    });

    it('does not call onRemove when Cancel is clicked in confirmation', async () => {
      // pointerEventsCheck: 0 because the AlertDialog traps pointer-events on the rest of the DOM
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onRemove = vi.fn();
      const { view } = renderCard({ onRemove });

      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));

      const dialogContent = screen.getByRole('alertdialog');
      fireEvent.click(within(dialogContent).getByText('Cancel'));
      expect(onRemove).not.toHaveBeenCalled();
    });
  });

  describe('paused state', () => {
    it('applies opacity-60 class when binding is paused', () => {
      const { container } = renderCard({ binding: makeBinding({ enabled: false }) });
      const card = container.firstElementChild as HTMLElement;
      expect(card.className).toContain('opacity-60');
    });

    it('does not apply opacity-60 when binding is active', () => {
      const { container } = renderCard({ binding: makeBinding({ enabled: true }) });
      const card = container.firstElementChild as HTMLElement;
      expect(card.className).not.toContain('opacity-60');
    });

    it('shows a "Paused" badge next to the integration name', () => {
      const { view } = renderCard({ binding: makeBinding({ enabled: false }) });
      expect(view.getByText('Paused')).toBeInTheDocument();
    });

    it('does not show "Paused" badge when active', () => {
      const { view } = renderCard({ binding: makeBinding({ enabled: true }) });
      expect(view.queryByText('Paused')).not.toBeInTheDocument();
    });

    it('shows "Paused: no messages delivered" subtitle when paused', () => {
      const { view } = renderCard({ binding: makeBinding({ enabled: false }) });
      expect(view.getByText('Paused: no messages delivered')).toBeInTheDocument();
    });

    it('shows gray status dot when paused (overrides adapter state)', () => {
      const { container } = renderCard({
        binding: makeBinding({ enabled: false }),
        adapterState: 'connected',
      });
      expect(container.querySelector('.bg-muted-foreground\\/40')).toBeInTheDocument();
      // Should NOT show green dot even though adapter is connected
      expect(container.querySelector('.bg-status-success')).not.toBeInTheDocument();
    });

    it('does not show error border when paused even with error adapter state', () => {
      const { container } = renderCard({
        binding: makeBinding({ enabled: false }),
        adapterState: 'error',
        errorMessage: 'Connection refused',
      });
      expect(container.querySelector('.border-red-500\\/50')).not.toBeInTheDocument();
    });

    it('does not show preview sentence when paused (shows paused subtitle instead)', () => {
      const { view } = renderCard({ binding: makeBinding({ enabled: false }) });
      expect(view.queryByText('One shared chat per group or channel')).not.toBeInTheDocument();
      expect(view.getByText('Paused: no messages delivered')).toBeInTheDocument();
    });
  });

  describe('activity subtitle', () => {
    it('shows "No recent activity" when lastMessageAt is not provided', () => {
      const { view } = renderCard({ lastMessageAt: undefined });
      expect(view.getByText('No recent activity')).toBeInTheDocument();
    });

    it('shows relative time when lastMessageAt is provided', () => {
      const { view } = renderCard({
        lastMessageAt: '2025-01-01T12:00:00.000Z',
      });
      // formatRelativeTime is mocked to return '5m ago', activityText lowercases it
      expect(view.getByText('Last received 5m ago')).toBeInTheDocument();
    });

    it('shows paused subtitle instead of activity when binding is paused', () => {
      const { view } = renderCard({
        binding: makeBinding({ enabled: false }),
        lastMessageAt: '2025-01-01T12:00:00.000Z',
      });
      expect(view.getByText('Paused: no messages delivered')).toBeInTheDocument();
      expect(view.queryByText(/Last received/)).not.toBeInTheDocument();
    });

    it('refreshes the "Last received" label on the 60s tick (no longer frozen)', () => {
      vi.useFakeTimers();
      try {
        mockFormatRelativeTime.mockReturnValue('5m ago');
        const { view } = renderCard({ lastMessageAt: '2025-01-01T12:00:00.000Z' });
        expect(view.getByText('Last received 5m ago')).toBeInTheDocument();

        // Wall-clock advances \u2014 the formatter now yields a newer relative label.
        mockFormatRelativeTime.mockReturnValue('6m ago');
        act(() => {
          vi.advanceTimersByTime(60_000);
        });

        expect(view.getByText('Last received 6m ago')).toBeInTheDocument();
        expect(view.queryByText('Last received 5m ago')).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('kebab menu: send test', () => {
    it('shows "Send test" menu item', async () => {
      // pointerEventsCheck: 0 — Radix DropdownMenu applies pointer-events:none during portal open
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { view } = renderCard();
      await user.click(view.getByRole('button', { name: 'Actions' }));
      expect(screen.getByText('Send test')).toBeInTheDocument();
    });

    it('calls onTest when Send test is clicked', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onTest = vi.fn().mockResolvedValue({ ok: true, resolved: true, latencyMs: 42 });
      const { view } = renderCard({ onTest });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByText('Send test'));
      expect(onTest).toHaveBeenCalledTimes(1);
    });

    it('disables Send test when binding is paused', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { view } = renderCard({ binding: makeBinding({ enabled: false }) });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      const sendTestItem = screen.getByText('Send test').closest('[role="menuitem"]');
      expect(sendTestItem).toHaveAttribute('data-disabled');
    });
  });

  describe('kebab menu: pause/resume', () => {
    it('shows "Pause" option when binding is active', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { view } = renderCard({ binding: makeBinding({ enabled: true }) });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      expect(screen.getByText('Pause')).toBeInTheDocument();
      expect(screen.queryByText('Resume')).not.toBeInTheDocument();
    });

    it('shows "Resume" option when binding is paused', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { view } = renderCard({ binding: makeBinding({ enabled: false }) });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      expect(screen.getByText('Resume')).toBeInTheDocument();
      expect(screen.queryByText('Pause')).not.toBeInTheDocument();
    });

    it('calls onTogglePause(false) when Pause is clicked on an active binding', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onTogglePause = vi.fn();
      const { view } = renderCard({
        binding: makeBinding({ enabled: true }),
        onTogglePause,
      });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByText('Pause'));
      expect(onTogglePause).toHaveBeenCalledWith(false);
    });

    it('calls onTogglePause(true) when Resume is clicked on a paused binding', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onTogglePause = vi.fn();
      const { view } = renderCard({
        binding: makeBinding({ enabled: false }),
        onTogglePause,
      });
      await user.click(view.getByRole('button', { name: 'Actions' }));
      fireEvent.click(screen.getByText('Resume'));
      expect(onTogglePause).toHaveBeenCalledWith(true);
    });
  });

  describe('kebab menu separators', () => {
    it('renders separator between Send test and Pause/Resume', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { view } = renderCard();
      await user.click(view.getByRole('button', { name: 'Actions' }));
      const separators = screen.getAllByRole('separator');
      expect(separators.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('type safety', () => {
    it('accepts all four CardAdapterState values', () => {
      const states: CardAdapterState[] = ['connected', 'disconnected', 'error', 'connecting'];
      for (const adapterState of states) {
        expect(() => renderCard({ adapterState })).not.toThrow();
      }
    });
  });
});
