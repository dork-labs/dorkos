/** A person's "Stop all background work" and the line it saves (DOR-3844). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import { ChatMessageStore } from '../../chat-message-store.js';
import { backgroundStopNotice, recordBackgroundStop } from '../background-stop-record.js';

let store: ChatMessageStore;
let clock = Date.UTC(2026, 10, 30, 21, 0, 0);
beforeEach(() => {
  store = new ChatMessageStore(createTestDb(), () => new Date((clock += 1000)));
});

const deps = (answer: BackgroundStopAnswer) => ({
  store,
  stopBackgroundWork: vi.fn(async () => answer),
  canonicalId: async () => 'chat-canonical',
  announce: vi.fn(),
});

describe('recordBackgroundStop', () => {
  it.each(['ended', 'may-remain'] as const)(
    'saves one line under the canonical id when it answers %s, and tells the windows',
    async (answer) => {
      const d = deps(answer);
      await expect(recordBackgroundStop(d, 'chat-a', 'req-1')).resolves.toBe(answer);
      const rows = store.listBackgroundStopsOf('chat-canonical');
      expect(rows.map(backgroundStopNotice)).toEqual([
        { id: 'background-stop-req-1', background: answer, at: rows[0]!.createdAt },
      ]);
      expect(d.announce).toHaveBeenCalledWith('chat-a');
    }
  );

  it('saves one line for a retried request', async () => {
    const d = deps('ended');
    await recordBackgroundStop(d, 'chat-a', 'req-1');
    await recordBackgroundStop(d, 'chat-a', 'req-1');
    expect(store.listBackgroundStopsOf('chat-canonical')).toHaveLength(1);
    expect(d.announce).toHaveBeenCalledTimes(1);
  });

  it.each(['none', 'unsupported'] as const)('saves nothing when it answers %s', async (answer) => {
    await expect(recordBackgroundStop(deps(answer), 'chat-a', 'req-1')).resolves.toBe(answer);
    expect(store.listBackgroundStopsOf('chat-canonical')).toEqual([]);
  });

  it('is never read as a message the chat sent, nor as another chat’s stop', async () => {
    await recordBackgroundStop(deps('ended'), 'chat-a', 'req-1');
    expect(store.listSentFrom('chat-canonical')).toEqual([]);
    expect(store.listStopsOf('chat-canonical')).toEqual([]);
  });
});
