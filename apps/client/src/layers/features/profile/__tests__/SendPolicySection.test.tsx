/**
 * @vitest-environment jsdom
 */
/**
 * Who can message this agent directly (spec `send-to-an-agent` §10.1, DOR-5314):
 * the default shows the owner and all programs, and a listed agent saves the
 * whole policy with its id.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { TransportProvider } from '@/layers/shared/model';
import { SendPolicySection } from '../ui/pages/SendPolicySection';

afterEach(cleanup);

const OWL = '01J0000000000000000000000A';
const BO = '01J0000000000000000000000B';
const ROSTER = [
  { displayName: 'Owl', agent: { manifestId: OWL } },
  { displayName: 'Bo', agent: { manifestId: BO } },
] as unknown as TeamMember[];

function renderSection() {
  const transport = createMockTransport();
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
});
