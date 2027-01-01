/** Whether a runtime on this Mac has a chat: asked first, answered on the next ask. */
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { LOOKUPS_AT_ONCE, nativeChats } from '../native-chats.js';

afterEach(() => void vi.useRealTimers());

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

it('cannot say after a lookup that failed', async () => {
  const chat = nativeChats(() => [{ findSession: () => Promise.reject(new Error('unreadable')) }]);
  chat('chat-new');
  await settle();
  expect(chat('chat-new')).toBe('unreadable');
});

it('cannot say after a lookup that never ends, and looks a few up at once', async () => {
  vi.useFakeTimers();
  const findSession = vi.fn(() => new Promise<never>(() => undefined));
  const chat = nativeChats(() => [{ findSession }]);
  for (let n = 0; n <= LOOKUPS_AT_ONCE; n += 1) expect(chat(`chat-${n}`)).toBe('asking');
  await vi.advanceTimersByTimeAsync(29_000);
  expect(findSession).toHaveBeenCalledTimes(LOOKUPS_AT_ONCE);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(chat('chat-0')).toBe('unreadable');
  chat(`chat-${LOOKUPS_AT_ONCE}`);
  expect(findSession).toHaveBeenCalledTimes(LOOKUPS_AT_ONCE + 1);
});

it('remembers a thousand, and not one dropped before its answer came', async () => {
  let answer!: (found: null) => void;
  const findSession = vi.fn((id: string) =>
    id === 'chat-slow' ? new Promise<null>((done) => (answer = done)) : Promise.resolve(null)
  );
  const chat = nativeChats(() => [{ findSession }]);
  chat('chat-slow');
  for (let n = 0; n < 1_000; n += 1) {
    chat(`chat-${n}`);
    await Promise.resolve();
    if (n % 7 === 0) await settle();
  }
  answer(null);
  await settle();
  expect(chat('chat-slow')).toBe('asking');
});
