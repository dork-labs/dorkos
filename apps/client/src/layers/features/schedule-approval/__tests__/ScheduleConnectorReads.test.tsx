/**
 * A schedule's reads from connected apps (DOR-4832): named from what DorkOS matched, a refused
 * one says why and is never sent, and Approve sends exactly the account and version shown.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Task, TaskConnectorRead } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { ScheduleConnectorReads } from '../ui/ScheduleConnectorReads';

const LIST: TaskConnectorRead = {
  request: 'linear:LINEAR_LIST_LINEAR_ISSUES',
  toolkit: 'linear',
  operationSlug: 'LINEAR_LIST_LINEAR_ISSUES',
  status: 'ready',
  connectionId: 'conn-northwind',
  connectionLabel: 'Northwind',
  operationRevisionId: 'rev-list',
  toolkitVersion: '20261211_00',
};
const CREATE: TaskConnectorRead = {
  request: 'linear:LINEAR_CREATE_LINEAR_ISSUE',
  toolkit: 'linear',
  operationSlug: 'LINEAR_CREATE_LINEAR_ISSUE',
  status: 'refused',
  reason: 'not_a_read',
};

function renderReads(
  task: Partial<Task>,
  reads: TaskConnectorRead[],
  approve = vi.fn().mockResolvedValue({ reads })
) {
  const transport = createMockTransport({
    getTaskConnectorReads: vi.fn().mockResolvedValue({ reads }),
    approveTaskConnectorReads: approve,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <ScheduleConnectorReads
          task={{ id: 'task-1', permissionMode: 'dontAsk', ...task } as Task}
        />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

afterEach(cleanup);

describe('ScheduleConnectorReads', () => {
  it('shows nothing when the file asks for no reads', () => {
    const transport = renderReads({}, []);
    expect(screen.queryByText('Reads from connected apps')).toBeNull();
    expect(transport.getTaskConnectorReads).not.toHaveBeenCalled();
  });

  it('names each read, says why a write never runs, and approves only the read shown', async () => {
    const transport = renderReads({ requestedConnectorReads: [LIST.request, CREATE.request] }, [
      LIST,
      CREATE,
    ]);
    expect(await screen.findByText('Linear: List linear issues')).toBeInTheDocument();
    expect(screen.getByText('· Northwind')).toBeInTheDocument();
    expect(
      screen.getByText('This changes things, so it never runs on its own.')
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve this read' }));
    await waitFor(() =>
      expect(transport.approveTaskConnectorReads).toHaveBeenCalledWith('task-1', [
        { request: LIST.request, connectionId: 'conn-northwind', operationRevisionId: 'rev-list' },
      ])
    );
  });

  it('says the reads apply only at Never ask', async () => {
    renderReads({ requestedConnectorReads: [LIST.request], permissionMode: 'default' }, [LIST]);
    expect(
      await screen.findByText('Used only when runs are set to Never ask.')
    ).toBeInTheDocument();
  });

  it.each([
    ['precondition_failed', 'A read changed. Check it again.'],
    ['person_only', 'Couldn’t approve these reads.'],
  ])('says what a %s refusal means', async (code, words) => {
    const refused = Object.assign(new Error('refused'), { code });
    renderReads(
      { requestedConnectorReads: [LIST.request] },
      [LIST],
      vi.fn().mockRejectedValue(refused)
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this read' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });
});
