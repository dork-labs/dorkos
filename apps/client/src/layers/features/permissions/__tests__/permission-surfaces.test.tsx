/**
 * @vitest-environment jsdom
 */
/**
 * The permission surfaces around the list: the apply dialog never moves an agent
 * nobody named, the exceptions chip lists who differs and resets each one, and
 * one agent's own rows. Everyone's list is in `permission-list.test.tsx`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { AgentPermissionsResponse, PermissionException } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';

import { ApplyToOverridesDialog } from '../ui/ApplyToOverridesDialog';
import { ExceptionsChip } from '../ui/ExceptionsChip';
import { PermissionList } from '../ui/PermissionList';
import { PermissionHistory } from '../ui/PermissionHistory';

afterEach(() => cleanup());

function wrap(transport = createMockTransport()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { transport, wrapper };
}

const AUDITOR: PermissionException = {
  agentId: 'a1',
  agentName: 'security-auditor',
  area: 'rooms',
  state: 'blocked',
};
const TESTER: PermissionException = {
  agentId: 'a2',
  agentName: 'test-bot',
  area: 'rooms',
  state: 'ask',
};

/** The two agents as the apply dialog lists them. */
const DIFF_AUDITOR = { agentId: 'a1', agentName: 'security-auditor', detail: 'Blocked' };
const DIFF_TESTER = { agentId: 'a2', agentName: 'test-bot', detail: 'Ask' };

describe('ApplyToOverridesDialog', () => {
  it('pre-checks nothing, counts who follows the default, and sends exactly the chosen ids', async () => {
    const onUpdate = vi.fn();
    render(
      <ApplyToOverridesDialog
        open
        onCancel={() => {}}
        subject="Rooms"
        next="allowed"
        agents={[DIFF_AUDITOR, DIFF_TESTER]}
        affectedCount={33}
        onKeep={() => {}}
        onUpdate={onUpdate}
      />
    );
    expect(screen.getByText('Set Rooms to Allowed for everyone?')).toBeInTheDocument();
    expect(screen.getByText('This affects 33 agents now.')).toBeInTheDocument();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).not.toBeChecked();
    // Nothing chosen, nothing to update.
    expect(screen.getByRole('button', { name: 'Update selected' })).toBeDisabled();

    await userEvent.click(screen.getByLabelText('test-bot: Ask'));
    await userEvent.click(screen.getByRole('button', { name: 'Update selected' }));
    expect(onUpdate).toHaveBeenCalledWith(['a2']);
  });

  it('never pre-selects when a floor area goes up either', () => {
    render(
      <ApplyToOverridesDialog
        open
        onCancel={() => {}}
        subject="Reach & secrets"
        next="ask"
        agents={[DIFF_AUDITOR]}
        affectedCount={1}
        onKeep={() => {}}
        onUpdate={() => {}}
      />
    );
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('keeps their settings when asked', async () => {
    const onKeep = vi.fn();
    render(
      <ApplyToOverridesDialog
        open
        onCancel={() => {}}
        subject="Rooms"
        next="allowed"
        agents={[DIFF_AUDITOR]}
        affectedCount={2}
        onKeep={onKeep}
        onUpdate={() => {}}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep their settings' }));
    expect(onKeep).toHaveBeenCalledTimes(1);
  });
});

describe('ExceptionsChip', () => {
  it('counts the agents that differ and resets one to the default', async () => {
    const { transport, wrapper } = wrap();
    render(<ExceptionsChip area="rooms" areaLabel="Rooms" agents={[AUDITOR, TESTER]} />, {
      wrapper,
    });

    await userEvent.click(screen.getByRole('button', { name: /2 agents differ/i }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reset security-auditor to the default' })
    );

    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        areas: { rooms: null },
        surface: 'settings',
      })
    );
  });

  it('renders nothing when no agent differs', () => {
    const { wrapper } = wrap();
    const { container } = render(<ExceptionsChip area="rooms" areaLabel="Rooms" agents={[]} />, {
      wrapper,
    });
    expect(container).toBeEmptyDOMElement();
  });
});

