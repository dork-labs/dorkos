/**
 * @vitest-environment jsdom
 */
/**
 * The Work queue page (DOR-3462): a person turns an agent's to-dos on or off, sets
 * how many run at once and can stop every queue.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import type { WorkQueue } from '@dorkos/shared/work-queue-schemas';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { TransportProvider } from '@/layers/shared/model';
import { WorkQueuePage } from '../ui/pages/WorkQueuePage';

afterEach(() => cleanup());

const MEMBER: TeamMember = MOCK_TEAM_ROSTER.find((member) => member.id === 'agent-warden')!;

/** Draw the page over a queue, and hand back the transport. */
function renderPage(queue: Partial<WorkQueue>) {
  const transport = createMockTransport();
  const full: WorkQueue = {
    agentId: MEMBER.agent!.manifestId,
    enabled: true,
    target: 1,
    allStopped: false,
    hold: null,
    ...queue,
  };
  vi.mocked(transport.getWorkQueue).mockResolvedValue(full);
  vi.mocked(transport.updateWorkQueue).mockResolvedValue(full);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={transport}>
        <WorkQueuePage member={MEMBER} roster={MOCK_TEAM_ROSTER} onPush={() => undefined} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('WorkQueuePage', () => {
  it('turns the queue off', async () => {
    const transport = renderPage({});
    fireEvent.click(await screen.findByRole('switch', { name: 'Start to-dos on their own' }));
    await waitFor(() =>
      expect(transport.updateWorkQueue).toHaveBeenCalledWith(MEMBER.agent!.manifestId, {
        enabled: false,
      })
    );
  });

  it('stops every queue', async () => {
    const transport = renderPage({});
    vi.mocked(transport.setWorkQueuesStopped).mockResolvedValue({ stopped: true });
    fireEvent.click(await screen.findByRole('switch', { name: "Stop every agent's to-dos" }));
    await waitFor(() => expect(transport.setWorkQueuesStopped).toHaveBeenCalled());
    expect(vi.mocked(transport.setWorkQueuesStopped).mock.calls[0]?.[0]).toBe(true);
  });

  it('sets how many to-dos run at once when focus leaves it', async () => {
    const transport = renderPage({});
    const input = await screen.findByLabelText('To-dos at once');
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(transport.updateWorkQueue).toHaveBeenCalledWith(MEMBER.agent!.manifestId, {
        target: 3,
      })
    );
  });

  it('says what is holding the next start', async () => {
    renderPage({ hold: 'agent-paused' });
    expect(await screen.findByText('Waiting: this agent is paused.')).toBeInTheDocument();
  });

  it('says nothing about a hold while off', async () => {
    renderPage({ hold: 'agent-paused', enabled: false });
    await screen.findByText('Give this agent work as a to-do.');
    expect(screen.queryByText('Waiting: this agent is paused.')).not.toBeInTheDocument();
  });
});
