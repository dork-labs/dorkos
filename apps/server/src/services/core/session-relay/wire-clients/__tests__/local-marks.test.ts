/**
 * Which chats start marked while a mark this computer raised waits for its
 * home (step W20 S4). That the mark holds, and what a failed save does, is
 * proved on the real entry (`__tests__/computer-entry-turns.test.ts`).
 *
 * @vitest-environment node
 */
import { expect, it } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { LocalMarks } from '../local-marks.js';

/** The marks of a computer that knows which chat one run ran in. */
const marks = (marksOwed: () => (string | null)[]) =>
  new LocalMarks({
    outbox: { marksOwed },
    turns: { chatRanIn: (runId) => (runId === 'run-tide' ? 'chat-tide' : undefined) },
    live: { raiseChat: () => undefined },
    chatMarked: () => undefined,
  });

it.each<[string, () => (string | null)[], boolean, boolean]>([
  ['none waits', () => [], false, false],
  ['one waits for the chat', () => ['run-tide'], true, false],
  ['an earlier boot left one, whose chat nobody knows now', () => ['run-gone'], true, true],
  ['one names no run', () => [null], true, true],
  [
    'the outbox cannot be read',
    () => {
      throw new Error('disk is gone');
    },
    true,
    true,
  ],
])('when %s', (_when, owed, chat, another) => {
  expect(marks(owed).owedFor('chat-tide')).toBe(chat);
  expect(marks(owed).owedFor('chat-other')).toBe(another);
});

it('refuses a mark on a run it cannot hold to it', () => {
  const record = { kind: 'mark_raised', runId: 'run-gone', raised: { mark: 'outsider' } };
  expect(() => marks(() => []).saved(record as unknown as ComputerRecord)).toThrow();
});
