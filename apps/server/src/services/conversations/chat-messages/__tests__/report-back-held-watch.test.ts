/**
 * A spin-off that reported "still working" keeps watching its own work
 * (`report-back/held-work-watch.ts`): when the work goes away and no later
 * turn ran, nothing else will start the chat again, so it is woken once.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { ChatReportBack, DEFER_MAX_MS, type ChatReportBackDeps } from '../chat-report-back.js';
import { HELD_RECHECK_MS, HELD_WATCH_MAX_MS } from '../report-back/held-work-watch.js';

const CHILD = 'child-chat';
const PARENT = 'parent-chat';
const NOW = Date.parse('2026-12-09T09:00:00.000Z');

const status = (lifecycle: SessionStatus['lifecycle'] = 'idle') =>
  ({ lifecycle, limit: null }) as SessionStatus;

/** A spin-off whose turn ended holding work, with a clock, a hold and timers the test moves. */
function heldSpinOff(over: Partial<ChatReportBackDeps> = {}) {
  const state = { holds: true, lifecycle: 'idle' as SessionStatus['lifecycle'], at: NOW };
  const timers: Array<{ ms: number; run: () => void }> = [];
  const send = vi.fn().mockResolvedValue({ messageId: 'r1', chatId: PARENT, status: 'working' });
  const wakeHeld = vi.fn(async () => true);
  const deps: ChatReportBackDeps = {
    service: { send },
    store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
    reportTargetOf: (id) => (id === CHILD ? { parentSessionId: PARENT } : null),
    agentPathOf: async () => '/agents/builder',
    holdsBackgroundWork: async () => state.holds,
    statusOf: () => status(state.lifecycle),
    history: async (): Promise<HistoryMessage[]> => [
      { id: 'a1', role: 'assistant', content: 'Waiting on CI.' },
    ],
    delay: async () => {},
    now: () => state.at,
    later: (ms, run) => void timers.push({ ms, run }),
    wakeHeld,
    ...over,
  };
  const reportBack = new ChatReportBack(deps);
  /** Run the next timer, after moving the clock to it, and let it finish. */
  const tick = async () => {
    const next = timers.shift();
    if (!next) return undefined;
    state.at += next.ms;
    next.run();
    await new Promise((resolve) => setImmediate(resolve));
    return next.ms;
  };
  /** End the turn holding work, then run the report's waits until "still working" went. */
  const reportStillWorking = async () => {
    await reportBack.onTurnEnd(CHILD, status(), { from: NOW - 60_000, to: NOW });
    state.at = NOW + DEFER_MAX_MS - 5_000;
    while (send.mock.calls.length === 0 && timers.length > 0) await tick();
    expect(send.mock.calls[0]![1].summary).toBe('Still working');
  };
  return { reportBack, state, timers, send, wakeHeld, tick, reportStillWorking };
}

describe('after "still working", the spin-off watches its own work', () => {
  it('wakes the chat once when the work goes away with no later turn', async () => {
    // Purpose: fails if a report that said "still working" is the last anyone hears.
    const { state, timers, wakeHeld, tick, reportStillWorking } = heldSpinOff();
    await reportStillWorking();
    const since = state.at;
    expect(timers.map((t) => t.ms)).toEqual([HELD_RECHECK_MS]);
    // Still held: it looks again later, and wakes nobody.
    await tick();
    expect(wakeHeld).not.toHaveBeenCalled();
    expect(timers.map((t) => t.ms)).toEqual([HELD_RECHECK_MS]);
    // The work is gone and no turn opened.
    state.holds = false;
    await tick();
    expect(wakeHeld).toHaveBeenCalledTimes(1);
    expect(wakeHeld).toHaveBeenCalledWith(CHILD, since);
    expect(timers).toEqual([]);
  });

  it('wakes nobody when a later turn ran: that turn reports', async () => {
    const { reportBack, state, wakeHeld, tick, timers, reportStillWorking } = heldSpinOff();
    await reportStillWorking();
    state.holds = false;
    await reportBack.onTurnEnd(CHILD, status(), { from: state.at, to: state.at + 1_000 });
    while (timers.length > 0) await tick();
    expect(wakeHeld).not.toHaveBeenCalled();
  });

  it('waits on while a turn is open', async () => {
    const { state, wakeHeld, tick, timers, reportStillWorking } = heldSpinOff();
    await reportStillWorking();
    state.holds = false;
    state.lifecycle = 'streaming';
    await tick();
    expect(wakeHeld).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
  });

  it('gives up after the ceiling while the work runs on, waking nobody', async () => {
    const { wakeHeld, tick, timers, reportStillWorking } = heldSpinOff();
    await reportStillWorking();
    let looks = 0;
    while (timers.length > 0 && looks < 100) {
      await tick();
      looks += 1;
    }
    expect(timers).toEqual([]);
    expect(looks).toBe(HELD_WATCH_MAX_MS / HELD_RECHECK_MS);
    expect(wakeHeld).not.toHaveBeenCalled();
  });

  it('stops watching when report-back stops', async () => {
    const { reportBack, state, wakeHeld, tick, reportStillWorking } = heldSpinOff();
    await reportStillWorking();
    reportBack.stop();
    state.holds = false;
    await tick();
    expect(wakeHeld).not.toHaveBeenCalled();
  });
});
