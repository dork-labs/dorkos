// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { SessionSnapshot } from '@dorkos/shared/session-stream';
import { useSessionStreamStore } from '@/layers/entities/session';
import { SessionRunNotice } from '../ui/SessionRunNotice';
import { RestoredDraftNotice } from '../ui/RestoredDraftNotice';

const SID = 'chat-1';

/** The run the record retired after its process died. */
const DIED: ChatRun = {
  id: '01RUNDEMO00000000000000000',
  chatSeq: 1,
  status: 'ended',
  openedBy: 'caller',
  attempt: 1,
  waitReason: null,
  queueMessageId: null,
  queuePosition: null,
  waitingOnPerson: false,
  ending: 'process_died',
  notice: 'restart_stopped',
  runtimeTurnRef: 3,
  warnings: [],
  createdAt: '2026-11-25T09:00:00.000Z',
  startedAt: '2026-11-25T09:00:01.000Z',
  endedAt: '2026-11-25T09:02:00.000Z',
};

/** A snapshot carrying these runs. */
function snapshotWith(runs: ChatRun[]): SessionSnapshot {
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
    cursor: 2,
  };
}

afterEach(() => {
  cleanup();
  useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [], pinnedSessionId: null });
});

describe('the line about how the last run ended', () => {
  it('keeps the original Stop pending until the run update confirms it', () => {
    const original: ChatRun = {
      ...DIED,
      status: 'queued',
      ending: null,
      runtimeTurnRef: null,
      startedAt: null,
      endedAt: null,
      notice: 'extension_stop_pending',
    };
    const newer: ChatRun = {
      ...original,
      id: '01RUNNEXT00000000000000000',
      chatSeq: 2,
      notice: null,
    };
    act(() => useSessionStreamStore.getState().applySnapshot(SID, snapshotWith([original, newer])));
    render(<SessionRunNotice sessionId={SID} />);
    expect(screen.getByRole('status').textContent).toBe(
      'Stop requested. Waiting for the computer to confirm.'
    );
    act(() =>
      useSessionStreamStore
        .getState()
        .applyEvent(SID, { type: 'run_update', seq: 3, runs: [newer] })
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says DorkOS restarted, from the run record, and goes once a newer run is sent', () => {
    act(() => useSessionStreamStore.getState().applySnapshot(SID, snapshotWith([DIED])));
    render(<SessionRunNotice sessionId={SID} />);

    expect(screen.getByRole('status').textContent).toBe(
      'DorkOS restarted during this reply, so it stopped. Send a message to continue.'
    );

    act(() =>
      useSessionStreamStore.getState().applyEvent(SID, {
        type: 'run_update',
        seq: 3,
        runs: [
          DIED,
          {
            ...DIED,
            id: '01RUNNEXT00000000000000000',
            chatSeq: 2,
            status: 'queued',
            ending: null,
            notice: null,
          },
        ],
      })
    );
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('the line of a message that waited too long', () => {
  it('says it was not sent, once', () => {
    const late: ChatRun = {
      ...DIED,
      status: 'cancelled',
      ending: null,
      runtimeTurnRef: null,
      startedAt: null,
      notice: 'waited_too_long',
    };
    act(() => useSessionStreamStore.getState().applySnapshot(SID, snapshotWith([late])));
    render(<SessionRunNotice sessionId={SID} />);
    expect(screen.getAllByRole('status').map((line) => line.textContent)).toEqual([
      'This message waited too long and was not sent.',
    ]);
  });
});

describe('a restored draft’s line', () => {
  it('says the message may not have been seen, and offers Discard', async () => {
    const onDiscard = vi.fn();
    render(<RestoredDraftNotice onDiscard={onDiscard} />);

    expect(screen.getByRole('status').textContent).toContain(
      'DorkOS restarted. This message may not have been seen.'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});

describe('the lines of a run on another computer (W17)', () => {
  it.each<[ChatRun['notice'], string | undefined, string]>([
    [
      'lost_contact_unknown',
      'Studio box',
      'Lost touch with Studio box during this reply. How it ended is unknown.',
    ],
    [
      'lost_contact_unknown',
      undefined,
      'Lost touch with the other computer during this reply. How it ended is unknown.',
    ],
    [
      'computer_restarted',
      'Studio box',
      'Studio box restarted during this reply, so it stopped. Send a message to continue.',
    ],
    [
      'computer_restarted',
      undefined,
      'The other computer restarted during this reply, so it stopped. Send a message to continue.',
    ],
    ['waiting_on_computer', 'Studio box', 'Waiting to hear from Studio box.'],
  ])('%s with %s reads as the home names it', (notice, computerName, line) => {
    const run: ChatRun = { ...DIED, notice, ...(computerName ? { computerName } : {}) };
    act(() => useSessionStreamStore.getState().applySnapshot(SID, snapshotWith([run])));
    render(<SessionRunNotice sessionId={SID} />);
    expect(screen.getByRole('status').textContent).toBe(line);
  });

  it.each<[Parameters<typeof RestoredDraftNotice>[0]['row'], string]>([
    [
      { restoredFrom: { why: 'lost_contact', computerName: 'Studio box' } },
      'Lost touch with Studio box. Your draft is back.',
    ],
    [
      { restoredFrom: { why: 'computer_restarted' } },
      'The other computer restarted. Your draft is back.',
    ],
    [
      { restoredFrom: { why: 'start_failed', computerName: 'Studio box' } },
      'Studio box couldn’t start this. Its disk may be full. Your draft is back.',
    ],
    [
      { restoredFrom: { why: 'lost_contact', computerName: 'Studio box' }, answeredLate: true },
      'Your agent did answer this. Send it again only if needed.',
    ],
    [
      { restoredFrom: { why: 'computer_busy' } },
      'Not sent. Every agent on this computer was busy.',
    ],
  ])('a restored draft says why its words came back', (row, line) => {
    render(<RestoredDraftNotice onDiscard={vi.fn()} row={row} />);
    expect(screen.getByRole('status').textContent).toContain(line);
  });
});
