/**
 * "Issues without asking" on a Linear account's panel (DOR-5645): who has the yes and since
 * when, a one-click Stop, and adding one through "Confirm it's you". Only Linear gets it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { STEP_UP_REQUIRED_CODE } from '@dorkos/shared/step-up';
import type { ConnectorConnectionDetail } from '@dorkos/shared/connector-resource-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { agentAllowance, createMockTransport, MOCK_ALLOWANCE_TEAMS } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import {
  AgentAllowanceBlock,
  AGENT_ALLOWANCE_STILL_ASKS,
  AGENT_ALLOWANCE_TITLE,
} from '../ui/agent-allowances/AgentAllowanceBlock';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

/** The mock's two made-up Linear teams: Aurora and Borealis. */
const [AURORA, BOREALIS] = MOCK_ALLOWANCE_TEAMS.map((team) => team.id) as [string, string];

/** Only the fields the block reads: the app, and the named agents that can use it. */
function detailFor(
  toolkit: string,
  everyAgentLevel: string | null = null
): ConnectorConnectionDetail {
  return {
    connection: { connectionId: 'c-1', toolkit, everyAgent: null, everyAgentLevel },
    agents: [
      { agentId: 'pip', displayName: 'Pip' },
      { agentId: 'moss', displayName: 'Moss' },
    ],
  } as unknown as ConnectorConnectionDetail;
}

function renderBlock(
  overrides: Partial<Transport> = {},
  toolkit = 'linear',
  everyAgentLevel: string | null = null
) {
  const transport = createMockTransport(overrides);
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
  return {
    transport,
    ...render(
      <AgentAllowanceBlock detail={detailFor(toolkit, everyAgentLevel)} appName="Linear" />,
      {
        wrapper: Wrapper,
      }
    ),
  };
}

/** The live rows the server answers with. */
function listing(...rows: ReturnType<typeof agentAllowance>[]) {
  return vi.fn().mockResolvedValue({ connectionId: 'c-1', allowances: rows, nextCursor: null });
}

afterEach(cleanup);

