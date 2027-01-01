/**
 * The wake for work a restart stopped (K13), when the chat's agent has moved
 * to another computer (spec `space-computer-contract` §9; step W20): the chat
 * takes no turn, the person gets one card, and the record of the lost work
 * goes only once a turn began or that card is saved. The same card rule ends
 * a wake whose tries ran out: one card, and nothing starts after it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, notifications, turnEffects } from '@dorkos/db';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { dispatchMessage } from '../../session/message-dispatcher.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { getOrCreateProjector } from '../../session/session-state-projector.js';
import { CUT_SHORT_WAKE_MESSAGE } from '../../session/runtime-turns/wake-cut-short-work.js';
import { RUNS } from '../../../config/constants.js';
import type { RemoteStartDeps } from '../effects/handlers/start-remote.js';
import type { LostWorkRecord } from '../recovery/lost-work.js';
import { WAKE_NOT_DELIVERED_ENTRIES } from '../effects/wake-not-delivered.js';
import {
  AGENT,
  boot,
  h,
  kill,
  pass,
  settle,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

const AWAY = { hostId: 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01', computerId: 'c1', moving: false };

/** Where the agent is now; `null` is this computer. */
let place: typeof AWAY | null;
/** Whether reading where the agent is fails. */
let unreadable: boolean;
/** The records the boot reads, less each one let go. */
let ledger: LostWorkRecord[];

const remote = {
  placementOf: () => {
    if (unreadable) throw new Error('no computers');
    return place;
  },
  bindingOf: () => undefined,
  boundHere: () => true,
  computerOfHost: () => null,
  agentOfChat: () => AGENT.id,
} as unknown as RemoteStartDeps;

const record = (since = h.now - 60_000): LostWorkRecord => ({
  key: `proc-${since}`,
  sessionId: h.sessionId,
  cwd: AGENT.home,
  since,
  runtime: h.inner.type,
});

/** The next process, which reads what the ledger still holds. */
function bootAgain(records = ledger) {
  ledger = [...records];
  boot(
    {
      lostWork: records,
      release: (gone) => {
        ledger = ledger.filter((kept) => kept !== gone);
      },
      drivenElsewhere: () => new Set(),
    },
    { remote }
  );
}

const wakes = () => h.answered.filter((words) => words === CUT_SHORT_WAKE_MESSAGE);
/** Every card about this chat's work, by its kind. */
const told = () =>
  h.db
    .select()
    .from(turnEffects)
    .where(eq(turnEffects.kind, 'notify_person'))
    .all()
    .map((row) => JSON.parse(row.payloadJson) as Record<string, unknown>)
    .filter((card) => card.notice !== 'turn_finished');
/** The cards that reached the person's inbox. */
const inbox = () =>
  h.db.select().from(notifications).where(eq(notifications.kind, 'wake.expired')).all();
const cards = () => told().filter((card) => card.notice === 'chat_left_behind');
const GIVEN_UP = expect.objectContaining({ notice: 'lost_work_given_up' });
const wakeEffect = () =>
  h.db.select().from(turnEffects).where(eq(turnEffects.kind, 'lost_work_wake')).get();
/** Let time pass, and give the worker its turn. */
async function after(ms: number) {
  h.now += ms;
  await pass();
}

beforeEach(async () => {
  await setUpHarness();
  h.declares.wakesForLostBackgroundWork = true;
  h.inner.hasSession.mockReturnValue(true);
  [place, unreadable] = [AWAY, false];
});
afterEach(async () => {
  await vi.waitFor(() => expect(h.inner.isTurnOpen(h.sessionId)).toBe(false));
  await tearDownHarness();
});

describe('a chat whose agent moved away', () => {
  it('gets one card and no turn, and restarts add no other', async () => {
    const found = record();
    bootAgain([found]);
    await pass();
    expect(cards()).toEqual([
      expect.objectContaining({ sessionId: h.sessionId, what: 'background', where: 'home' }),
    ]);
    expect(ledger).toEqual([]);

    // A boot that died before it let the record go, then more work lost in the same stay.
    for (const again of [found, record(h.now - 1)]) {
      kill();
      bootAgain([again]);
      await pass();
      expect(ledger).toEqual([]);
    }
    expect(cards()).toHaveLength(1);
    expect(inbox()).toHaveLength(1);
    expect(wakes()).toEqual([]);
  });

  it('keeps the record while the card can’t be saved', async () => {
    bootAgain([record()]);
    const { effects } = h.record!;
    const insert = effects.insert.bind(effects);
    const broken = vi.spyOn(effects, 'insert').mockImplementation((effect) => {
      if (effect.kind === 'notify_person') throw new Error('disk full');
      return insert(effect);
    });
    await pass();
    expect([cards().length, ledger.length, wakeEffect()?.state]).toEqual([0, 1, 'pending']);

    broken.mockRestore();
    await after(2_000);
    expect([cards().length, ledger.length]).toEqual([1, 0]);
  });
});

