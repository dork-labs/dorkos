/**
 * @vitest-environment jsdom
 *
 * The memory tidy's controls on an agent's Memory page (DOR-4308, DOR-4312).
 * The network is the transport; what matters is which call each control makes
 * and with what: Undo only on the run the server says can be put back, and a
 * mode change through the person-only tidy route, never the agent's manifest.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemoryTidyRunsPage, MemoryTidyStatus } from '@dorkos/shared/memory-tidy';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { MemoryTidyPanel } from '../ui/MemoryTidyPanel';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const MEMBER = MOCK_TEAM_ROSTER.find((member) => member.id === 'agent-warden')!;
const AGENT_ID = MEMBER.agent!.manifestId;

/** A memory two-thirds full, and two notes in the inbox. */
const STATUS: MemoryTidyStatus = {
  mode: 'off',
  inherited: true,
  fullness: 68,
  inboxNotes: 2,
  lastTidiedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  queued: false,
  supported: true,
};

/** Three past tidies; only the newest can be put back. */
const RUNS: MemoryTidyRunsPage = {
  runs: [
    {
      id: 'run-3',
      at: new Date().toISOString(),
      trigger: 'manual',
      outcome: 'tidied',
      summary: '7,620 → 5,410 characters; 6 merged, 2 dropped',
      undoable: true,
    },
    {
      id: 'run-2',
      at: new Date(Date.now() - 86_400_000).toISOString(),
      trigger: 'nightly',
      outcome: 'tidied',
      summary: '6,100 → 5,200 characters; 3 merged',
      undoable: false,
    },
    {
      id: 'run-1',
      at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      trigger: 'high-water',
      outcome: 'proposed',
      summary: 'Would merge 4 notes',
      undoable: false,
    },
  ],
  nextCursor: null,
};

function renderPanel(status: MemoryTidyStatus = STATUS) {
  const transport = createMockTransport({
    getMemoryTidyStatus: vi.fn().mockResolvedValue(status),
    listMemoryTidyRuns: vi.fn().mockResolvedValue(RUNS),
    setMemoryTidyMode: vi.fn().mockResolvedValue({ mode: 'dry-run', inherited: false }),
  });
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
  render(<MemoryTidyPanel member={MEMBER} />, { wrapper: Wrapper });
  return transport;
}

afterEach(cleanup);

describe('MemoryTidyPanel', () => {
  it('shows the default mode, how full memory is, the inbox and the recent tidies', async () => {
    const transport = renderPanel();

    expect(await screen.findByText('Memory is 68% full')).toBeInTheDocument();
    expect(transport.getMemoryTidyStatus).toHaveBeenCalledWith(AGENT_ID);
    expect(transport.listMemoryTidyRuns).toHaveBeenCalledWith(AGENT_ID, { limit: 5 });
    await screen.findByText('Would merge 4 notes');
    expect(screen.getByRole('radio', { name: 'Default (Off)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Off' })).not.toBeChecked();
    expect(screen.getByText('2 notes wait for the next tidy.')).toBeInTheDocument();
    expect(screen.getAllByText('Tidied')).toHaveLength(2);
    expect(screen.getByText('Would merge 4 notes')).toBeInTheDocument();
  });

  it('offers Undo only on the run the server marks undoable, and undoes that run', async () => {
    const transport = renderPanel({ ...STATUS, mode: 'on', inherited: false });
    await screen.findByText('Memory is 68% full');

    const undoButtons = await screen.findAllByRole('button', { name: 'Undo' });
    expect(undoButtons).toHaveLength(1);
    const row = undoButtons[0]!.closest('li')!;
    expect(within(row).getByText(/6 merged, 2 dropped/)).toBeInTheDocument();

    await userEvent.click(undoButtons[0]!);
    await waitFor(() => expect(transport.undoMemoryTidy).toHaveBeenCalledWith(AGENT_ID, 'run-3'));
    // Undo rewrote MEMORY.md: the status, the runs and the agent are all read again.
    await waitFor(() => expect(transport.getMemoryTidyStatus).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(transport.listMemoryTidyRuns).toHaveBeenCalledTimes(2));
  });

  it('Tidy now asks the server to tidy this agent', async () => {
    const transport = renderPanel({ ...STATUS, mode: 'on', inherited: false });
    await screen.findByText('Memory is 68% full');

    await userEvent.click(screen.getByRole('button', { name: 'Tidy now' }));
    await waitFor(() => expect(transport.runMemoryTidy).toHaveBeenCalledWith(AGENT_ID));
    await waitFor(() => expect(transport.listMemoryTidyRuns).toHaveBeenCalledTimes(2));
  });

  it('turns Tidy now off while tidying is off', async () => {
    renderPanel();
    await screen.findByText('Memory is 68% full');
    expect(screen.getByRole('button', { name: 'Tidy now' })).toBeDisabled();
  });

  it('sets the mode through the tidy route, never the agent manifest', async () => {
    const transport = renderPanel();
    await screen.findByText('Memory is 68% full');
    vi.mocked(transport.getMemoryTidyStatus).mockResolvedValue({
      ...STATUS,
      mode: 'dry-run',
      inherited: false,
    });

    await userEvent.click(screen.getByRole('radio', { name: 'Dry run' }));
    await waitFor(() =>
      expect(transport.setMemoryTidyMode).toHaveBeenCalledWith(AGENT_ID, 'dry-run')
    );
    expect(transport.updateAgentByPath).not.toHaveBeenCalled();
    // The status is read again once the setting is saved, and shows the new mode.
    await waitFor(() => expect(transport.getMemoryTidyStatus).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Dry run' })).toBeChecked());
  });

  it('Default sends the agent back to the setting for every agent', async () => {
    const transport = renderPanel({ ...STATUS, mode: 'on', inherited: false });
    await screen.findByText('Memory is 68% full');
    expect(screen.getByRole('radio', { name: 'On' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: 'Default' }));
    await waitFor(() =>
      expect(transport.setMemoryTidyMode).toHaveBeenCalledWith(AGENT_ID, 'default')
    );
  });

  it('says tidying needs a Claude Code agent, and turns the controls off', async () => {
    const transport = renderPanel({ ...STATUS, mode: 'on', inherited: false, supported: false });
    await screen.findByText('Memory is 68% full');

    expect(screen.getByText('Tidying needs a Claude Code agent.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tidy now' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Off' }));
    expect(transport.setMemoryTidyMode).not.toHaveBeenCalled();
  });
});
