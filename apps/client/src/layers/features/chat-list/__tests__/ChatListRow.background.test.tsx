/**
 * @vitest-environment jsdom
 *
 * The "working in the background" mark on a chat row (DOR-3844): a chat whose
 * turn is over but whose background jobs run on says so, with the count. It is
 * absent, never "0 jobs", when nothing is reported.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Session } from '@dorkos/shared/types';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { useSessionListStore } from '@/layers/entities/session';
import { ChatListRow } from '../ui/ChatListRow';
import type { ChatRow } from '../model/build-chat-list';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useRouterState: () => '/session',
}));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => useSessionListStore.getState().resetStatuses());
afterEach(cleanup);

const session: Session = {
  id: 'chat-watch',
  title: 'Watcher',
  createdAt: '2026-11-30T10:00:00.000Z',
  updatedAt: '2026-11-30T11:00:00.000Z',
  permissionMode: 'default',
  runtime: 'claude-code',
  cwd: '/projects/made-up',
};

function renderRow(status: ChatRow['status'] = 'idle') {
  const row: ChatRow = {
    session,
    status,
    lifecycle: status === 'running' ? 'streaming' : 'idle',
    lastUsedAt: null,
    startedFrom: null,
    spinOffs: [],
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={createMockTransport()}>
        <TooltipProvider>
          <ChatListRow
            row={row}
            activeSessionId={null}
            showRuntime={false}
            onOpen={vi.fn()}
            onFork={vi.fn()}
            onRename={vi.fn()}
            onCopyLink={vi.fn()}
            registerRow={() => null}
            search=""
            byId={new Map()}
          />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
}

const jobs = (lifecycle: SessionStatus['lifecycle'], runningSubagentCount: number) =>
  act(() =>
    useSessionListStore
      .getState()
      .setSessionStatus(session.id, { lifecycle, runningSubagentCount } as SessionStatus)
  );

describe('the working-in-the-background mark', () => {
  it('says how many jobs run on after the turn, and goes when they end', () => {
    renderRow();
    jobs('idle', 2);
    expect(screen.getByText('Working in the background (2 jobs)')).toBeInTheDocument();
    jobs('idle', 1);
    expect(screen.getByText('Working in the background (1 job)')).toBeInTheDocument();
    jobs('idle', 0);
    expect(screen.queryByText(/Working in the background/)).toBeNull();
  });

  it('says nothing when nothing is reported: never "0 jobs"', () => {
    renderRow();
    expect(screen.queryByText(/Working in the background/)).toBeNull();
  });

  it('stays out of a running row, whose verb already says it is busy', () => {
    renderRow('running');
    jobs('streaming', 1);
    expect(screen.queryByText(/Working in the background/)).toBeNull();
  });
});