describe('a chat whose agent is being moved', () => {
  beforeEach(() => {
    place = { ...AWAY, moving: true };
  });

  it.each([
    ['is woken when the agent comes back', null, 1, 0],
    ['gets its card when the agent is gone', AWAY, 0, 1],
  ])('waits, then %s', async (_what, then, woken, told) => {
    bootAgain([record()]);
    await pass();
    expect([wakes().length, cards().length, ledger.length]).toEqual([0, 0, 1]);

    place = then;
    await after(31_000);
    await after(1_001);
    expect([wakes().length, cards().length, ledger.length]).toEqual([woken, told, 0]);
  });

  it('gives up with one card when the move outlasts the hour', async () => {
    const found = record();
    bootAgain([found]);
    await pass();
    await after(RUNS.RESTART_FOLLOW_UP_MS + 1);
    expect([told(), inbox().length, ledger]).toEqual([[GIVEN_UP], 1, []]);

    // A boot that died before it let the record go: the card was the last word.
    kill();
    place = null;
    bootAgain([found]);
    await pass();
    expect([wakes(), told(), ledger]).toEqual([[], [GIVEN_UP], []]);
  });
});

it('starts no turn when the agent leaves between the check and the start', async () => {
  place = null;
  // The last thing asked before the write that starts the turn.
  h.inner.acquireLock.mockImplementation(() => {
    place = AWAY;
    return true;
  });
  bootAgain([record()]);
  await pass();
  expect([wakes().length, cards().length, ledger.length]).toEqual([0, 0, 1]);

  await after(1_001);
  await after(1_001);
  expect([wakes().length, cards().length, ledger.length]).toEqual([0, 1, 0]);
});

it('starts nothing and keeps the record while where the agent is can’t be read', async () => {
  unreadable = true;
  bootAgain([record()]);
  await pass();
  expect([wakes().length, cards().length, ledger.length]).toEqual([0, 0, 1]);
  expect(wakeEffect()).toMatchObject({
    state: 'pending',
    outcome: expect.stringContaining('no computers'),
  });

  [unreadable, place] = [false, null];
  await after(1_001);
  await after(1_001);
  expect([wakes().length, cards().length, ledger.length]).toEqual([1, 0, 0]);
});

it('keeps the record when the wake is taken but its turn never begins, and tries again', async () => {
  place = null;
  bootAgain([record()]);
  const { store } = h.record!;
  const move = store.move.bind(store);
  const broken = vi.spyOn(store, 'move').mockImplementation((run, to, ...rest) => {
    if (to === 'started') throw new Error('disk full');
    return move(run, to, ...rest);
  });
  // Longer waits each time, so a start that can't be saved is not tried every second.
  for (const ms of [0, 1_001, 1_001, 1_001]) await after(ms);
  const tries = () => store.listForChat(h.sessionId).length;
  expect([wakes().length, ledger.length, tries()]).toEqual([0, 1, 2]);

  broken.mockRestore();
  await after(5_001);
  await after(5_001);
  expect([wakes().length, cards().length, ledger.length, tries()]).toEqual([1, 0, 0, 3]);
});

it('gives up with one card after its last failed try, and no later boot tries again', async () => {
  unreadable = true;
  const found = record();
  bootAgain([found]);
  for (const ms of [0, 1_001, 5_001, 30_001, 120_001, 600_001, 600_001]) await after(ms);
  expect([told(), ledger.length]).toEqual([[], 1]);
  await after(600_001);
  expect([told(), ledger]).toEqual([[GIVEN_UP], []]);
  // The worker says it dropped an effect; nothing else complained.
  expect(h.errors.mock.calls.splice(0)).toHaveLength(1);

  kill();
  [unreadable, place] = [false, null];
  bootAgain([found]);
  await pass();
  expect([wakes(), told(), ledger]).toEqual([[], [GIVEN_UP], []]);
});

it('tells the person once about work already a day old at a restart, and wakes nobody', async () => {
  place = null;
  const old = record(h.now - RUNS.RESTART_AGE_BOUND_MS - 1);
  for (let boots = 0; boots < 2; boots += 1) {
    bootAgain([old]);
    await pass();
    expect([wakes(), told(), ledger]).toEqual([[], [GIVEN_UP], []]);
    kill();
  }
});

