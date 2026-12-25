/**
 * @vitest-environment jsdom
 */
/**
 * Who can message this agent directly (spec `send-to-an-agent` §10.1, DOR-5314):
 * the default shows the owner and all programs, a listed agent saves the whole
 * policy with its id, quick or failed saves leave the screen and the server
 * agreeing, and loading and a failed load are shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import {
  DEFAULT_AGENT_SEND_POLICY,
  type AgentSendPolicy,
} from '@dorkos/shared/send-policy-schemas';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { TransportProvider } from '@/layers/shared/model';
import { SendPolicySection } from '../ui/pages/SendPolicySection';

afterEach(cleanup);

const OWL = '01J0000000000000000000000A';
const BO = '01J0000000000000000000000B';
const CY = '01J0000000000000000000000C';
const ROSTER = [
  { displayName: 'Owl', agent: { manifestId: OWL } },
  { displayName: 'Bo', agent: { manifestId: BO } },
  { displayName: 'Cy', agent: { manifestId: CY } },
] as unknown as TeamMember[];

/**
 * A server that holds one policy, starting with no agents ticked. Each save
 * waits for its turn in `saves` to be let through or refused; a refused one
 * changes nothing.
 */
function policyServer() {
  const transport = createMockTransport();
  const view = (policy: AgentSendPolicy) => ({
    agentId: OWL,
    policy,
    isDefault: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const server = {
    transport,
    policy: {
      ...DEFAULT_AGENT_SEND_POLICY,
      agents: { mode: 'listed', ids: [] },
    } as AgentSendPolicy,
    saves: [] as { allow: () => void; refuse: () => void }[],
  };
  vi.mocked(transport.getAgentSendPolicy).mockImplementation(async () => view(server.policy));
  vi.mocked(transport.setAgentSendPolicy).mockImplementation(
    (_agentId, policy) =>
      new Promise((resolve, reject) => {
        server.saves.push({
          allow: () => {
            server.policy = policy;
            resolve(view(policy));
          },
          refuse: () => reject(new Error('refused')),
        });
      })
  );
  return server;
}

function renderSection(transport = createMockTransport()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <SendPolicySection agentId={OWL} roster={ROSTER} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('SendPolicySection', () => {
  it('shows the default: the owner, all programs, no agents, no peers', async () => {
    renderSection();
    expect(await screen.findByText('You can always message it.')).toBeInTheDocument();
    const programs = screen.getByRole('radiogroup', { name: 'Your programs' });
    expect(programs.querySelector('[data-state="checked"]')).toHaveAttribute('value', 'all');
    const agents = screen.getByRole('radiogroup', { name: 'Other agents' });
    expect(agents.querySelector('[data-state="checked"]')).toHaveAttribute('value', 'none');
    expect(screen.getByRole('switch', { name: 'Outside peers' })).not.toBeChecked();
  });

  it('saves the whole policy with a listed agent, never the agent itself', async () => {
    const transport = renderSection();
    const agents = await screen.findByRole('radiogroup', { name: 'Other agents' });
    const only = agents.querySelector('[value="listed"]') as HTMLElement;
    await userEvent.click(only);
    await waitFor(() =>
      expect(transport.setAgentSendPolicy).toHaveBeenLastCalledWith(OWL, {
        programs: { mode: 'all' },
        agents: { mode: 'listed', ids: [] },
        outsidePeers: false,
      })
    );
    expect(screen.queryByLabelText('Owl')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByLabelText('Bo'));
    await waitFor(() =>
      expect(transport.setAgentSendPolicy).toHaveBeenLastCalledWith(OWL, {
        programs: { mode: 'all' },
        agents: { mode: 'listed', ids: [BO] },
        outsidePeers: false,
      })
    );
  });

  it('keeps both of two quick ticks when the first save is slow', async () => {
    const server = policyServer();
    renderSection(server.transport);
    await userEvent.click(await screen.findByLabelText('Bo'));
    await userEvent.click(screen.getByLabelText('Cy'));
    // Both show at once, while the first save is still on its way.
    await waitFor(() => expect(screen.getByLabelText('Cy')).toBeChecked());
    expect(screen.getByLabelText('Bo')).toBeChecked();

    server.saves[0]!.allow();
    await waitFor(() => expect(server.saves).toHaveLength(2));
    server.saves[1]!.allow();

    await waitFor(() => expect(server.policy.agents).toEqual({ mode: 'listed', ids: [BO, CY] }));
    expect(screen.getByLabelText('Bo')).toBeChecked();
    expect(screen.getByLabelText('Cy')).toBeChecked();
  });

  it('drops only the change that failed to save, not the one made after it', async () => {
    const server = policyServer();
    renderSection(server.transport);
    await userEvent.click(await screen.findByLabelText('Bo'));
    await userEvent.click(screen.getByLabelText('Cy'));

    server.saves[0]!.refuse();
    await waitFor(() => expect(server.saves).toHaveLength(2));
    server.saves[1]!.allow();

    await waitFor(() => expect(screen.getByLabelText('Bo')).not.toBeChecked());
    expect(screen.getByLabelText('Cy')).toBeChecked();
    expect(server.policy.agents).toEqual({ mode: 'listed', ids: [CY] });
  });

  it('shows what the server holds after the last save fails', async () => {
    const server = policyServer();
    renderSection(server.transport);
    await userEvent.click(await screen.findByLabelText('Bo'));
    // Someone else changed it meanwhile, so undoing the tick alone would be wrong.
    server.policy = { ...server.policy, outsidePeers: true };
    server.saves[0]!.refuse();

    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Outside peers' })).toBeChecked()
    );
    expect(screen.getByLabelText('Bo')).not.toBeChecked();
  });

  it('keeps its heading while loading and after a failed load, and Try again recovers', async () => {
    const transport = createMockTransport();
    let fail!: () => void;
    vi.mocked(transport.getAgentSendPolicy).mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down'))))
    );
    renderSection(transport);
    const heading = { name: 'Who can message this agent directly' };
    expect(screen.getByRole('heading', heading)).toBeInTheDocument();
    expect(document.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();

    fail();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load who can message this agent.'
    );
    expect(screen.getByRole('heading', heading)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('You can always message it.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