describe('Issues without asking', () => {
  it('is not shown for an app other than Linear, and reads nothing', async () => {
    const { transport } = renderBlock({}, 'gmail');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('heading', { name: AGENT_ALLOWANCE_TITLE })).not.toBeInTheDocument();
    expect(transport.listConnectorAgentAllowances).not.toHaveBeenCalled();
  });

  it('says every agent asks until one is added, and when it still asks', async () => {
    renderBlock();
    expect(await screen.findByText('Every agent asks first.')).toBeVisible();
    expect(screen.getByText(AGENT_ALLOWANCE_STILL_ASKS)).toBeVisible();
    expect(AGENT_ALLOWANCE_STILL_ASKS).toBe(
      'Only in chats your team started, up to 30 changes or 10 archives an hour.'
    );
  });

  it('shows who has it, how many teams, and since when, reading nothing from the app', async () => {
    const { transport } = renderBlock({
      listConnectorAgentAllowances: listing(
        agentAllowance('pip', { displayName: 'Pip', teams: [AURORA, BOREALIS] })
      ),
    });
    const row = (await screen.findByText('Pip')).closest('li')!;
    expect(row).toHaveTextContent('In 2 teams');
    expect(row).toHaveTextContent(/Allowed /);
    // Each team read reaches the app and shows under "Recently": none just for opening the panel.
    expect(transport.listConnectorAllowanceTeams).not.toHaveBeenCalled();
  });

  it('names the teams when the person asks', async () => {
    const { transport } = renderBlock({
      listConnectorAgentAllowances: listing(
        agentAllowance('pip', { displayName: 'Pip', teams: [AURORA, BOREALIS] })
      ),
    });
    const row = (await screen.findByText('Pip')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Show teams' }));
    expect(await within(row).findByText('Aurora, Borealis')).toBeVisible();
    expect(transport.listConnectorAllowanceTeams).toHaveBeenCalledWith('c-1', 'pip');
  });

  it('counts a team the agent can no longer see, and never shows an id', async () => {
    const gone = '0a1b2c3d-0000-4000-8000-0000000000ff';
    renderBlock({
      listConnectorAgentAllowances: listing(
        agentAllowance('pip', { displayName: 'Pip', teams: [AURORA, gone] })
      ),
    });
    const row = (await screen.findByText('Pip')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Show teams' }));
    expect(await within(row).findByText('Aurora and 1 more')).toBeVisible();
    expect(row).not.toHaveTextContent(gone);
  });

  it('Stop takes it back at once, with no confirm, and the row leaves', async () => {
    const { transport } = renderBlock({
      listConnectorAgentAllowances: vi
        .fn()
        .mockResolvedValueOnce({
          connectionId: 'c-1',
          allowances: [agentAllowance('pip', { displayName: 'Pip' })],
          nextCursor: null,
        })
        .mockResolvedValue({ connectionId: 'c-1', allowances: [], nextCursor: null }),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Stop Pip changing Linear without asking' })
    );
    expect(transport.stopConnectorAgentAllowance).toHaveBeenCalledWith('c-1', 'pip');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Pip')).not.toBeInTheDocument());
  });

  it('adding one sends the agent and the teams, and shows it once confirmed', async () => {
    const { transport } = renderBlock();
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const dialog = await screen.findByRole('dialog');
    const allow = within(dialog).getByRole('button', { name: 'Allow' });
    expect(allow).toBeDisabled();

    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Moss' }));
    // The teams Moss can see, read for Moss; none ticked yet, so Allow stays off.
    const borealis = await within(dialog).findByRole('checkbox', { name: /Borealis/ });
    expect(transport.listConnectorAllowanceTeams).toHaveBeenCalledWith('c-1', 'moss');
    expect(allow).toBeDisabled();
    await userEvent.click(borealis);
    await userEvent.click(allow);

    expect(transport.allowConnectorAgentWrites).toHaveBeenCalledWith('c-1', 'moss', {
      scope: 'linear-issues',
      teams: [BOREALIS],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Agent moss')).toBeVisible();
  });

  it('switching the agent clears the teams ticked for the one before', async () => {
    const { transport } = renderBlock();
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Pip' }));
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /Aurora/ }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Moss' }));
    expect(await within(dialog).findByRole('checkbox', { name: /Aurora/ })).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(transport.allowConnectorAgentWrites).not.toHaveBeenCalled();
  });

  it('says when the agent can see no teams, and Allow stays off', async () => {
    renderBlock({
      listConnectorAllowanceTeams: vi.fn().mockResolvedValue({
        connectionId: 'c-1',
        agentId: 'moss',
        available: false,
        teams: [],
        nextCursor: null,
      }),
    });
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Moss' }));
    expect(
      await within(dialog).findByText('Moss can’t see any Linear teams. Give it Read access first.')
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it('reads every page of teams', async () => {
    const pages = vi
      .fn()
      .mockResolvedValueOnce({
        connectionId: 'c-1',
        agentId: 'moss',
        available: true,
        teams: [MOCK_ALLOWANCE_TEAMS[0]],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        connectionId: 'c-1',
        agentId: 'moss',
        available: true,
        teams: [MOCK_ALLOWANCE_TEAMS[1]],
        nextCursor: null,
      });
    renderBlock({ listConnectorAllowanceTeams: pages });
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Moss' }));
    expect(await within(dialog).findByRole('checkbox', { name: /Borealis/ })).toBeVisible();
    expect(within(dialog).getByRole('checkbox', { name: /Aurora/ })).toBeVisible();
    expect(pages).toHaveBeenLastCalledWith('c-1', 'moss', 'page-2');
  });

  it('offers only agents that can use the account and do not have it yet', async () => {
    renderBlock({
      listConnectorAgentAllowances: listing(agentAllowance('pip', { displayName: 'Pip' })),
    });
    await screen.findByText('Pip');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Agent' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Moss']);
  });

  it('with every agent sharing the account, offers every agent here', async () => {
    renderBlock(
      {
        listMeshAgents: vi.fn().mockResolvedValue({
          agents: [
            { id: 'pip', name: 'pip', displayName: 'Pip' },
            { id: 'wren', name: 'wren', displayName: 'Wren' },
          ],
        }),
      },
      'linear',
      'write'
    );
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Agent' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Pip', 'Wren']);
  });

  it('says so when no agent can use the account, and Add stays off', async () => {
    renderBlock({}, 'linear', 'write');
    expect(await screen.findByText('No agent can use this account yet.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add agent' })).toBeDisabled();
  });

  // DOR-4909: not confirming it's you is a choice; nothing changed, said calmly.
  it('stays open with a calm line when "Confirm it’s you" is not confirmed', async () => {
    const { transport } = renderBlock({
      allowConnectorAgentWrites: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('held'), { code: STEP_UP_REQUIRED_CODE })),
    });
    await screen.findByText('Every agent asks first.');
    await userEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Agent' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Pip' }));
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /Aurora/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(transport.allowConnectorAgentWrites).toHaveBeenCalled());
    expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Not confirmed. Nothing was allowed.'
    );
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Every agent asks first.')).toBeInTheDocument();
  });
});
