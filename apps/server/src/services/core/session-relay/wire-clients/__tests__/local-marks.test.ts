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
  sendRename: (rename: RenameOwed) => void = () => undefined,
  renamesOwed: () => RenameOwed[] = () => [],
  chatKeyOf = (chat: string) => chat
) =>
  new LocalMarks({
    outbox: { marksOwed, renamesOwed },
    turns: {
      chatRanIn: (runId) => (runId === 'run-tide' ? 'chat-tide' : undefined),
      all: () => held,
    },
    live: { raiseChat: () => undefined },
    chatKeyOf,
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

const taken = (runId: string, chat: string): HeldTurn => ({
  runId,
  chat,
  openedBy: 'caller',
  state: 'starting',
  spentAsks: new Set(),
});

it('starts a turn of the chat marked that was taken and has no rules yet', () => {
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
  const answer = (from: string, to: string) =>
    here.answered({ body: { kind: 'runless_rename', fromChatId: from, toChatId: to } });
  const took = (from: string, to: string) => {
    here.renamed(from, to);
    answer(from, to);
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
  for (const { from, to } of sent.splice(0)) answer(from, to);
  expect(here.owedFor('chat-flow')).toBe(false);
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

/** A computer, the renames it sent again, and its home's answer to one. */
const renaming = (left: RenameOwed[] = []) => {
  const sent: string[] = [];
  const send = ({ from, to, outside }: RenameOwed) =>
    void sent.push(`${from}>${to}${outside ? '!' : ''}`);
  const here = marks(
    () => [],
    [],
    send,
    () => left
  );
  const answer = (from: string, to: string) =>
    here.answered({ body: { kind: 'runless_rename', fromChatId: from, toChatId: to } });
  return { here, sent, answer, said: () => sent.splice(0) };
};

it('sends a rename again once it is taken when more became true while it waited, one at a time', () => {
  const { here, answer, said } = renaming();
  here.renamed('a', 'b');
  for (let turn = 0; turn < 5; turn += 1) here.follow('a', turn === 2, 'a');
  expect(said()).toEqual([]);
  answer('a', 'b');
  expect(said()).toEqual(['a>b!']);
  expect(here.owedFor('b')).toBe(true);
  answer('a', 'b');
  expect(said()).toEqual([]);
  expect(here.owedFor('b')).toBe(false);
});

it('sends a later rename again after the one it leads on from, whichever is taken first', () => {
  const { here, answer, said } = renaming();
  here.renamed('a', 'b');
  answer('a', 'b');
  here.renamed('b', 'c');
  here.follow('a', false, 'a');
  // The first went again, behind the later one's own first try.
  expect(said()).toEqual(['a>b']);
  here.follow('a', false, 'a');
  answer('b', 'c');
  expect(said()).toEqual(['b>c']);
  answer('a', 'b');
  expect(said()).toEqual(['a>b']);
  answer('b', 'c');
  expect(said()).toEqual(['b>c']);
  answer('a', 'b');
  answer('b', 'c');
  expect(said()).toEqual([]);
});

it.each([
  ['before its home answers one', true],
  ['after', false],
])('sends again what an earlier boot left waiting, read %s', (_when, first) => {
  const left = [
    { from: 'a', to: 'b', outside: false },
    { from: 'b', to: 'c', outside: false },
  ];
  const { here, answer, said } = renaming(left);
  if (first) expect(here.owedFor('b')).toBe(true);
  // The outbox forgets an entry before it tells.
  left.shift();
  answer('a', 'b');
  left.shift();
  answer('b', 'c');
  expect(said()).toEqual(['a>b', 'b>c']);
  answer('a', 'b');
  answer('b', 'c');
  here.follow('a', true);
  expect(said()).toEqual(['a>b!', 'b>c!']);
});

it('holds nothing more for a rename its home took, said again', () => {
  const next = taken('run-ebb', 'b');
  const held: HeldTurn[] = [];
  const here = marks(() => [], held);
  here.renamed('a', 'b');
  here.answered({ body: { kind: 'runless_rename', fromChatId: 'a', toChatId: 'b' } });
  held.push(next);
  here.renamed('a', 'b');
  expect(next.startsMarked).toBeUndefined();
});

it('says a mark not home yet, on the chat by its first id, each time it sends a rename', () => {
  const sent: RenameOwed[] = [];
  const send = (rename: RenameOwed) => void sent.push(rename);
  let owed: string[] = ['run-tide'];
  const here = marks(
    () => owed,
    [],
    send,
    () => [],
    (chat) => (chat === 'later' ? 'chat-tide' : chat)
  );
  expect(here.renamed('later', 'last')).toMatchObject({ outside: true });
  owed = [];
  here.answered({ body: { kind: 'runless_rename', fromChatId: 'later', toChatId: 'last' } });
  owed = ['run-tide'];
  here.follow('chat-tide', false);
  expect(sent).toEqual([{ from: 'later', to: 'last', outside: true }]);
});

it('counts every chat as renamed while the disk cannot be read, and keeps the order once it can', () => {
  const sent: string[] = [];
  let broken = true;
  const here = marks(
    () => [],
    [],
    ({ to, outside }) => void sent.push(`${to}${outside ? '!' : ''}`),
    () => {
      if (broken) throw new Error('disk is gone');
      return [
        { from: 'a', to: 'b', outside: false },
        { from: 'b', to: 'c', outside: false },
      ];
    }
  );
  here.renamed('b', 'c');
  expect(here.owedFor('any')).toBe(true);
  broken = false;
  expect(here.owedFor('any')).toBe(false);
  here.follow('a', true);
  for (const [from, to] of ['ab', 'bc'])
    here.answered({ body: { kind: 'runless_rename', fromChatId: from, toChatId: to } });
  expect(sent).toEqual(['b!', 'c!']);
});

it('never says a mark of some chat’s is this one’s, and sends again once the home has it', () => {
  const sent: RenameOwed[] = [];
  let owed: (string | null)[] = ['run-gone'];
  const here = marks(
    () => owed,
    [],
    (rename) => void sent.push(rename)
  );
  const took = { body: { kind: 'runless_rename', fromChatId: 'a', toChatId: 'b' } };
  expect(here.renamed('a', 'b')).toEqual({ from: 'a', to: 'b', outside: false });
  here.answered(took);
  expect(sent).toEqual([]);
  // Held here all the same: it may be this chat's.
  expect(here.owedFor('b')).toBe(true);
  owed = [];
  here.answered({ body: { kind: 'mark_raised' } });
  expect(sent).toEqual([{ from: 'a', to: 'b', outside: false }]);
  here.answered(took);
  expect([sent.length, here.owedFor('b')]).toEqual([1, false]);
});

it('sends for a turn only what leads on from its own id, and for one no rename names all of it', () => {
  const sent: string[] = [];
  const here = marks(
    () => [],
    [],
    ({ from, to }) => void sent.push(`${from}>${to}`),
    () => [],
    () => 'a'
  );
  for (const [from, to] of ['xy', 'ab'] as const) {
    here.renamed(from!, to!);
    here.answered({ body: { kind: 'runless_rename', fromChatId: from, toChatId: to } });
  }
  here.follow('a', false, 'a');
  expect(sent.splice(0)).toEqual(['a>b']);
  here.answered({ body: { kind: 'runless_rename', fromChatId: 'a', toChatId: 'b' } });
  here.follow('a', false, 'later');
  expect(sent).toEqual(['x>y', 'a>b']);
});

it('holds the new id until the rename went again, when the disk failed as the mark was answered', () => {
  const sent: RenameOwed[] = [];
  let owed = (): (string | null)[] => ['run-gone'];
  const here = marks(
    () => owed(),
    [],
    (rename) => void sent.push(rename)
  );
  here.renamed('a', 'b');
  here.answered({ body: { kind: 'runless_rename', fromChatId: 'a', toChatId: 'b' } });
  owed = () => {
    throw new Error('disk is gone');
  };
  here.answered({ body: { kind: 'mark_raised' } });
  owed = () => [];
  expect([sent.length, here.owedFor('b'), here.owedFor('c')]).toEqual([0, true, false]);
  here.follow('b', false, 'b');
  expect(sent).toEqual([{ from: 'a', to: 'b', outside: false }]);
});
