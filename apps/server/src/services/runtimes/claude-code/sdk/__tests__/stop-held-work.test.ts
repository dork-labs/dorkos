/**
 * "Stop all background work" on Claude Code, and the watcher rule both ways
 * (DOR-3844): a watcher an earlier reply started survives that reply ending,
 * an unrelated message, a per-reply Stop on a later reply and an idle period,
 * and ends on Stop all.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { AgentSession } from '../../agent-types.js';
import { stopHeldWork, type SessionEndingPort } from '../../end-sessions.js';
import { endTurnTasks, stopEveryTask } from '../turn-work-stop.js';

const receipt = (outcome: InterruptReceipt['outcome']): InterruptReceipt => ({
  outcome,
  runtime: 'claude-code',
});

/** A chat whose process holds `live` tasks, with a current reply and a Stop's leftovers. */
function chat(live: string[], session: Partial<AgentSession>) {
  const stopped: string[] = [];
  const port = {
    sessionStore: { findSession: () => session as AgentSession },
    persistent: { liveTaskIds: () => live },
    stopTask: async (_chat: string, taskId: string) => {
      stopped.push(taskId);
      return receipt('acked');
    },
  } as unknown as SessionEndingPort;
  return { port, stopped };
}

describe('stopEveryTask', () => {
  it('answers none with nothing to stop, and never asks', async () => {
    const stopTask = vi.fn();
    await expect(stopEveryTask([], stopTask)).resolves.toBe('none');
    expect(stopTask).not.toHaveBeenCalled();
  });

  it('answers ended when every stop is confirmed or the task had just ended', async () => {
    const outcomes: Record<string, InterruptReceipt['outcome']> = { a: 'acked', b: 'not-running' };
    await expect(
      stopEveryTask(['a', 'b', 'a'], async (id) => receipt(outcomes[id]!))
    ).resolves.toBe('ended');
  });

  it.each(['unconfirmed', 'failed'] as const)(
    'answers may-remain on a %s stop',
    async (outcome) => {
      const answers = { a: receipt('acked'), b: receipt(outcome) };
      await expect(stopEveryTask(['a', 'b'], async (id) => answers[id as 'a' | 'b'])).resolves.toBe(
        'may-remain'
      );
    }
  );

  it('answers may-remain when a stop throws', async () => {
    await expect(
      stopEveryTask(['a'], () => Promise.reject(new Error('process gone')))
    ).resolves.toBe('may-remain');
  });
});

describe('the watcher rule, both ways', () => {
  // An earlier reply started `watcher`; the process holds it after that reply ended.
  const watcher = 'task-watcher';

  it('a per-reply Stop on a later reply leaves the watcher running', async () => {
    const session = { turnTaskIds: new Map([['task-build', 'pnpm build']]) } as AgentSession;
    const stopTask = vi.fn(async (_taskId: string) => undefined);
    await endTurnTasks('chat-a', session, { stopTask } as unknown as Query, () => {});
    expect(stopTask.mock.calls.map(([id]) => id)).toEqual(['task-build']);
  });

  it('Stop all reaches the watcher, the current reply and what a Stop left running', async () => {
    const { port, stopped } = chat([watcher, 'task-build'], {
      turnTaskIds: new Map([['task-build', 'pnpm build']]),
      leftRunningTasks: new Map([['task-left', 'tail -f log']]),
    });
    await expect(stopHeldWork(port, 'chat-a')).resolves.toBe('ended');
    expect(stopped.sort()).toEqual(['task-build', 'task-left', watcher]);
  });

  it('answers none for a chat idle with nothing held', async () => {
    const { port, stopped } = chat([], {});
    await expect(stopHeldWork(port, 'chat-a')).resolves.toBe('none');
    expect(stopped).toEqual([]);
  });
});