describe('a wake that ran out of time and begins late', () => {
  /** A wake stuck before its run is made, past the worker's wait for it; call what it returns to let it begin. */
  async function stuckWake(): Promise<() => Promise<void>> {
    place = null;
    let begin!: () => void;
    const held = new Promise<void>((resolve) => {
      begin = resolve;
    });
    h.inner.hasSession.mockReturnValue(false);
    h.inner.getSession.mockImplementationOnce(async () => {
      await held;
      return { id: h.sessionId } as never;
    });
    bootAgain([record()]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const taken = h.record!.worker.runOnce();
      await vi.advanceTimersByTimeAsync(30_001);
      await taken;
    } finally {
      vi.useRealTimers();
    }
    h.inner.hasSession.mockReturnValue(true);
    expect([wakes().length, wakeEffect()?.state]).toEqual([0, 'pending']);
    return async () => {
      begin();
      await settle();
    };
  }

  it('starts no second turn once the next try ran', async () => {
    const begin = await stuckWake();
    await after(1_001);
    await vi.waitFor(() => expect(wakes()).toHaveLength(1));
    await vi.waitFor(() => expect(h.inner.isTurnOpen(h.sessionId)).toBe(false));

    await begin();
    await after(1_001);
    expect([wakes().length, told(), ledger]).toEqual([1, [], []]);
    expect(h.record!.store.listForChat(h.sessionId)).toHaveLength(1);
    // Its run was refused, for its key is the other try's, and that is logged.
    expect(h.errors.mock.calls.splice(0)).toHaveLength(1);
  });

  it('starts no turn after the card', async () => {
    const begin = await stuckWake();
    await after(RUNS.RESTART_FOLLOW_UP_MS + 1);
    expect([told(), ledger]).toEqual([[GIVEN_UP], []]);

    await begin();
    await pass();
    expect([wakes(), told()]).toEqual([[], [GIVEN_UP]]);
  });
});

describe('a turn with a key whose run can’t be saved', () => {
  /** Every run made under a key fails to save, until what this returns is called. */
  function diskFull(): () => void {
    const { store } = h.record!;
    const create = store.create.bind(store);
    const broken = vi.spyOn(store, 'create').mockImplementation((input, ...rest) => {
      if (input.startKey !== undefined) throw new Error('disk full');
      return create(input, ...rest);
    });
    return () => broken.mockRestore();
  }
  beforeEach(() => {
    place = null;
  });

  it('is a failed try for a wake: the record stays, and the next try wakes the chat', async () => {
    bootAgain([record()]);
    const mend = diskFull();
    await pass();
    expect([wakes(), told(), ledger.length]).toEqual([[], [], 1]);
    expect(wakeEffect()).toMatchObject({
      state: 'pending',
      outcome: expect.stringContaining('"failures":1'),
    });
    expect(h.errors.mock.calls.splice(0)).toHaveLength(1);

    mend();
    await after(1_001);
    await after(1_001);
    expect([wakes().length, told(), ledger]).toEqual([1, [], []]);
  });

  it('leaves no row in line, tells its sender, and lets the next message run', async () => {
    boot();
    const mend = diskFull();
    const send = (content: string, startKey?: string) =>
      dispatchMessage({
        origin: { kind: 'interactive' },
        sessionId: h.sessionId,
        clientId: 'person-window',
        content,
        projector: getOrCreateProjector(h.sessionId, AGENT.home),
        runtime: runtimeRegistry.get(h.inner.type),
        cwd: AGENT.home,
        whenBusy: 'queue',
        ...(startKey !== undefined ? { startKey } : {}),
      });
    await expect(send('first', 'demo:one')).rejects.toThrow('needs its own run');
    expect(getMessageQueueStore()!.list(h.sessionId)).toEqual([]);
    expect(h.errors.mock.calls.splice(0)).toHaveLength(1);

    await send('second');
    await vi.waitFor(() => expect(h.answered).toEqual(['second']));
    mend();
  });
});

it('says what became of work that was given up', () => {
  const card = WAKE_NOT_DELIVERED_ENTRIES['wake.expired'];
  const payload = { sessionId: 'chat', sessionLabel: 'workshop', work: 'lost-work:chat:1' };
  expect(card.title(payload)).toBe('workshop couldn’t carry on');
  expect(card.body!(payload)).toBe(
    'A restart stopped its background work. To carry on, send the chat a message.'
  );
});
