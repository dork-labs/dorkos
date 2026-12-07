/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils';
import { useConfig, useUpdateConfig } from '@/layers/entities/config';
import { TransportProvider } from '@/layers/shared/model';
import { PrivacyTab } from '../ui/PrivacyTab';

// The payload disclosure animates open with motion, which reads matchMedia.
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

// PrivacyTab reads via `useConfig` and writes via `useUpdateConfig`; both are
// mocked. The Advanced section reads through the mock transport.
vi.mock('@/layers/entities/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/layers/entities/config')>();
  return {
    ...actual,
    useConfig: vi.fn(),
    useUpdateConfig: vi.fn(),
  };
});

interface TelemetryState {
  install?: boolean;
  heartbeat?: boolean;
  errorReporting?: boolean;
  usage?: boolean;
  userHasDecided?: boolean;
}

function setConfig(telemetry: TelemetryState | null) {
  vi.mocked(useConfig).mockReturnValue({
    data:
      telemetry === null
        ? undefined
        : {
            telemetry: {
              install: telemetry.install ?? false,
              heartbeat: telemetry.heartbeat ?? false,
              errorReporting: telemetry.errorReporting ?? false,
              usage: telemetry.usage ?? false,
              userHasDecided: telemetry.userHasDecided ?? false,
            },
          },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useConfig>);
}

const updateMutate = vi.fn();

/** The tab, with a transport for the Advanced section's own read. */
function renderTab() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={createMockTransport()}>
        <PrivacyTab />
      </TransportProvider>
    </QueryClientProvider>
  );
}

function setUpdate(isPending = false) {
  vi.mocked(useUpdateConfig).mockReturnValue({
    mutate: updateMutate,
    mutateAsync: vi.fn().mockResolvedValue(undefined),
    isPending,
    isSuccess: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  } as unknown as ReturnType<typeof useUpdateConfig>);
}

describe('PrivacyTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateMutate.mockReset();
    setUpdate();
  });

  afterEach(() => cleanup());

  it('renders the four channel toggles, the collapsed payload disclosure, and the contract link', async () => {
    const user = userEvent.setup();
    setConfig({});
    renderTab();

    expect(
      screen.getByRole('switch', { name: /share anonymous install counts/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /share an anonymous daily heartbeat/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /share anonymous feature-usage events/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /share crash reports/i })).toBeInTheDocument();

    const link = screen.getByRole('link', { name: /full contract/i });
    expect(link).toHaveAttribute('href', 'https://dorkos.ai/telemetry');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    // Payload is behind the shared disclosure — collapsed until asked for.
    expect(screen.queryByText(/runtimesConfigured/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /see what.s sent/i }));
    expect(await screen.findByText(/runtimesConfigured/)).toBeInTheDocument();
  });

  it('reflects the current channel states', () => {
    setConfig({
      install: true,
      heartbeat: false,
      errorReporting: true,
      usage: true,
      userHasDecided: true,
    });
    renderTab();

    expect(screen.getByRole('switch', { name: /install counts/i })).toBeChecked();
    expect(screen.getByRole('switch', { name: /daily heartbeat/i })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: /feature-usage events/i })).toBeChecked();
    expect(screen.getByRole('switch', { name: /crash reports/i })).toBeChecked();
  });

  it('toggling heartbeat on patches the channel and records the decision', async () => {
    const user = userEvent.setup();
    setConfig({ heartbeat: false });
    renderTab();

    await user.click(screen.getByRole('switch', { name: /daily heartbeat/i }));

    expect(updateMutate).toHaveBeenCalledWith({
      telemetry: { heartbeat: true, userHasDecided: true },
    });
  });

  it('toggling install off patches only that channel plus the decision gate', async () => {
    const user = userEvent.setup();
    setConfig({ install: true });
    renderTab();

    await user.click(screen.getByRole('switch', { name: /install counts/i }));

    expect(updateMutate).toHaveBeenCalledWith({
      telemetry: { install: false, userHasDecided: true },
    });
  });

  it('toggling usage off patches only that channel plus the decision gate', async () => {
    const user = userEvent.setup();
    setConfig({ usage: true });
    renderTab();

    await user.click(screen.getByRole('switch', { name: /feature-usage events/i }));

    expect(updateMutate).toHaveBeenCalledWith({
      telemetry: { usage: false, userHasDecided: true },
    });
  });

  it('disables the switches while a write is pending', () => {
    setConfig({});
    setUpdate(true);
    renderTab();

    expect(screen.getByRole('switch', { name: /install counts/i })).toBeDisabled();
    expect(screen.getByRole('switch', { name: /crash reports/i })).toBeDisabled();
  });
});
