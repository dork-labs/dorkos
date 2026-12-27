/**
 * @vitest-environment jsdom
 */
/**
 * The preset picker (spec `agent-permissions` D5, tasks 3.7 and 3.8): what it
 * reads, Trusted and Careful as the two choices, Trusted written straight through, the "agents set differently" question,
 * and the one sentence that travels with Full power (DOR-2102).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps, ReactNode } from 'react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { PermissionsResponse } from '@dorkos/shared/permissions';
import type { ServerConfig } from '@dorkos/shared/types';
import { TransportProvider } from '@/layers/shared/model';
import { PresetPicker } from '../ui/PresetPicker';
import { NewAgentRecordNotice } from '../ui/NewAgentRecordNotice';

afterEach(() => cleanup());

const OVERVIEW: PermissionsResponse = {
  preset: 'balanced',
  defaults: { areas: {}, actions: {} },
  changeCount: 0,
  filesAndCommands: {
    stop: 'act',
    presetStop: 'act',
    runtimes: [],
    exceptions: [],
    followingAgentIds: [],
  },
  areas: [],
  exceptions: [],
  agentCount: 4,
};

function renderPicker(
  overview: PermissionsResponse,
  changesOnly?: ComponentProps<typeof PresetPicker>['changesOnly']
) {
  const transport = createMockTransport({
    getPermissions: vi.fn().mockResolvedValue(overview),
    getConfig: vi.fn().mockResolvedValue({ ui: {} } as unknown as ServerConfig),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  render(<PresetPicker surface="control-center" {...(changesOnly ? { changesOnly } : {})} />, {
    wrapper,
  });
  return transport;
}

/** The scope note, found by its slot. */
const scopeNote = () => document.querySelector('[data-slot="permission-mode-scope-note"]');

