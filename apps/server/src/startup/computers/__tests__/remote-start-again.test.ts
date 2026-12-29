/**
 * @vitest-environment node
 *
 * When the home sends a start again (spec `space-computer-contract` §5.2
 * item 6; step W20 S2), between the home startup composes and a computer over
 * the wire. One that cannot save a run's start (the real turn taker) runs
 * nothing and lets the run go, so the home sends it again, each time later,
 * and gives up once with the words back. A message sent during a turn waits
 * for that turn, however long.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getRunRecord } from '../../../services/runs/index.js';
import { chatRunsOf } from '../../../services/runs/run-view.js';
import { EFFECT_MAX_ATTEMPTS } from '../../../services/runs/effects/worker.js';
import { remoteQueueFor } from '../../../services/session/remote-queue/remote-queue-seat.js';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

const MINUTE = 60_000;

// A case steps through many minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

const taker = (box: LinkedBox) => box.turns.real!;
const counted = (runId: string) => home.run(runId).endingDetail.unsavedStarts?.count;
const rows = (chat: string) => remoteQueueFor(chat)?.list(chat) ?? [];

describe('a start its computer cannot save', () => {
  it('is given up once while the disk stays full, and its words come back as one draft', async () => {
    const { a, agentId } = await home.twoComputers(true);
    taker(a).diskFull = true;
    const { runId, chat } = home.say(agentId, 'Water the plants.');
    await home.until(() => home.run(runId).status === 'cancelled', 60 * MINUTE);
    expect(taker(a).tried).toEqual(Array(EFFECT_MAX_ATTEMPTS).fill(runId));
    expect(home.run(runId).endingDetail.cancelledBecause).toBe('start_failed');
    const draft = {
      id: runId,
      content: 'Water the plants.',
      restored: true,
      restoredFrom: { why: 'start_failed', computerName: 'Garage box' },
    };
    expect(rows(chat)).toEqual([expect.objectContaining(draft)]);
    // The draft's line is the one notice: the run is not shown.
    const { store, effects } = getRunRecord()!;
    expect(chatRunsOf(store, effects, chat)).toEqual([]);

    // Room again: it is never sent by itself.
    taker(a).diskFull = false;
    await home.pass(15 * MINUTE);
    expect(taker(a).tried).toHaveLength(EFFECT_MAX_ATTEMPTS);
    expect(taker(a).ran).toEqual([]);
    expect(rows(chat)).toHaveLength(1);
  });

  it('runs its turn exactly once when there is room again partway', async () => {
    const { a, agentId } = await home.twoComputers(true);
    taker(a).diskFull = true;
    const { runId, chat } = home.say(agentId, 'Sweep the floor.');
    await home.until(() => counted(runId) === 3, 5 * MINUTE);
    taker(a).diskFull = false;
    await home.until(() => home.run(runId).endedAt !== null, 5 * MINUTE);
    expect(home.run(runId).ending).toBe('completed');
    await home.pass(15 * MINUTE);
    expect(taker(a).ran).toEqual([runId]);
    expect(taker(a).tried).toHaveLength(4);
    expect(rows(chat)).toEqual([]);
  });

  it('uses up no try while its computer is away, and is not sent early when it is back', async () => {
    const { a, agentId } = await home.twoComputers(true);
    taker(a).diskFull = true;
    const { runId } = home.say(agentId, 'Oil the hinges.');
    await home.until(() => counted(runId) === 4, 5 * MINUTE);
    // Its next try is two minutes off: back within seconds, it still waits them out.
    a.cut();
    await home.pass(5_000);
    a.back();
    await home.until(() => a.connected, MINUTE);
    await home.pass(10_000);
    expect(taker(a).tried).toHaveLength(4);
    a.cut();
    await home.pass(30 * MINUTE);
    expect([counted(runId), home.run(runId).status]).toEqual([4, 'queued']);
    taker(a).diskFull = false;
    a.back();
    await home.until(() => taker(a).ran.length > 0, 5 * MINUTE);
    expect(taker(a).tried).toHaveLength(5);
  });
});

describe('a message sent while its chat has a turn on the other computer', () => {
  it('waits out a long turn, then goes as soon as that ends', async () => {
    const { a, agentId } = await home.twoComputers();
    const first = home.say(agentId, 'Paint the shed.');
    await home.begin(a, first);
    const second = home.say(agentId, 'Then the fence.', first.chat);
    await home.until(() => home.run(second.runId).waitReason === 'chat_busy', MINUTE);
    await home.pass(45 * MINUTE);
    expect(a.ran(second.runId)).toBe(false);
    const { runId } = first;
    await home.answer(a.fact({ kind: 'ended', runId, ending: 'completed' }));
    await home.until(() => a.ran(second.runId), 5_000);
  });
});
