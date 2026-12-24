/**
 * @vitest-environment jsdom
 *
 * A schedule over the cron length cap says so on its row, where the person
 * looks at the schedule, not only in the server's log.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TASK_CRON_TOO_LONG_IN_FILE, TASK_CRON_TOO_LONG_OWN } from '@dorkos/shared/task-cron';
import type { Task } from '@dorkos/shared/types';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';

vi.mock('cronstrue', () => ({ default: { toString: () => 'Every minute' } }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

import { TaskRow } from '../ui/TaskRow';

const OVER_CAP = `${Array.from({ length: 60 }, (_, i) => i).join(',')} * * * ${'1,'.repeat(40)}2`;

const task: Task = {
  id: 'nightly',
  name: 'Nightly sweep',
  prompt: 'Sweep.',
  cron: '0 3 * * *',
  enabled: true,
  sticky: false,
  status: 'active',
  approvedAt: '2026-08-01T08:00:00.000Z',
  approvedBy: { kind: 'person', userId: null, name: 'Dalton' },
  approvedVia: 'created',
  agentId: null,
  timezone: null,
  defaultCron: '0 3 * * *',
  defaultTimezone: null,
  timingOverridden: false,
  packageOwned: null,
  approvalChanges: [],
  maxRuntime: null,
  permissionMode: 'acceptEdits',
  runtime: null,
  model: null,
  effort: null,
  account: null,
  filePath: '/home/user/.dork/tasks/nightly/SKILL.md',
  nextRun: null,
  createdAt: '2026-08-01T08:00:00.000Z',
  updatedAt: '2026-08-01T08:00:00.000Z',
  reason: null,
  proposedBySessionId: null,
  proposedByAgentPath: null,
  proposedByName: null,
  origin: null,
  reasonSource: null,
  nextRuns: [],
};

function renderRow(row: Task) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={createMockTransport()}>
        <TooltipProvider>
          <TaskRow task={row} expanded={false} onToggleExpand={vi.fn()} onEdit={vi.fn()} />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
}

afterEach(cleanup);

describe('a schedule over the cron length cap', () => {
  it('says so on a parked file row that is switched off and draws no card', () => {
    renderRow({
      ...task,
      cron: null,
      enabled: false,
      status: 'pending_approval',
      origin: 'file',
      reason: TASK_CRON_TOO_LONG_IN_FILE,
      reasonSource: 'dorkos',
    });

    expect(screen.getByText(TASK_CRON_TOO_LONG_IN_FILE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
  });

  it("points at the file for a long cron not yet re-synced, and at the app for a person's own", () => {
    expect(new TextEncoder().encode(OVER_CAP).length).toBeGreaterThan(256);
    const { unmount } = renderRow({ ...task, cron: OVER_CAP });
    expect(screen.getByText(TASK_CRON_TOO_LONG_IN_FILE)).toBeTruthy();
    unmount();

    renderRow({ ...task, cron: OVER_CAP, timingOverridden: true });
    expect(screen.getByText(TASK_CRON_TOO_LONG_OWN)).toBeTruthy();
  });

  it('says nothing for a schedule within the cap', () => {
    const { container } = renderRow(task);
    expect(container.querySelector('[data-slot="task-park-reason"]')).toBeNull();
  });
});