describe("an agent's Files & commands row", () => {
  const view = (files: AgentPermissionsResponse['filesAndCommands']): AgentPermissionsResponse => ({
    agentId: 'a1',
    agentName: 'security-auditor',
    overrides: files.source === 'agent' ? { filesAndCommands: files.stop ?? undefined } : {},
    filesAndCommands: files,
    areas: [],
  });

  it('follows everyone until changed, and a change writes the agent’s own stop', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(
      view({ stop: 'act', source: 'default', inherited: { stop: 'act', source: 'default' } })
    );
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    const row = await screen.findByTestId('permission-row-files');
    expect(within(row).queryByRole('button', { name: /Reset/ })).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: /^Files & commands/ }));
    expect(within(row).getByText(/^Same as everyone \(Act\)/)).toBeVisible();

    await userEvent.click(within(row).getByRole('radio', { name: 'Ask first' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        filesAndCommands: 'ask',
        surface: 'agent-page',
      })
    );
  });

  it('resets its own stop back to the one everyone has', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(
      view({ stop: 'ask', source: 'agent', inherited: { stop: 'act', source: 'default' } })
    );
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    const row = await screen.findByTestId('permission-row-files');
    expect(within(row).getByText('Everyone: Act')).toBeVisible();
    await userEvent.click(within(row).getByRole('button', { name: 'Reset: Files & commands' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        filesAndCommands: null,
        surface: 'agent-page',
      })
    );
  });

  it('writes Full autonomy straight away, with no dialog and no acknowledgement', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(
      view({ stop: 'act', source: 'default', inherited: { stop: 'act', source: 'default' } })
    );
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    const row = await screen.findByTestId('permission-row-files');
    await userEvent.click(within(row).getByRole('radio', { name: 'Full autonomy' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        filesAndCommands: 'autonomy',
        surface: 'agent-page',
      })
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('PermissionList (agent scope)', () => {
  const rooms = (changedOutsideAt: string | null): AgentPermissionsResponse => ({
    agentId: 'a1',
    agentName: 'security-auditor',
    overrides: { areas: { rooms: 'allowed' } },
    filesAndCommands: {
      stop: 'autonomy',
      source: 'default',
      inherited: { stop: 'autonomy', source: 'default' },
    },
    areas: [
      {
        id: 'rooms',
        label: 'Rooms',
        description: 'Make rooms',
        floor: false,
        kind: 'state',
        actions: [
          {
            id: 'rooms.create',
            title: 'Open a room',
            tier: 'act',
            resolved: { area: 'rooms', state: 'allowed', source: 'agent-area', layer: 'agent' },
          },
        ],
        resolved: { state: 'allowed', source: 'agent-area', layer: 'agent' },
        inherited: { state: 'blocked', source: 'preset', layer: 'default' },
        changedOutsideAt,
      },
    ],
  });

  it('says so when the setting came from an edit made outside DorkOS', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(rooms('2026-09-24T00:00:00.000Z'));
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    expect(
      await screen.findByText('Changed outside DorkOS · Everyone: Blocked')
    ).toBeInTheDocument();
  });

  it('says what everyone has otherwise, and Reset goes back to it', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(rooms(null));
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    expect(await screen.findByText('Everyone: Blocked')).toBeInTheDocument();
    expect(screen.queryByText(/Changed outside DorkOS/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset: Rooms' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        areas: { rooms: null },
        surface: 'agent-page',
      })
    );
  });

  it('names an Always allow on the closed row, and its Reset removes only that action', async () => {
    const { transport, wrapper } = wrap();
    const base = rooms(null);
    const alwaysAllowed: AgentPermissionsResponse = {
      ...base,
      overrides: { actions: { 'rooms.create': 'allowed' } },
      areas: [
        {
          ...base.areas[0]!,
          resolved: { state: 'ask', source: 'preset', layer: 'default' },
          inherited: { state: 'ask', source: 'preset', layer: 'default' },
          actions: [
            {
              id: 'rooms.create',
              title: 'Open a room',
              tier: 'act',
              resolved: { area: 'rooms', state: 'allowed', source: 'agent-action', layer: 'agent' },
            },
          ],
        },
      ],
    };
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(alwaysAllowed);
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    expect(await screen.findByText('Except Open a room: Allowed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Rooms/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset Open a room to Rooms' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith('a1', {
        actions: { 'rooms.create': null },
        surface: 'agent-page',
      })
    );
  });
});

