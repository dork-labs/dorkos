/**
 * Which chats start marked while a mark this computer raised waits for its
 * home (step W20 S4). That the mark holds, and what a failed save does, is
 * proved on the real entry (`__tests__/computer-entry-turns.test.ts`).
 *
 * @vitest-environment node
 */
import { expect, it } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { HeldTurn } from '../held-turns.js';
import { LocalMarks } from '../local-marks.js';
import type { RenameOwed } from '../outbox/outbox-store.js';

/** The marks of a computer that knows which chat one run ran in. */
const marks = (
  marksOwed: () => (string | null)[],
  held: HeldTurn[] = [],
  sendRename: (rename: RenameOwed) => void = () => undefined
) =>
  new LocalMarks({
    outbox: { marksOwed, renamesOwed: () => [] },
    turns: {
      chatRanIn: (runId) => (runId === 'run-tide' ? 'chat-tide' : undefined),
      all: () => held,
    },
    live: { raiseChat: () => undefined },
    chatKeyOf: (chat) => chat,
    sendRename,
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

it('starts a turn of the chat marked that was taken and has no rules yet', () => {
  const taken = (runId: string, chat: string): HeldTurn => ({
    runId,
    chat,
    openedBy: 'caller',
    state: 'starting',
    spentAsks: new Set(),
  });
  const next = taken('run-ebb', 'chat-tide');
  const other = taken('run-dune', 'chat-other');
  const record = { kind: 'mark_raised', runId: 'run-tide', raised: { mark: 'outsider' } };
  marks(() => [], [next, other]).saved(record as unknown as ComputerRecord);
  expect([next.startsMarked, other.startsMarked]).toEqual([true, undefined]);
});

it('refuses a mark on a run it cannot hold to it', () => {
  const record = { kind: 'mark_raised', runId: 'run-gone', raised: { mark: 'outsider' } };
  expect(() => marks(() => []).saved(record as unknown as ComputerRecord)).toThrow();
});

it('sends each rename its home took again, in order, once more is true of the older id', () => {
  const sent: RenameOwed[] = [];
  const here = marks(
    () => [],
    [],
    (rename) => sent.push(rename)
  );
  const took = (from: string, to: string) => {
    here.renamed(from, to);
    here.answered({ body: { kind: 'runless_rename', fromChatId: from, toChatId: to } });
  };
  took('chat-tide', 'chat-ebb');
  took('chat-ebb', 'chat-flow');
  took('chat-other', 'chat-dune');
  expect(here.owedFor('chat-ebb')).toBe(false);
  // Taken already, so the same rename says nothing new and holds nothing.
  expect(here.renamed('chat-tide', 'chat-ebb')).toBeUndefined();
  expect(here.owedFor('chat-ebb')).toBe(false);

  here.follow('chat-tide', false);
  expect(sent).toEqual([
    { from: 'chat-tide', to: 'chat-ebb', outside: false },
    { from: 'chat-ebb', to: 'chat-flow', outside: false },
  ]);
  expect(here.owedFor('chat-flow')).toBe(true);
  sent.length = 0;
  // The home has the limits of the id a turn runs under, and a later id gives an older one none.
  here.follow('chat-ebb', true, 'chat-flow');
  expect(sent).toEqual([]);
  const record = { kind: 'mark_raised', runId: 'run-tide', raised: { mark: 'outsider' } };
  here.saved(record as unknown as ComputerRecord);
  expect(sent.map(({ to, outside }) => [to, outside])).toEqual([
    ['chat-ebb', true],
    ['chat-flow', true],
  ]);
});
