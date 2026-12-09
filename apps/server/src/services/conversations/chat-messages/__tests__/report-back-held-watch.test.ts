/**
 * A chat whose turn ended holding background work keeps watching it
 * (`report-back/held-work-watch.ts`): when the work goes away and no later turn
 * ran, nothing else will start the chat again, so it is woken once. Not after
 * the work was stopped on purpose. Over a real chat-message store.
 */
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { ChatReportBack, DEFER_MAX_MS, type ChatReportBackDeps } from '../chat-report-back.js';
import { ChatMessageStore } from '../chat-message-store.js';
import {
  HELD_RECHECK_MS,
  HELD_WATCH_MAX_MS,
  stoppedOnPurposeSince,
} from '../report-back/held-work-watch.js';
import { backgroundEndingWriter } from '../stops/background-stop-record.js';

const CHILD = 'child-chat';
const LONE = 'lone-chat';
const PARENT = 'parent-chat';
const NOW = Date.parse('2026-12-09T09:00:00.000Z');

const status = (lifecycle: SessionStatus['lifecycle'] = 'idle') =>
  ({ lifecycle, limit: null }) as SessionStatus;

/** A chat whose turn ends holding work, with a clock, a hold and timers the test moves. */
function held(over: Partial<ChatReportBackDeps> = {}) {
  const state = { holds: true, lifecycle: 'idle' as SessionStatus['lifecycle'], at: NOW };
  const timers: Array<{ due: number; ms: number; run: () => void }> = [];
  const send = vi.fn().mockResolvedValue({ messageId: 'r1', chatId: PARENT, status: 'working' });
  const store = new ChatMessageStore(createTestDb(), () => new Date(state.at));
  const wake = vi.fn(async () => true);
  const deps: ChatReportBackDeps = {
    service: { send },
    store,
    reportTargetOf: (id) => (id === CHILD ? { parentSessionId: PARENT } : null),
    agentPathOf: async () => '/agents/builder',
    holdsBackgroundWork: async () => state.holds,
    statusOf: () => status(state.lifecycle),
    history: async (): Promise<HistoryMessage[]> => [
      { id: 'a1', role: 'assistant', content: 'Waiting on CI.' },
    ],
    delay: async () => {},
    now: () => state.at,
    later: (ms, run) => void timers.push({ due: state.at + ms, ms, run }),
    held: { wake, stoppedSince: stoppedOnPurposeSince(store, async (id) => id) },
    ...over,
  };
  const reportBack = new ChatReportBack(deps);
  /** Run the timer due first, after moving the clock to it, and let it finish. */
  const tick = async () => {
    timers.sort((a, b) => a.due - b.due);
    const next = timers.shift();
    if (!next) return undefined;
    state.at = Math.max(state.at, next.due);
    next.run();
    await new Promise((resolve) => setImmediate(resolve));
    return next.ms;
  };
  /** The watch's own looks, still to come. */
  const looks = () => timers.filter((t) => t.ms === HELD_RECHECK_MS);
  const end = async (chat: string, lifecycle: SessionStatus['lifecycle'] = 'idle') => {
    await reportBack.onTurnEnd(chat, status(lifecycle), { from: state.at - 60_000, to: state.at });
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { reportBack, state, timers, send, store, wake, tick, looks, end };
}

describe('a turn that ends holding work is watched, in every chat', () => {
  it('wakes a chat nobody started once its work is gone with no later turn', async () => {
    // Purpose: fails if only a spin-off's "still working" report ever watched its work.
    const { state, wake, tick, looks, end } = held();
    await end(LONE);
    expect(looks()).toHaveLength(1);
    await tick();
    expect(wake).not.toHaveBeenCalled();
    state.holds = false;
    await tick();
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(LONE, NOW);
    expect(looks()).toEqual([]);
  });

  it('wakes a spin-off whose work went away in its first 15 minutes, after its report', async () => {
    // The report says "finished" once the work is released; the chat itself still owes a turn.
    const { state, send, wake, tick, end } = held();
    await end(CHILD);
    state.holds = false;
    await tick();
    expect(send.mock.calls[0]![1].summary).toBe('Finished');
    expect(wake).not.toHaveBeenCalled();
    while (wake.mock.calls.length === 0 && (await tick()) !== undefined);
    expect(wake).toHaveBeenCalledWith(CHILD, NOW);
  });

  it('wakes a spin-off after it reported "still working" and the work then went away', async () => {
    const { state, send, wake, tick, end } = held();
    await end(CHILD);
    while (send.mock.calls.length === 0) await tick();
    expect(send.mock.calls[0]![1].summary).toBe('Still working');
    expect(state.at - NOW).toBeGreaterThanOrEqual(DEFER_MAX_MS);
    state.holds = false;
    while (wake.mock.calls.length === 0 && (await tick()) !== undefined);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('wakes nobody when a later turn ran, or while a turn is open', async () => {
    const { state, wake, tick, looks, end } = held();
    await end(LONE);
    state.lifecycle = 'streaming';
    state.holds = false;
    await tick();
    expect(wake).not.toHaveBeenCalled();
    expect(looks()).toHaveLength(1);
    state.lifecycle = 'idle';
    await end(LONE);
    while ((await tick()) !== undefined);
    expect(wake).not.toHaveBeenCalled();
  });

  it('watches nothing after a stopped turn', async () => {
    const { looks, end } = held();
    await end(LONE, 'interrupted');
    expect(looks()).toEqual([]);
  });

  it('gives up after the ceiling while the work runs on, waking nobody', async () => {
    const { wake, tick, looks, end } = held();
    await end(LONE);
    let count = 0;
    while (looks().length > 0 && count < 100) {
      await tick();
      count += 1;
    }
    expect(count).toBe(HELD_WATCH_MAX_MS / HELD_RECHECK_MS);
    expect(wake).not.toHaveBeenCalled();
  });

  it('stops watching when report-back stops', async () => {
    const { reportBack, state, wake, tick, end } = held();
    await end(LONE);
    reportBack.stop();
    state.holds = false;
    await tick();
    expect(wake).not.toHaveBeenCalled();
  });
});

describe('work stopped on purpose wakes nobody', () => {
  it.each([
    ['a person’s "Stop all background work"', undefined],
    ['a pause', 'pause'],
    ['the four-hour ceiling, which woke the chat itself', 'ceiling'],
  ] as const)('%s', async (_name, reason) => {
    // Purpose: fails if the watch wakes a chat right after it was stopped on purpose.
    const { state, store, wake, tick, end } = held();
    await end(LONE);
    state.at += 60_000;
    const writer = backgroundEndingWriter({
      store,
      canonicalId: async (id) => id,
      announce: () => {},
    });
    await writer({
      sessionId: LONE,
      reason: reason ?? 'credits',
      jobs: 1,
      outcome: 'ended',
      at: state.at,
    });
    state.holds = false;
    while ((await tick()) !== undefined);
    expect(wake).not.toHaveBeenCalled();
  });

  it('a chat_stop from another chat', async () => {
    const { state, store, wake, tick, end } = held();
    await end(LONE);
    state.at += 60_000;
    store.insert({
      id: 'stop-1',
      toSessionId: LONE,
      fromSessionId: PARENT,
      fromAgentPath: '/agents/lead',
      fromAgentId: null,
      fromAgentName: 'Lead',
      fromChatTitle: null,
      kind: 'stop',
      text: '',
      summary: null,
      nonce: null,
      delivery: 'interrupt',
      status: 'failed',
      queueMessageId: null,
      ceilingJson: JSON.stringify('runtime-default'),
      replyToId: null,
    });
    state.holds = false;
    while ((await tick()) !== undefined);
    expect(wake).not.toHaveBeenCalled();
  });

  it('a stop before the turn ended does not count', async () => {
    const { state, store, wake, tick, end } = held();
    const writer = backgroundEndingWriter({
      store,
      canonicalId: async (id) => id,
      announce: () => {},
    });
    await writer({ sessionId: LONE, reason: 'pause', jobs: 1, outcome: 'ended', at: state.at });
    state.at += 60_000;
    await end(LONE);
    state.holds = false;
    while (wake.mock.calls.length === 0 && (await tick()) !== undefined);
    expect(wake).toHaveBeenCalledTimes(1);
  });
});