describe('an agent’s own actions that end up like their area', () => {
  it('says so on the closed row, alone or after the exceptions', async () => {
    const { transport, wrapper } = wrap();
    const inherited = { state: 'allowed', source: 'preset', layer: 'default' } as const;
    const ask = { ...inherited, state: 'ask' } as const;
    const own = { state: 'allowed', source: 'agent-action', layer: 'agent' } as const;
    const shared = { floor: false, kind: 'state', changedOutsideAt: null } as const;
    const view: AgentPermissionsResponse = {
      agentId: 'a1',
      agentName: 'test-bot',
      overrides: {
        actions: {
          'tasks.approve': 'allowed',
          'rooms.create': 'allowed',
          'rooms.list': 'allowed',
        },
      },
      filesAndCommands: {
        stop: 'act',
        source: 'default',
        inherited: { stop: 'act', source: 'default' },
      },
      areas: [
        {
          ...shared,
          id: 'tasks',
          label: 'Tasks & schedules',
          description: 'Tasks',
          resolved: inherited,
          inherited,
          actions: [
            {
              id: 'tasks.approve',
              title: 'Approve a scheduled task',
              tier: 'destructive',
              resolved: { ...own, area: 'tasks' },
            },
          ],
        },
        {
          ...shared,
          id: 'rooms',
          label: 'Rooms',
          description: 'Make rooms',
          resolved: ask,
          inherited: ask,
          actions: [
            {
              id: 'rooms.create',
              title: 'Open a room',
              tier: 'act',
              resolved: { ...own, area: 'rooms' },
            },
            {
              id: 'rooms.list',
              title: 'List rooms',
              tier: 'observe',
              resolved: { ...own, area: 'rooms' },
            },
          ],
        },
      ],
    };
    vi.mocked(transport.getAgentPermissions).mockResolvedValue(view);
    render(<PermissionList scope={{ kind: 'agent', agentId: 'a1' }} />, { wrapper });

    const tasks = await screen.findByTestId('permission-row-tasks');
    expect(within(tasks).getByText('1 action set for this agent')).toBeInTheDocument();
    expect(
      screen.getByText('Except Open a room: Allowed · 1 more set for this agent')
    ).toBeInTheDocument();
  });
});

describe('moving between agents', () => {
  it('starts each agent’s list closed', async () => {
    const { transport, wrapper } = wrap();
    const files = { stop: 'act', source: 'default' } as const;
    vi.mocked(transport.getAgentPermissions).mockImplementation(async (agentId) => ({
      agentId,
      agentName: agentId,
      overrides: {},
      filesAndCommands: { ...files, inherited: files },
      areas: [],
    }));
    const list = (agentId: string) => <PermissionList scope={{ kind: 'agent', agentId }} />;
    const { rerender } = render(list('a1'), { wrapper });
    await screen.findByTestId('permission-row-files');
    // Both agents are read once, so the switch back has its answer at hand.
    rerender(list('a2'));
    const row = await screen.findByTestId('permission-row-files');
    await userEvent.click(within(row).getByRole('button', { name: /^Files & commands/ }));
    expect(screen.getByText(/^Same as everyone \(Act\)/)).toBeInTheDocument();

    rerender(list('a1'));
    expect(await screen.findByTestId('permission-row-files')).toBeInTheDocument();
    expect(screen.queryByText(/^Same as everyone \(Act\)/)).not.toBeInTheDocument();
  });
});

describe('when the permissions cannot be read', () => {
  it('says so on the default layer instead of loading forever', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getPermissions).mockRejectedValue(new Error('not here'));
    render(<PermissionList scope={{ kind: 'default' }} />, { wrapper });

    expect(await screen.findByText('Couldn’t read the permissions.')).toBeInTheDocument();
  });

  it('says so for the history instead of claiming there is none', async () => {
    const { transport, wrapper } = wrap();
    vi.mocked(transport.getPermissionHistory).mockRejectedValue(new Error('not here'));
    render(<PermissionHistory />, { wrapper });

    expect(await screen.findByText('Couldn’t read the history.')).toBeInTheDocument();
    expect(screen.queryByText('No permission changes yet.')).not.toBeInTheDocument();
  });
});
