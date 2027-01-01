/**
 * The one line for a Claude program: who gets the next one. Messages, warm
 * launches and cold turns all stand in it, so one order holds for all three.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WarmSlotBook } from '../../warm-slot-book.js';
import { SlotLine } from '../slot-line.js';

let running: number;
let line: SlotLine;
/** Who got a program, in order. */
let got: string[];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A message asking before its turn starts; it keeps the program it gets. */
function message(
  key: string,
  since: number,
  opts: { person?: boolean; wanted?: () => boolean } = {}
) {
  return line.claim(
    key,
    () => false,
    () => 1,
    {
      since,
      until: Date.now() + 60_000,
      goesFirst: opts.person === true,
      isWanted: opts.wanted ?? (() => true),
      onAnswer: (release) => {
        if (!release) return;
        got.push(key);
        running += 1;
        release();
      },
    }
  );
}

/** A launch or a cold turn asking from inside its turn. */
function launch(key: string, since: number): void {
  void line
    .take({
      key,
      since,
      ceiling: () => 1,
      deadline: Date.now() + 60_000,
      goesFirst: () => false,
      isWanted: () => true,
    })
    .then((granted) => {
      if (granted) got.push(key);
    });
}

/** The running program ends. */
async function end(): Promise<void> {
  running = 0;
  line.wake();
  await settle();
}

beforeEach(() => {
  running = 1;
  got = [];
  line = new SlotLine(new WarmSlotBook(), {
    occupied: () => running,
    isClosing: () => false,
    reclaim: async () => false,
  });
});

describe('the line for a program', () => {
  it('goes by when each message was sent, not by when it asked', async () => {
    launch('newest', 300);
    message('oldest', 100);
    message('middle', 200);
    await settle();
    await end();
    await end();
    await end();
    expect(got).toEqual(['oldest', 'middle', 'newest']);
  });

  it('lets a person go ahead of older agent work', async () => {
    message('agent', 100);
    await settle();
    message('person', 900, { person: true });
    await settle();
    await end();
    expect(got).toEqual(['person']);
  });

  it('counts the longest wait in the line for agent work, and a person’s own', async () => {
    const waits: Record<string, number> = {};
    line = new SlotLine(new WarmSlotBook(), {
      occupied: () => running,
      isClosing: () => false,
      reclaim: async (key, _skipsGrace, waitedMs) => {
        waits[key] = waitedMs;
        return false;
      },
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      launch('waiting', 300);
      await settle();
      vi.setSystemTime(Date.now() + 20_000);
      message('older-but-late', 100);
      message('person', 900, { person: true });
      await settle();
    } finally {
      vi.useRealTimers();
    }
    expect(waits['older-but-late']).toBeGreaterThanOrEqual(20_000);
    expect(waits['person']).toBeLessThan(1_000);
  });

  it('does not let a newer message take a free program past an older one', async () => {
    message('older', 100);
    await settle();
    running = 0;
    expect(message('newer', 200).ready).toBe(false);
    line.wake();
    await settle();
    expect(got).toEqual(['older']);
  });

  it('passes over a chat that no longer wants one, such as a paused or stopped one', async () => {
    let wanted = true;
    message('stopped', 100, { wanted: () => wanted });
    message('next', 200);
    await settle();
    wanted = false;
    await end();
    expect(got).toEqual(['next']);
  });

  it('gives a cancelled claim nothing and holds nobody up', async () => {
    const claim = message('gone', 100);
    message('next', 200);
    await settle();
    if (!claim.ready) claim.cancel();
    await end();
    expect(got).toEqual(['next']);
  });

  it('keeps a claimed program for its chat until the claim is released', async () => {
    running = 0;
    const claim = message('holder', 100);
    if (!claim.ready) throw new Error('a program was free');
    expect(line.isClaimed('holder')).toBe(true);
    expect(message('other', 200).ready).toBe(false);
    claim.release();
    await settle();
    expect(got).toEqual(['other']);
  });

  it('gives nobody a program while it is closed, and serves who asks after', async () => {
    message('waiting', 1);
    launch('launching', 2);
    await settle();
    const reopen = line.close();
    message('late', 3);
    await end();
    reopen();
    await end();
    expect(got).toEqual([]);
    message('after', 4);
    expect(line.isAhead('after')).toBe(true);
    expect(line.isAhead('waiting')).toBe(false);
  });
});
