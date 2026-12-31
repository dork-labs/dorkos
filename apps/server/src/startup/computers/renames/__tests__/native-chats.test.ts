/** Whether a runtime on this Mac has a chat: asked first, answered on the next ask. */
import { expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { nativeChats } from '../native-chats.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

it('asks once, then answers for a minute', async () => {
  let clock = 0;
  const findSession = vi.fn(async (id: string) => (id === 'chat-cli' ? ({ id } as never) : null));
  const chat = nativeChats(
    () => [{}, { findSession }] as Pick<AgentRuntime, 'findSession'>[],
    () => clock
  );
  expect([chat('chat-cli'), chat('chat-new'), chat('chat-new')]).toEqual(Array(3).fill('asking'));
  await settle();
  expect([chat('chat-cli'), chat('chat-new')]).toEqual(['here', 'none']);
  expect(findSession).toHaveBeenCalledTimes(2);
  clock = 60_000;
  expect(chat('chat-new')).toBe('asking');
});

it('never says none after a lookup that failed', async () => {
  const chat = nativeChats(() => [{ findSession: () => Promise.reject(new Error('unreadable')) }]);
  chat('chat-new');
  await settle();
  expect(chat('chat-new')).toBe('asking');
});
