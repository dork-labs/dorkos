import { expect, it, vi } from 'vitest';
import { makeAppServerHarness, PERSON_HOME } from '../../__tests__/app-server-harness.js';
import type { BackgroundWake } from '../background-work.js';

it.each(['one', 'all', 'all then exit'] as const)(
  'reports one stopped helper and releases the idle process after Stop %s',
  async (mode) => {
    const stopAckMs = 100;
    const h = makeAppServerHarness({ stopAckMs });
    const seen: BackgroundWake[] = [];
    h.transport.onWake((wake) => {
      seen.push(wake);
      return true;
    });
    const helper = 'worker';
    const item = {
      type: 'subAgentActivity',
      id: 'start',
      agentThreadId: helper,
      agentPath: '/root/worker',
    };
    h.host.home(PERSON_HOME).nextTurn((ctx) => {
      ctx.server.loaded.set(helper, {
        id: helper,
        loadParams: {},
        turnStarts: [],
        activeTurn: {
          id: 'work',
          threadId: helper,
          interrupted: new Promise<void>(() => {}),
          steered: [],
          done: false,
        },
      });
      ctx.emit('item/completed', { item: { ...item, kind: 'started' } });
      ctx.complete('completed');
    });
    try {
      await h.run(h.request({ sessionId: 'chat' }));
      const fake = h.host.processes[0]!;
      const proc = h.pool.list()[0]!;
      if (mode === 'one') {
        expect(await h.transport.stopTask('chat', helper)).toMatchObject({ outcome: 'acked' });
      } else {
        expect(await h.transport.stopBackgroundWork('chat')).toBe('ended');
      }
      expect(fake.requestsOf('turn/interrupt')).toEqual([{ threadId: helper, turnId: 'work' }]);
      const end = (threadId: string, id: string) =>
        fake.send({
          method: 'turn/completed',
          params: { threadId, turn: { id, status: 'interrupted' } },
        });
      end('someone-else', 'work');
      end(helper, 'old-work');
      proc.stale = true;
      await h.pool.reapOnce();
      expect(proc.isOpen).toBe(true);
      // Codex 0.180 sends this on the child and may omit the parent activity entirely.
      if (mode === 'one') await new Promise((resolve) => setTimeout(resolve, stopAckMs + 40));
      if (mode === 'all then exit') fake.exit(0);
      else end(helper, 'work');
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]?.startTurn).toBe(false);
      expect(seen[0]?.completions).toEqual([
        expect.objectContaining({ taskId: helper, status: 'stopped', wakes: false }),
      ]);
      expect(await h.transport.stopTask('chat', helper)).toMatchObject({ outcome: 'not-running' });
      if (mode !== 'all then exit')
        fake.send({
          method: 'item/completed',
          params: {
            threadId: h.bindings[0]!.threadId,
            turnId: 'parent',
            item: { ...item, id: 'late', kind: 'interrupted' },
          },
        });
      await h.pool.reapOnce();
      expect(proc.isOpen).toBe(false);
      expect(h.transport.isSegmentPending('chat')).toBe(false);
      expect(seen).toHaveLength(1);
    } finally {
      await h.pool.shutdown();
    }
  }
);
