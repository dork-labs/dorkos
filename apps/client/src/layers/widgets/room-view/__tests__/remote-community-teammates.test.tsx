// @vitest-environment jsdom
/**
 * The Teammates block on a space's agents panel (DOR-2956): who may wake the owner's agents, and
 * the monthly limit on what teammates' turns may cost, "No limit" by default.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport, withSpacesExperiment } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { RemoteCommunityRoster } from '../ui/RemoteCommunityRoster';
import { RemoteCommunityTeammates } from '../ui/teammates/RemoteCommunityTeammates';
import { RemoteCommunityWakeNotice } from '../ui/teammates/RemoteCommunityWakeNotice';

afterEach(cleanup);

function mount(
  spend: Partial<{
    monthlyLimitUsd: number | null;
    spentUsd: number;
    approximate: boolean;
    hasAgentsHere: boolean;
  }> = {},
  canEnroll = true
) {
  const transport = withSpacesExperiment(createMockTransport());
  vi.mocked(transport.getCommunityTeammateSpend).mockResolvedValue({
    monthlyLimitUsd: null,
    spentUsd: 0,
    approximate: false,
    month: '2026-10',
    hasAgentsHere: false,
    ...spend,
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <RemoteCommunityTeammates community="a" online canEnroll={canEnroll} />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('the Teammates block', () => {
  it('shows for an owner who has an agent here even when they can’t add one (review N3)', async () => {
    mount({ hasAgentsHere: true }, false);
    expect(await screen.findByText('Teammates')).toBeInTheDocument();
  });

  it('shows nothing to someone who can’t add an agent and has none here', async () => {
    const transport = mount({}, false);
    await waitFor(() => expect(transport.getCommunityTeammateSpend).toHaveBeenCalled());
    expect(screen.queryByText('Teammates')).not.toBeInTheDocument();
  });

  it('says a running turn may go slightly past the limit (review S3)', async () => {
    mount();
    expect(
      await screen.findByText(
        'Past the limit, teammates’ messages wake nobody. A running turn may go slightly over.'
      )
    ).toBeInTheDocument();
  });

  it('says "No limit" plainly by default, with what was spent', async () => {
    mount();
    expect(await screen.findByText(/^No limit · \$0\.00 spent this month$/)).toBeInTheDocument();
    expect(screen.getByLabelText('Monthly limit for teammates')).toHaveValue('');
  });

  it('shows a set limit, and says when the total is approximate', async () => {
    mount({ monthlyLimitUsd: 20, spentUsd: 4.5, approximate: true });
    expect(
      await screen.findByText('Limit $20.00 a month · $4.50 spent this month, approximate')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Monthly limit for teammates')).toHaveValue('20');
  });

  it('saves a limit in dollars, and clears it back to none', async () => {
    const transport = mount();
    const field = await screen.findByLabelText('Monthly limit for teammates');
    fireEvent.change(field, { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(transport.setCommunityTeammateSpendLimit).toHaveBeenCalledWith('a', 25)
    );
  });

  it('refuses an amount that is not above zero', async () => {
    const transport = mount({ monthlyLimitUsd: 10 });
    const field = await screen.findByLabelText('Monthly limit for teammates');
    // Review B1: a tenth of a cent rounds to nothing, so it is refused here as on the server.
    fireEvent.change(field, { target: { value: '0.004' } });
    expect(screen.getByText('Enter at least $0.01, or leave it empty.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(transport.setCommunityTeammateSpendLimit).toHaveBeenCalledWith('a', null)
    );
  });

  it('shows and changes who can wake the agents', async () => {
    const transport = mount();
    const trigger = await screen.findByLabelText('Who can wake your agents');
    expect(trigger).toHaveTextContent('Anyone in this space');
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Only me' }));
    await waitFor(() =>
      expect(transport.setCommunityWakeAgentsFrom).toHaveBeenCalledWith('a', 'me')
    );
  });
});

describe('a space that asks who can wake the agents first', () => {
  const MESSAGE = 'First, pick who can wake your agents, below.';
  const SAVED = 'Saved. Now press Add to space.';

  /** Adds Scout once, and the space answers with its ask. */
  async function mountAsked() {
    const transport = withSpacesExperiment(createMockTransport());
    vi.mocked(transport.listMeshAgents).mockResolvedValue({
      agents: [{ id: 'local-scout', name: 'Scout' }],
    } as never);
    vi.mocked(transport.listRemoteCommunityAgents).mockResolvedValue([]);
    vi.mocked(transport.enrollRemoteCommunityAgent).mockRejectedValueOnce(
      Object.assign(new Error('The server’s own words'), { code: 'space_wake_choice_required' })
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TransportProvider transport={transport}>
          <TooltipProvider>
            <RemoteCommunityRoster
              roster={undefined}
              failed={false}
              canMention
              onMention={() => undefined}
              community="a"
              roomId="general"
              online
              canEnroll
              agentsKey="k"
              accessFingerprint="f"
            />
          </TooltipProvider>
        </TransportProvider>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByLabelText('Local agent'));
    fireEvent.click(await screen.findByRole('option', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add to space' }));
    expect(await screen.findByText(MESSAGE)).toBeInTheDocument();
    return transport;
  }

  it('says so, saves either pick, even the one in effect, then leads back to adding', async () => {
    // Purpose: a select reports only a change, so fails if the value in effect stays shown as
    // picked and choosing it saves nothing, or if the old ask still shows once it is saved.
    const transport = await mountAsked();
    const wake = await screen.findByLabelText('Who can wake your agents');
    await waitFor(() => expect(wake).toHaveTextContent('Choose who'));
    expect(wake).toHaveFocus();
    fireEvent.click(wake);
    fireEvent.click(await screen.findByRole('option', { name: 'Anyone in this space' }));
    await waitFor(() =>
      expect(transport.setCommunityWakeAgentsFrom).toHaveBeenCalledWith('a', 'members')
    );
    await waitFor(() => expect(wake).toHaveTextContent('Anyone in this space'));

    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add to space' });
    expect(add).toHaveFocus();
    expect(transport.enrollRemoteCommunityAgent).toHaveBeenCalledTimes(1);
    fireEvent.click(add);
    await waitFor(() => expect(transport.enrollRemoteCommunityAgent).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
  });

  it('drops the ask when the space adds the agent without a pick', async () => {
    // Purpose: a space can stop asking in between, so fails if its old ask stays on screen.
    const transport = await mountAsked();
    fireEvent.click(screen.getByRole('button', { name: 'Add to space' }));
    await waitFor(() => expect(transport.enrollRemoteCommunityAgent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument());
  });
});

describe('the note that DorkOS saved who can wake the agents', () => {
  const NOTE = 'Only you can wake your agents in this space. DorkOS set this to start.';

  it('shows where to change it, and goes once the owner keeps it', async () => {
    const transport = withSpacesExperiment(createMockTransport());
    vi.mocked(transport.getCommunityWakeAgentsFrom).mockResolvedValue({
      wakeAgentsFrom: 'me',
      setByDorkos: true,
    });
    vi.mocked(transport.setCommunityWakeAgentsFrom).mockImplementation(async (_ref, to) => {
      vi.mocked(transport.getCommunityWakeAgentsFrom).mockResolvedValue({ wakeAgentsFrom: to });
      return { wakeAgentsFrom: to };
    });
    const openMembers = vi.fn();
    const kept = vi.fn();
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TransportProvider transport={transport}>
          <RemoteCommunityWakeNotice community="a" canEnroll onChange={openMembers} onKept={kept} />
        </TransportProvider>
      </QueryClientProvider>
    );
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change in Members' }));
    expect(openMembers).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.queryByText(NOTE)).not.toBeInTheDocument());
    expect(transport.setCommunityWakeAgentsFrom).toHaveBeenCalledWith('a', 'me');
    await waitFor(() => expect(kept).toHaveBeenCalledOnce());
  });
});
