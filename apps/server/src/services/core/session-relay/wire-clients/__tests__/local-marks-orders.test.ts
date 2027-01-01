/**
 * A chat renamed again and again, its home taking each rename in any order its outbox allows (step
 * W20 S4a): whatever the order, each new id ends up held to all that its old id is. Thousands of
 * orders, the same ones each run.
 */
import { expect, it } from 'vitest';
import { LocalMarks } from '../local-marks.js';
import type { RenameOwed } from '../outbox/outbox-store.js';

const IDS = ['a', 'b', 'c', 'd', 'e'];

interface Entry extends RenameOwed {
  /** Whether the home has it, and its answer is on its way. */
  landed: boolean;
}

/** What can go wrong in a run: the computer restarts, or its disk cannot be read for a while. */
interface Trouble {
  restarts: boolean;
  unreadable: boolean;
  /** Whether the computer keeps every id under one. */
  oneChat: boolean;
}

/** One order; what is wrong at its end, if anything. */
function play(seed: number, { restarts, unreadable, oneChat }: Trouble): string | undefined {
  let state = seed;
  const chance = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(list: readonly T[]) => list[Math.floor(chance() * list.length)]!;
  const home = new Map(IDS.map((id) => [id, new Set<number>()]));
  let outbox: Entry[] = [];
  let broken = false;
  const put = ({ from, to }: RenameOwed) =>
    void outbox.push({ from, to, outside: false, landed: false });
  const boot = () =>
    new LocalMarks({
      outbox: {
        marksOwed: () => [],
        renamesOwed: () => {
          if (broken) throw new Error('disk is gone');
          return [...outbox];
        },
      },
      turns: { chatRanIn: () => undefined, all: () => [] },
      live: { raiseChat: () => undefined },
      chatKeyOf: (chat) => (oneChat ? 'a' : chat),
      sendRename: put,
      chatMarked: () => undefined,
    });
  let computer = boot();
  let links = new Map<string, RenameOwed>();
  const takeOne = () => {
    // One per new id at a time, and after any older one that gave the chat the id it had.
    const entry = pick(
      outbox.filter(
        (one, at) => !outbox.slice(0, at).some(({ to }) => to === one.to || to === one.from)
      )
    );
    for (const limit of home.get(entry.from)!) home.get(entry.to)!.add(limit);
    if (!entry.landed && chance() < 0.4) {
      entry.landed = true;
      return;
    }
    outbox = outbox.filter((one) => one !== entry);
    computer.answered({
      body: { kind: 'runless_rename', fromChatId: entry.from, toChatId: entry.to },
    });
  };
  for (let turn = 1; turn <= 25; turn += 1) {
    const what = chance();
    if (what < 0.3) {
      const from = pick(IDS);
      const to = pick(IDS.filter((id) => id !== from));
      links.set(`${from}>${to}`, { from, to, outside: false });
      const rename = computer.renamed(from, to);
      if (rename) put(rename);
    } else if (what < 0.55) {
      const id = pick(IDS);
      home.get(id)!.add(turn);
      computer.follow(oneChat ? 'a' : id, false, id);
    } else if (restarts && what < 0.6) {
      // Which ids are one chat is known for a boot: only what waits is still to follow.
      links = new Map(outbox.map((one) => [`${one.from}>${one.to}`, one]));
      computer = boot();
    } else if (unreadable && what < 0.65) broken = !broken;
    else if (outbox.length > 0) takeOne();
    const pairs = new Set(outbox.map(({ from, to }) => `${from}>${to}`));
    if (!unreadable && pairs.size < outbox.length) return 'one rename waits twice';
  }
  broken = false;
  for (let step = 0; outbox.length > 0; step += 1) {
    if (step > 2_000) return 'it never ends';
    takeOne();
  }
  for (const [name, { from, to }] of links) {
    for (const limit of home.get(from)!) if (!home.get(to)!.has(limit)) return `${name} misses one`;
  }
  return IDS.some((id) => computer.renameOwed(id)) ? 'one is still owed' : undefined;
}

it.each<[string, Trouble]>([
  ['in one boot', { restarts: false, unreadable: false, oneChat: false }],
  ['in one boot, as one chat', { restarts: false, unreadable: false, oneChat: true }],
  ['through restarts', { restarts: true, unreadable: false, oneChat: false }],
  ['through restarts, as one chat', { restarts: true, unreadable: false, oneChat: true }],
  ['through restarts and a bad disk', { restarts: true, unreadable: true, oneChat: false }],
  ['through both, as one chat', { restarts: true, unreadable: true, oneChat: true }],
])('each new id has every limit of its old one, %s', (_when, trouble) => {
  const wrong: string[] = [];
  for (let seed = 1; seed <= 4_000; seed += 1) {
    const said = play(seed * 7_919, trouble);
    if (said) wrong.push(`${seed}: ${said}`);
  }
  expect(wrong.slice(0, 3)).toEqual([]);
});
