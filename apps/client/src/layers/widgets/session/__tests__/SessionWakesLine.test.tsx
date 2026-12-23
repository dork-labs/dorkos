// @vitest-environment jsdom
/**
 * The line above the composer while a chat waits on something (spec
 * `one-wake-and-watchers` §8.2, §8.4): what it waits on and until when, the
 * app-off line, the waiting count with its reason, the list and Stop waiting.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { SessionSnapshot } from '@dorkos/shared/session-stream';
import type { ChatWakes } from '@dorkos/shared/wake-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { useSessionStreamStore } from '@/layers/entities/session';
import { TransportProvider } from '@/layers/shared/model';
import { SessionWakesLine } from '../ui/SessionWakesLine';

const SID = 'chat-demo-1';
const SOON = Date.now() + 2 * 24 * 60 * 60 * 1000;

const WATCH = {
  id: '01WAKEDEMO0000000000000000',
  appName: 'PR Watcher',
  label: 'PR #123 in acme/site',
  notAfter: SOON,
  appOn: true,
};

/** A run of the chat, waiting in line behind its turn. */
const QUEUED: ChatRun = {
  id: '01RUNWAKE00000000000000000',
  chatSeq: 2,
  status: 'queued',
  openedBy: 'caller',
  attempt: 1,
  waitReason: 'chat_busy',
  queueMessageId: 'queue-row-1',
  queuePosition: 1,
  waitingOnPerson: false,
  ending: null,
  notice: null,
  runtimeTurnRef: null,
  warnings: [],
  createdAt: '2026-12-01T09:00:00.000Z',
  startedAt: null,
  endedAt: null,
};

function snapshotWith(wakes: ChatWakes, runs: ChatRun[] = []): SessionSnapshot {
  return {
    messages: [],
    inProgressTurn: null,
    status: {
      contextUsage: null,
      cost: null,
      usage: null,
      cacheStats: null,
      model: null,
      permissionMode: 'default',
      todoCounts: null,
      runningSubagentCount: 0,
      lifecycle: 'idle',
      lastError: null,
      limit: null,
      accountUsage: null,
    },
    pendingInteractions: [],
    queuedMessages: [],
    canvas: [],
    runs,
    wakes,
    cursor: 2,
  };
}

function renderLine() {
  const transport = createMockTransport();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  render(<SessionWakesLine sessionId={SID} />, { wrapper: wrap });
  return transport;
}

const apply = (wakes: ChatWakes, runs: ChatRun[] = []) =>
  act(() => useSessionStreamStore.getState().applySnapshot(SID, snapshotWith(wakes, runs)));

afterEach(() => {
  cleanup();
  useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [], pinnedSessionId: null });
});

describe('the line above the composer', () => {
  it('shows nothing while the chat waits on nothing', () => {
    apply({ watching: [], pending: [], ended: [] });
    renderLine();
    expect(screen.queryByTestId('session-wakes-line')).toBeNull();
  });

  it('says what one watch waits on, and how many things when there are several', () => {
    apply({ watching: [WATCH], pending: [], ended: [] });
    renderLine();
    expect(screen.getByTestId('session-wakes-line').textContent).toMatch(
      /^Waiting on PR #123 in acme\/site · until /
    );
    act(() =>
      useSessionStreamStore.getState().applyEvent(SID, {
        type: 'wakes_update',
        seq: 3,
        wakes: {
          watching: [WATCH, { ...WATCH, id: '01WAKEDEMO2', label: 'PR #9 in acme/docs' }],
          pending: [],
          ended: [],
        },
      })
    );
    expect(screen.getByTestId('session-wakes-line').textContent).toMatch(
      /^Waiting on 2 things · until /
    );
  });

  it('says when the app is off, so nothing can arrive', () => {
    apply({ watching: [{ ...WATCH, appOn: false }], pending: [], ended: [] });
    renderLine();
    expect(screen.getByTestId('session-wakes-line').textContent).toBe(
      'Waiting on PR #123 in acme/site. PR Watcher is off, so nothing can arrive.'
    );
  });

  it('counts a wake with no turn yet, with why its run waits, and stops counting once it runs', () => {
    const pending = [{ fireId: 'fire-1', runId: QUEUED.id, appName: 'PR Watcher' }];
    apply({ watching: [], pending, ended: [] }, [QUEUED]);
    renderLine();
    expect(screen.getByTestId('session-wakes-line').textContent).toBe(
      '1 wake waiting to run · after this turn'
    );
    act(() =>
      useSessionStreamStore.getState().applyEvent(SID, {
        type: 'run_update',
        seq: 3,
        runs: [{ ...QUEUED, status: 'running', waitReason: null }],
      })
    );
    expect(screen.queryByTestId('session-wakes-line')).toBeNull();
  });

  it('opens a list whose Stop waiting stops that watch', async () => {
    apply({ watching: [WATCH], pending: [], ended: [] });
    const transport = renderLine();
    await userEvent.click(screen.getByRole('button', { name: 'Show what this chat waits on' }));
    expect(screen.getAllByTestId('session-wakes-row')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));
    expect(transport.stopWaiting).toHaveBeenCalledWith(WATCH.id);
    expect(screen.getByRole('button', { name: 'Stop waiting' })).toHaveProperty('disabled', true);
  });
});