describe('PresetPicker', () => {
  it('offers Trusted and Careful only', async () => {
    renderPicker({ ...OVERVIEW, preset: 'careful' });
    await screen.findByTestId('permissions-preset');
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Trusted',
      'Careful',
    ]);
  });

  it('reads as Trusted before anyone has chosen, which is what it resolves as', async () => {
    renderPicker({ ...OVERVIEW, preset: null });
    expect(await screen.findByTestId('permissions-preset')).toHaveTextContent(/^Trusted · /);
    expect(screen.getByRole('radio', { name: 'Trusted' })).toBeChecked();
  });

  it('still shows a stored Balanced, selected, beside the two choices', async () => {
    renderPicker(OVERVIEW);
    expect(await screen.findByTestId('permissions-preset')).toHaveTextContent(/^Balanced · /);
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Trusted',
      'Careful',
      'Balanced',
    ]);
    expect(screen.getByRole('radio', { name: 'Balanced' })).toBeChecked();
  });

  it('counts the changes on top of the preset, and resets them', async () => {
    const transport = renderPicker({ ...OVERVIEW, changeCount: 2 });
    expect(await screen.findByText('Balanced, 2 changes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to Balanced' }));
    await waitFor(() =>
      expect(transport.setPermissionPreset).toHaveBeenCalledWith({
        preset: 'balanced',
        surface: 'control-center',
      })
    );
  });

  it.each([
    ['straight away', []],
    [
      'after the question about other agents',
      [{ agentId: 'a1', agentName: 'auditor', area: 'rooms' as const, state: 'blocked' as const }],
    ],
  ])('hands the keyboard to the selected choice when Reset goes, %s', async (_when, exceptions) => {
    const before = { ...OVERVIEW, preset: 'trusted' as const, changeCount: 2, exceptions };
    const transport = renderPicker(before);
    const reset = await screen.findByRole('button', { name: 'Reset to Trusted' });
    vi.mocked(transport.getPermissions).mockResolvedValue({ ...before, changeCount: 0 });
    reset.focus();
    await userEvent.keyboard('{Enter}');
    if (exceptions.length > 0) {
      (await screen.findByRole('button', { name: 'Keep their settings' })).focus();
      await userEvent.keyboard('{Enter}');
    }
    await waitFor(() => expect(reset).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Trusted' })).toHaveFocus());
    expect(transport.setPermissionPreset).toHaveBeenCalledTimes(1);
  });

  it('offers Show changes only where there is a list to narrow', async () => {
    const onToggle = vi.fn();
    renderPicker({ ...OVERVIEW, changeCount: 2 }, { on: false, onToggle });
    await userEvent.click(await screen.findByRole('button', { name: 'Show changes' }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    cleanup();
    renderPicker({ ...OVERVIEW, changeCount: 2 });
    await screen.findByText('Balanced, 2 changes');
    expect(screen.queryByRole('button', { name: 'Show changes' })).not.toBeInTheDocument();
  });

  it('chooses a preset that asks nothing more straight away', async () => {
    const transport = renderPicker(OVERVIEW);
    await userEvent.click(await screen.findByRole('radio', { name: 'Careful' }));
    await waitFor(() =>
      expect(transport.setPermissionPreset).toHaveBeenCalledWith({
        preset: 'careful',
        surface: 'control-center',
      })
    );
  });

  it('chooses Trusted straight away, with no dialog and no acknowledgement', async () => {
    // ADR 261006-225605 retired the Full autonomy consent ritual: Trusted is a
    // normal choice. The exact body pins that nothing rides along with it.
    const transport = renderPicker(OVERVIEW);
    await userEvent.click(await screen.findByRole('radio', { name: 'Trusted' }));
    await waitFor(() =>
      expect(transport.setPermissionPreset).toHaveBeenCalledWith({
        preset: 'trusted',
        surface: 'control-center',
      })
    );
    expect(transport.setPermissionPreset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks which agents set differently should follow, with nothing checked', async () => {
    const transport = renderPicker({
      ...OVERVIEW,
      exceptions: [{ agentId: 'a1', agentName: 'auditor', area: 'rooms', state: 'blocked' }],
      filesAndCommands: {
        ...OVERVIEW.filesAndCommands,
        exceptions: [{ agentId: 'a1', agentName: 'auditor', stop: 'ask' }],
      },
    });
    await userEvent.click(await screen.findByRole('radio', { name: 'Careful' }));
    expect(await screen.findByText('Switch everyone to Careful?')).toBeInTheDocument();
    const box = screen.getByRole('checkbox', { name: 'auditor: 2 settings of its own' });
    expect(box).not.toBeChecked();

    await userEvent.click(box);
    await userEvent.click(screen.getByRole('button', { name: 'Update selected' }));
    await waitFor(() =>
      expect(transport.setPermissionPreset).toHaveBeenCalledWith({
        preset: 'careful',
        surface: 'control-center',
        applyToAgents: ['a1'],
      })
    );
  });

  it('carries the note on what Full autonomy does not cover at Full power', async () => {
    renderPicker({
      ...OVERVIEW,
      preset: 'full',
      filesAndCommands: {
        stop: 'autonomy',
        presetStop: 'autonomy',
        runtimes: [],
        exceptions: [],
        followingAgentIds: [],
      },
    });
    await waitFor(() => expect(scopeNote()).toBeInTheDocument());
    expect(scopeNote()).toHaveTextContent(
      /like deleting a schedule, follow your Permissions settings/
    );
  });

  it('says nothing more at a stop that still asks', async () => {
    renderPicker(OVERVIEW);
    await screen.findByTestId('permissions-preset');
    expect(scopeNote()).not.toBeInTheDocument();
  });

  it('draws the choices while loading, and chooses nothing until the answer arrives', async () => {
    const transport = createMockTransport({
      getPermissions: vi.fn().mockReturnValue(new Promise(() => {})),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <PresetPicker surface="control-center" />
        </TransportProvider>
      </QueryClientProvider>
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Careful' }));
    expect(transport.setPermissionPreset).not.toHaveBeenCalled();
    expect(screen.getByTestId('preset-picker')).toHaveAttribute('aria-busy', 'true');
  });

  it('says so when the permissions cannot be read', async () => {
    const transport = createMockTransport({
      getPermissions: vi.fn().mockRejectedValue(new Error('not here')),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <PresetPicker surface="settings" />
        </TransportProvider>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Couldn’t read the permissions.')).toBeInTheDocument();
  });
});

describe('NewAgentRecordNotice', () => {
  function renderNotice(overview: PermissionsResponse) {
    const transport = createMockTransport({
      getPermissions: vi.fn().mockResolvedValue(overview),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <NewAgentRecordNotice />
        </TransportProvider>
      </QueryClientProvider>
    );
  }

  it('says so when DorkOS cannot read its record of new agents', async () => {
    renderNotice({ ...OVERVIEW, newAgentRecordUnreadable: true });
    expect(await screen.findByTestId('permissions-record-unreadable')).toHaveTextContent(
      /may do less than their own settings allow/
    );
  });

  it('says nothing while the record is fine', async () => {
    renderNotice(OVERVIEW);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('permissions-record-unreadable')).not.toBeInTheDocument();
  });
});
