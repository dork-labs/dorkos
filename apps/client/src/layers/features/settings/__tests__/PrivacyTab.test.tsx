/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTelemetrySinkView, createMockTransport } from '@dorkos/test-utils';
import { useConfig, useUpdateConfig } from '@/layers/entities/config';
import { TransportProvider } from '@/layers/shared/model';
import { PrivacyTab } from '../ui/PrivacyTab';

// Radix and motion pieces in the tab read matchMedia.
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

/**
 * The tab, with a transport for the sink view the tab and Advanced section read.
 *
 * @param getTelemetrySinkView - The sink view read; the mock transport's own by default.
 */
function renderTab(
  getTelemetrySinkView?: ReturnType<typeof createMockTransport>['getTelemetrySinkView']
) {
  const transport = createMockTransport(getTelemetrySinkView ? { getTelemetrySinkView } : {});
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={transport}>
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

  it('renders the channel toggles and the contract link', () => {
    setConfig({});
    renderTab();

    expect(
      screen.getByRole('switch', { name: /share anonymous install counts/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /share an anonymous daily ping/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /share anonymous feature-usage events/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /share crash reports/i })).toBeInTheDocument();

    const link = screen.getByRole('link', { name: /full contract/i });
    expect(link).toHaveAttribute('href', 'https://dorkos.ai/telemetry');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // A person reads "daily ping"; "heartbeat" is only the config key (DOR-4999).
    expect(document.body.textContent).not.toMatch(/heartbeat/i);
  });

  // Fails if a switch loses its sample, or a sample scrolls inside itself
  // instead of growing to its full height (DOR-4999).
  it('gives every switch its own sample, collapsed, and full height when open', async () => {
    const user = userEvent.setup();
    setConfig({});
    renderTab();

    const samples = [
      ['Daily ping', /"runtimesConfigured"/],
      ['Installs', /"packageName"/],
      ['Usage', /"app_started"/],
      ['AI runs', /"\$ai_generation"/],
      ['Crashes', /"\$exception"/],
    ] as const;
    expect(screen.getAllByRole('button', { name: /^see what.s sent: /i })).toHaveLength(
      samples.length
    );
    expect(screen.queryByRole('region')).not.toBeInTheDocument();

    for (const [subject, field] of samples) {
      const toggle = screen.getByRole('button', { name: `See what’s sent: ${subject}` });
      await user.click(toggle);
      const region = screen.getByRole('region', { name: `${subject} example` });
      expect(region).toHaveTextContent(field);
      // The toggle points at what it opened.
      const controlled = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      expect(controlled).toContainElement(region);
      expect(region.className).not.toMatch(/overflow-(x|y)?-?(auto|scroll)|max-h-/);
    }
  });

  // Fails if the crash row promises less than its sample shows: frames carry
  // relative file names, never full paths (DOR-4999).
  it('describes crash reports the way their sample reads', () => {
    setConfig({});
    renderTab();
    expect(
      screen.getByText(
        'A scrubbed report to dorkos.ai when something breaks. No error messages or full file paths.'
      )
    ).toBeInTheDocument();
  });

  // Fails if someone who may not read the destinations is told where crash reports go.
  it('names no place for crash reports when the destinations are refused', async () => {
    setConfig({});
    const transport = createMockTransport();
    vi.mocked(transport.getTelemetrySinkView).mockRejectedValue(new Error('owner only'));
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TransportProvider transport={transport}>
          <PrivacyTab />
        </TransportProvider>
      </QueryClientProvider>
    );
    expect(
      await screen.findByText(
        'A scrubbed report when something breaks. No error messages or full file paths.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/scrubbed report to dorkos\.ai/)).toBeNull();
  });

  it('reflects the current channel states', async () => {
    setConfig({
      install: true,
      heartbeat: false,
      errorReporting: true,
      usage: true,
      userHasDecided: true,
    });
    renderTab();

    await waitFor(() =>
      expect(screen.getByRole('switch', { name: /install counts/i })).toBeChecked()
    );
    expect(screen.getByRole('switch', { name: /daily ping/i })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: /feature-usage events/i })).toBeChecked();
    expect(screen.getByRole('switch', { name: /crash reports/i })).toBeChecked();
  });

  it('toggling the daily ping on patches the channel and records the decision', async () => {
    const user = userEvent.setup();
    setConfig({ heartbeat: false });
    renderTab();

    await user.click(screen.getByRole('switch', { name: /daily ping/i }));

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

  describe('with a kill switch on (DOR-5745)', () => {
    const SWITCHES = [
      /install counts/i,
      /daily ping/i,
      /feature-usage events/i,
      /AI run/i,
      /crash/i,
    ];
    const killed = () => vi.fn(async () => createMockTelemetrySinkView({ killSwitch: true }));

    it('says so once at the top, in place of the explainer', async () => {
      setConfig({ install: true, usage: true, userHasDecided: true });
      renderTab(killed());
      const line = (await screen.findByText('Telemetry is off on this computer')).parentElement!;
      expect(line.id).toBe('privacy-kill-switch-line');
      expect(line).not.toHaveAttribute('role');
      expect(line).toHaveTextContent(
        'Nothing is sent. Your choices below return when it’s lifted. Read the full contract.'
      );
      expect(screen.queryByText(/Nothing is shared unless a switch below is on/)).toBeNull();
    });

    it('shows every sharing switch off and locked, pointing at that line, whatever is stored', async () => {
      setConfig({ install: true, heartbeat: true, usage: true, errorReporting: true });
      renderTab(killed());
      await screen.findByText('Telemetry is off on this computer');
      for (const name of SWITCHES) {
        const toggle = screen.getByRole('switch', { name });
        expect(toggle).not.toBeChecked();
        expect(toggle).toBeDisabled();
        expect(toggle.getAttribute('aria-describedby')).toContain('privacy-kill-switch-line');
      }
      expect(
        screen.getByText(
          'A scrubbed report to dorkos.ai when something breaks. No error messages or full file paths.'
        )
      ).toBeInTheDocument();
    });

    it('never draws a stored on before the sink view answers', async () => {
      setConfig({ install: true, usage: true });
      let answer!: (view: ReturnType<typeof createMockTelemetrySinkView>) => void;
      renderTab(
        vi.fn(
          () =>
            new Promise<ReturnType<typeof createMockTelemetrySinkView>>(
              (resolve) => (answer = resolve)
            )
        )
      );
      // Fails if the switch draws the stored on, to snap off once the kill switch arrives.
      const toggle = screen.getByRole('switch', { name: /install counts/i });
      expect(toggle).not.toBeChecked();
      expect(toggle).toBeDisabled();
      answer(createMockTelemetrySinkView({ killSwitch: false }));
      await waitFor(() => expect(toggle).toBeChecked());
      expect(toggle).toBeEnabled();
    });
  });
});
