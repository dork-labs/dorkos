/**
 * @vitest-environment jsdom
 */
/**
 * The To-dos page (spec `heartbeats` §12, DOR-5705): one ranked list. On your own agent the queue's
 * switches sit on top, each open to-do says whether it is running, waiting or held and why, and
 * the rows move. On someone else's agent it is facts only, like every other row of their profile.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import type { TodoPromiseListItem, TodoRun } from '@dorkos/shared/todo-promise-schemas';
import type { WorkQueue } from '@dorkos/shared/work-queue-schemas';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { TransportProvider } from '@/layers/shared/model';
import { TodoPromisesPage } from '../ui/pages/TodoPromisesPage';

afterEach(() => cleanup());

const byId = (id: string): TeamMember => MOCK_TEAM_ROSTER.find((member) => member.id === id)!;
const MANAGED = byId('agent-warden');
const PRIYA: TeamMember = {
  id: 'person-priya',
  kind: 'human',
  displayName: 'Priya',
  handle: 'priya',
  isSelf: false,
  ownerId: null,
  origin: 'local',
  person: { role: null, lastSeenAt: null },
} as TeamMember;
const OTHERS_AGENT: TeamMember = { ...byId('agent-cartographer'), ownerId: PRIYA.id };
const ROSTER = [...MOCK_TEAM_ROSTER, PRIYA, OTHERS_AGENT];

/** One open to-do of the agent. */
function todo(
  member: TeamMember,
  id: string,
  what: string,
  rank: string | null,
  run: TodoRun
): TodoPromiseListItem {
  return {
    id,
    agentId: member.agent!.manifestId,
    to: null,
    what,
    dueAt: null,
    originalDueAt: null,
    scoreDueAt: null,
    moveCount: 0,
    confirmState: null,
    delivered: null,
    rank,
    state: 'open',
    overdue: false,
    sourceSessionId: null,
    sourceRoomEntryId: null,
    createdAt: '2026-10-10T09:00:00.000Z',
    closedAt: null,
    note: null,
    run,
  };
}

/** Draw the page over three ranked to-dos and a queue, and hand back the transport. */
function renderPage(member: TeamMember, queue: Partial<WorkQueue> = {}) {
  const transport = createMockTransport();
  vi.mocked(transport.listTodoPromises).mockResolvedValue({
    // Out of order on purpose: the list draws them by rank, the order they start in.
    todoPromises: [
      todo(member, 'c3', 'Write the notes', null, { state: 'own', reason: null }),
      todo(member, 'c2', 'Ship the fix', 'n', { state: 'waiting', reason: 'slot' }),
      todo(member, 'c1', 'Review the plan', 'g', { state: 'running', reason: null }),
    ],
  });
  const full: WorkQueue = {
    agentId: member.agent!.manifestId,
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
        <TodoPromisesPage member={member} roster={ROSTER} onPush={() => undefined} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

/** The open rows' titles, top to bottom. */
function openTitles(): string[] {
  const list = screen.getByRole('list', { name: 'Open to-dos' });
  return within(list)
    .getAllByRole('listitem')
    .map((row) => row.querySelector('p')!.textContent ?? '');
}

describe('TodoPromisesPage on your own agent', () => {
  it('draws one list in the order its to-dos start, each saying why it is or isn’t starting', async () => {
    renderPage(MANAGED);
    await screen.findByText('Running');
    expect(openTitles()).toEqual(['Review the plan', 'Ship the fix', 'Write the notes']);
    expect(screen.getByText('Waiting for a free slot')).toBeInTheDocument();
    expect(screen.getByText('Its own; worked on its heartbeat')).toBeInTheDocument();
  });

  it('gives you the controls: mark kept, add, and a grip to move each row', async () => {
    renderPage(MANAGED);
    await screen.findByText('Ship the fix');
    expect(screen.getByRole('button', { name: 'Mark kept: Ship the fix' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to-do' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move Ship the fix' })).toBeInTheDocument();
  });

  it('moves a row up with ⌥↑ and saves its new rank', async () => {
    const transport = renderPage(MANAGED);
    vi.mocked(transport.updateTodo).mockResolvedValue({} as never);
    const grip = await screen.findByRole('button', { name: 'Move Ship the fix' });
    fireEvent.keyDown(grip, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(transport.updateTodo).toHaveBeenCalledTimes(1));
    const [id, body] = vi.mocked(transport.updateTodo).mock.calls[0]!;
    expect(id).toBe('c2');
    expect((body as { rank: string }).rank < 'g').toBe(true);
  });

  it('turns its to-dos off', async () => {
    const transport = renderPage(MANAGED);
    fireEvent.click(await screen.findByRole('switch', { name: 'Start to-dos on their own' }));
    await waitFor(() =>
      expect(transport.updateWorkQueue).toHaveBeenCalledWith(MANAGED.agent!.manifestId, {
        enabled: false,
      })
    );
  });

  it("stops every agent's to-dos", async () => {
    const transport = renderPage(MANAGED);
    vi.mocked(transport.setWorkQueuesStopped).mockResolvedValue({ stopped: true });
    fireEvent.click(await screen.findByRole('switch', { name: "Stop every agent's to-dos" }));
    await waitFor(() => expect(transport.setWorkQueuesStopped).toHaveBeenCalled());
    expect(vi.mocked(transport.setWorkQueuesStopped).mock.calls[0]?.[0]).toBe(true);
  });

  it('sets how many run at once when focus leaves it', async () => {
    const transport = renderPage(MANAGED);
    const input = await screen.findByLabelText('To-dos at once');
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(transport.updateWorkQueue).toHaveBeenCalledWith(MANAGED.agent!.manifestId, {
        target: 3,
      })
    );
  });

  it('says what holds the next start, and nothing about it while off', async () => {
    renderPage(MANAGED, { hold: 'agent-paused' });
    expect(await screen.findByText('Held: this agent is paused.')).toBeInTheDocument();
    cleanup();
    renderPage(MANAGED, { hold: 'agent-paused', enabled: false });
    await screen.findByLabelText('To-dos at once');
    expect(screen.queryByText('Held: this agent is paused.')).not.toBeInTheDocument();
  });

  it('offers no daily cap anywhere (DOR-5705)', async () => {
    renderPage(MANAGED);
    await screen.findByLabelText('To-dos at once');
    expect(screen.queryByText(/a day|daily|per day/i)).not.toBeInTheDocument();
  });
});

describe('TodoPromisesPage on someone else’s agent', () => {
  it('shows the same order and run words as facts, with no controls and no queue', async () => {
    const transport = renderPage(OTHERS_AGENT);
    await screen.findByText('Ship the fix');
    expect(openTitles()).toEqual(['Review the plan', 'Ship the fix', 'Write the notes']);
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(transport.getWorkQueue).not.toHaveBeenCalled();
  });
});
