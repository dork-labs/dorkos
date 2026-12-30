// @vitest-environment jsdom
/**
 * The Control Center's power switches: each writes the patch it promises, the
 * mesh switch reads the real topology rule, standing permissions is gated on
 * Require login, the concurrency stepper refuses a value outside 1–10, and the
 * agent chats stepper one outside 1–64 (DOR-3441).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import type { ServerConfig } from '@dorkos/shared/types';
import type { TopologyView } from '@dorkos/shared/mesh-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { USER_CONFIG_DEFAULTS, UserConfigSchema } from '@dorkos/shared/config-schema';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { AGENT_CHATS_LABEL, AGENT_CHATS_LIMIT } from '@/layers/entities/config';
import { ControlCenterSwitches } from '../ui/ControlCenterSwitches';

const CLOSED_MESH: TopologyView = {
  callerNamespace: '*',
  namespaces: [],
  accessRules: [],
  openMesh: false,
};

function makeConfig(over: Partial<ServerConfig> = {}): ServerConfig {
  return {
    auth: { enabled: true },
    claudeCode: { persistentSession: true },
    scheduler: { maxConcurrentRuns: 4 },
    // All five or none: `useRoomTurnLimits` reads them as a set, so a partial
    // block is the "server too old to say" state rather than a smaller answer.
    rooms: {
      turnLimitsEnabled: true,
      maxAgentDepth: 30,
      maxTurnsPerAgentPerCascade: 10,
      maxAutomaticTurnsPerRoomPerHour: 1000,
      maxAutomaticTurnsTotalPerHour: 5000,
    },
    ...over,
  } as unknown as ServerConfig;
}

function harness(transport: Transport) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    );
  }
  return Wrapper;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('ControlCenterSwitches', () => {
  it('warm agents reflects config and writes the runtimes patch', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const warm = await screen.findByRole('switch', { name: 'Warm agents' });
    expect(warm).toBeChecked();
    fireEvent.click(warm);
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        runtimes: { claudeCode: { persistentSession: false } },
      })
    );
  });

  it('published pages reflects config and writes the publishedPages patch both ways', async () => {
    // Purpose: fails if the graduated switch is missing, misreads the config, or writes elsewhere.
    for (const [enabled, next] of [
      [true, false],
      [false, true],
    ] as const) {
      const transport = createMockTransport({
        getConfig: vi.fn().mockResolvedValue(makeConfig({ publishedPages: { enabled } })),
        getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
        updateConfig: vi.fn().mockResolvedValue(undefined),
      });
      render(<ControlCenterSwitches />, { wrapper: harness(transport) });

      const row = await screen.findByRole('switch', { name: 'Published pages' });
      await waitFor(() => expect(row).toBeEnabled());
      expect(row).toHaveAttribute('aria-checked', String(enabled));
      fireEvent.click(row);
      await waitFor(() =>
        expect(transport.updateConfig).toHaveBeenCalledWith({ publishedPages: { enabled: next } })
      );
      cleanup();
    }
  });

  it('on a hub, shows neither remote access nor warm agents, as Settings hides them', async () => {
    const transport = createMockTransport({
      getConfig: vi
        .fn()
        .mockResolvedValue(makeConfig({ serverRole: 'hub' } as Partial<ServerConfig>)),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    await screen.findByRole('switch', { name: 'Limit automatic replies' });
    await waitFor(() =>
      expect(screen.queryByRole('switch', { name: 'Warm agents' })).not.toBeInTheDocument()
    );
    expect(screen.queryByRole('switch', { name: 'Remote access' })).not.toBeInTheDocument();
  });

  it('carries no Standing permissions switch: Always allow replaced it', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    // The panel has landed (a sibling switch is up), so the absence means something.
    await screen.findByRole('switch', { name: 'Warm agents' });
    expect(screen.queryByRole('switch', { name: 'Standing permissions' })).not.toBeInTheDocument();
  });

  it('the mesh switch reads topology.openMesh, not a local boolean', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue({ ...CLOSED_MESH, openMesh: true }),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const mesh = await screen.findByRole('switch', {
      name: 'Let all my agents talk to each other',
    });
    await waitFor(() => expect(mesh).toBeChecked());
  });

  it('limit automatic replies reflects config and writes the rooms patch', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const limits = await screen.findByRole('switch', { name: 'Limit automatic replies' });
    await waitFor(() => expect(limits).toBeEnabled());
    expect(limits).toBeChecked();
    fireEvent.click(limits);
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        rooms: { turnLimitsEnabled: false },
      })
    );
  });

  it('says what turning the limits off costs, in the words Settings uses', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(
        makeConfig({
          rooms: {
            turnLimitsEnabled: false,
            maxAgentDepth: 30,
            maxTurnsPerAgentPerCascade: 10,
            maxAutomaticTurnsPerRoomPerHour: 1000,
            maxAutomaticTurnsTotalPerHour: 5000,
          },
        } as unknown as Partial<ServerConfig>)
      ),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const limits = await screen.findByRole('switch', { name: 'Limit automatic replies' });
    await waitFor(() => expect(limits).not.toBeChecked());
    expect(
      screen.getByText('Agents reply to each other without limit until you press Stop.')
    ).toBeInTheDocument();
  });

  it('holds the limits switch until the server has said what it is', async () => {
    // A server too old to report `rooms.*` cannot be described, and a switch
    // drawn from a guess is a switch somebody flips into a write they did not
    // mean. Held rather than hidden, so the panel does not change shape.
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig({ rooms: undefined })),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const limits = await screen.findByRole('switch', { name: 'Limit automatic replies' });
    await waitFor(() => expect(limits).toBeDisabled());
    fireEvent.click(limits);
    expect(transport.updateConfig).not.toHaveBeenCalled();
  });

  it('the concurrency stepper writes a valid value and refuses one out of range', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const input = await screen.findByLabelText('Scheduled runs at once');

    // Out of range: refused, no write.
    fireEvent.change(input, { target: { value: '11' } });
    fireEvent.blur(input);
    expect(transport.updateConfig).not.toHaveBeenCalled();

    // In range: written.
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({ scheduler: { maxConcurrentRuns: 8 } })
    );
  });

  it('agent chats at once shows the server’s number, takes 1–64, and writes runtimes.maxAgentChats', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(
        makeConfig({
          capacity: { maxAgentChats: 8, loadAverage: null, freeDiskBytes: null },
        } as Partial<ServerConfig>)
      ),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const input = await screen.findByLabelText(AGENT_CHATS_LABEL);
    expect(input).toHaveValue(8);

    // Past the schema's top: refused, no write.
    fireEvent.change(input, { target: { value: '65' } });
    fireEvent.blur(input);
    expect(transport.updateConfig).not.toHaveBeenCalled();

    // The top itself: written, past the scheduler stepper's 10.
    fireEvent.change(input, { target: { value: '64' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({ runtimes: { maxAgentChats: 64 } })
    );
  });

  it.each([
    ['agent-chats', AGENT_CHATS_LABEL],
    ['claude-agents', 'Claude agents at once'],
  ] as const)('focuses %s when a full computer’s wait asked for it, once', async (row, label) => {
    useAppStore.getState().openControlCenterAt(row);
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(
        makeConfig({
          capacity: {
            maxAgentChats: 8,
            loadAverage: null,
            freeDiskBytes: null,
            warmProcesses: { used: 3, size: 24, sizedBy: 'memory' },
          },
        } as Partial<ServerConfig>)
      ),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    const input = await screen.findByLabelText(label);
    await waitFor(() => expect(input).toHaveFocus());
    expect(useAppStore.getState().controlCenterFocus).toBeNull();
  });

  it('drops a focus request when the Control Center closes, so nothing takes it later', () => {
    useAppStore.getState().openControlCenterAt('agent-chats');
    useAppStore.getState().setControlCenterOpen(false);
    expect(useAppStore.getState().controlCenterFocus).toBeNull();
    useAppStore.getState().openControlCenterAt('agent-chats');
    useAppStore.getState().toggleControlCenter();
    expect(useAppStore.getState().controlCenterFocus).toBeNull();
  });

  it('agent chats at once keeps its range to the config schema’s', () => {
    const at = (n: number) =>
      UserConfigSchema.safeParse({ version: 1, runtimes: { maxAgentChats: n } }).success;
    expect(at(AGENT_CHATS_LIMIT.min)).toBe(true);
    expect(at(AGENT_CHATS_LIMIT.max)).toBe(true);
    expect(at(AGENT_CHATS_LIMIT.min - 1)).toBe(false);
    expect(at(AGENT_CHATS_LIMIT.max + 1)).toBe(false);
    expect(USER_CONFIG_DEFAULTS.runtimes.maxAgentChats).toBe(AGENT_CHATS_LIMIT.default);
  });

  it('draws no agent chats stepper for a server that does not report the number', async () => {
    const transport = createMockTransport({
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getMeshTopology: vi.fn().mockResolvedValue(CLOSED_MESH),
    });
    render(<ControlCenterSwitches />, { wrapper: harness(transport) });

    await screen.findByLabelText('Scheduled runs at once');
    expect(screen.queryByLabelText(AGENT_CHATS_LABEL)).not.toBeInTheDocument();
  });
});
