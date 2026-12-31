/**
 * The two registry consumers of the quiet predicate (spec
 * `warm-process-lifecycle` D1, slice 2 — T4 and T7).
 *
 * Both used to measure the wrong thing. The idle timer measured the gap since
 * the last TURN WINDOW closed, so a warm process talking at length with no
 * window around it was reaped mid-sentence at five minutes; the warm-ceiling
 * reclaim asked `reap`, which counted background subagents and nothing else, so
 * a process pinned by a Workflow was handed to the next session that wanted a
 * slot (DOR-2064, DOR-2065).
 *
 * In its own file rather than appended to `session-pump-registry.test.ts`
 * because every case here drives the fake clock and the async reap together,
 * which the suite next door deliberately does not.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  SessionPumpRegistry,
  shutdownSessionPumps,
  type AcquirePumpOptions,
} from '../session-pump-registry.js';
import { PumpRefusedError } from '../session-pump.js';
import { PersistentDispatch } from '../persistent-dispatch.js';
import {
  assistantMessage,
  backgroundTasksMessage,
  FakeQuery,
  initMessage,
  resultMessage,
  taskNotificationMessage,
  type BackgroundTaskType,
} from './fake-pump-query.js';

vi.mock('../../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** The idle window these tests measure against. */
const IDLE_MS = 5 * 60 * 1000;

/** The ceiling these tests fill. */
const CEILING = 12;

/** This suite invents its own ids, so every one is already its own key. */
const identity = (sessionId: string): string => sessionId;

/** Acquire options whose launcher hands back a query that inits on demand. */
function launchOpts(
  queries: Map<string, FakeQuery>,
  sessionId: string,
  overrides: Partial<AcquirePumpOptions> = {}
): AcquirePumpOptions {
  return {
    maxWarmSessions: CEILING,
    warmIdleMs: IDLE_MS,
    slotWaitMs: 0,
    launch: () => {
      const query = new FakeQuery();
      queries.set(sessionId, query);
      queueMicrotask(() => query.emit(initMessage()));
      return query;
    },
    drainGraceMs: 20,
    ...overrides,
  };
}

/** Warm `sessionId` and leave one live background task of `type` on it. */
async function warmHolding(
  registry: SessionPumpRegistry,
  queries: Map<string, FakeQuery>,
  sessionId: string,
  type: BackgroundTaskType
): Promise<void> {
  const pump = registry.acquire(sessionId, launchOpts(queries, sessionId));
  await pump.warm();
  queries.get(sessionId)!.emit(backgroundTasksMessage([{ id: `${sessionId}-task`, type }]));
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000);
  vi.clearAllMocks();
});

afterEach(async () => {
  // Real timers FIRST: the teardown below waits out each pump's drain grace,
  // and a fake clock nobody is advancing any more would hang the hook.
  vi.useRealTimers();
  await shutdownSessionPumps();
});

// T4. A process producing frames is in use, whether or not DorkOS opened a turn
// to catch them in.
describe('the idle timer counts what the process says, not only what DorkOS asked', () => {
  it('measures the window again from a frame that arrived with no turn open', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    const pump = registry.acquire('s1', launchOpts(queries, 's1'));
    await pump.warm();

    // A frame one second before the window would have elapsed.
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1_000);
    queries.get('s1')!.emit(assistantMessage());
    await vi.advanceTimersByTimeAsync(1_000);

    // The old timer reaped here, because nothing it read had changed.
    expect(registry.warmth('s1')).toBe('warm');

    // And the re-armed window is measured from that frame, not from scratch.
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(registry.warmth('s1')).toBe('cold');
  });

  it('still reaps a process that produced nothing in its window', async () => {
    // The exemption did not widen into a general reprieve: with no frames, the
    // timer behaves exactly as it always did.
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    const pump = registry.acquire('s1', launchOpts(queries, 's1'));
    await pump.warm();

    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(registry.warmth('s1')).toBe('cold');
    // Let the reaped process finish closing on this clock: shutdown waits for a
    // close still under way (DOR-3012), and its timer lives here.
    await vi.advanceTimersByTimeAsync(100);
  });
});

// DOR-2065, as it happened on 2026-10-05: a builder started a PR watcher in the
// background, ended its turn, and five minutes later the idle timer retired the
// process and the watcher with it. The chat never woke.
describe('the idle timer leaves a process with a background shell running', () => {
  it('keeps the process warm past the idle window while the shell runs', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    await warmHolding(registry, queries, 's1', 'local_bash');

    await vi.advanceTimersByTimeAsync(IDLE_MS * 3);
    expect(registry.warmth('s1')).toBe('warm');

    // The shell finishes: the level frame drops it, and the process is
    // measured as idle from there, as any other quiet process is.
    queries.get('s1')!.emit(backgroundTasksMessage([]));
    await vi.advanceTimersByTimeAsync(IDLE_MS * 2);
    expect(registry.warmth('s1')).toBe('cold');
  });
});

// DOR-5490. What the queue asks before it launches a person's message: a
// report's segment that has opened and not spoken yet is on its way.
describe('isSegmentPending holds the queue for a report not yet spoken', () => {
  /** Warm `sessionId` and hand its process `frames`. */
  async function warmWith(
    registry: SessionPumpRegistry,
    queries: Map<string, FakeQuery>,
    sessionId: string,
    frames: ReturnType<typeof initMessage>[]
  ): Promise<void> {
    await registry.acquire(sessionId, launchOpts(queries, sessionId)).warm();
    for (const frame of frames) queries.get(sessionId)!.emit(frame);
    await vi.advanceTimersByTimeAsync(0);
  }

  it('is true from the segment opening until its first word', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    const dispatch = new PersistentDispatch(registry, identity);
    await warmWith(registry, queries, 's1', [
      resultMessage(),
      taskNotificationMessage('t-1'),
      initMessage(),
    ]);
    expect(dispatch.isSegmentPending('s1')).toBe(true);

    queries.get('s1')!.emit(assistantMessage());
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch.isSegmentPending('s1')).toBe(false);
  });

  it('is true while a second helper still runs, which outranks it as the reason', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    const dispatch = new PersistentDispatch(registry, identity);
    await warmWith(registry, queries, 's1', [
      backgroundTasksMessage([
        { id: 'helper-a', type: 'local_agent' },
        { id: 'helper-b', type: 'local_agent' },
      ]),
      resultMessage(),
      backgroundTasksMessage([{ id: 'helper-b', type: 'local_agent' }]),
      taskNotificationMessage('helper-a'),
      initMessage(),
    ]);
    expect(registry.peek('s1')!.quietness()).toMatchObject({ because: 'background-work' });
    expect(dispatch.isSegmentPending('s1')).toBe(true);
  });
});

// T7. Warmth is a cache and LRU is what a cache does — but only over processes
// that are genuinely reclaimable, and a process holding work is not one.
describe('the warm ceiling reclaims only processes that are not working', () => {
  it('refuses a thirteenth session when twelve are pinned by background work', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    for (let i = 0; i < CEILING; i += 1) {
      // A Workflow, not a subagent: the old rule counted `local_agent` alone, so
      // all twelve of these were reclaimable and the thirteenth sailed through.
      await warmHolding(registry, queries, `held-${i}`, 'local_workflow');
    }

    const latecomer = registry.acquire('late', launchOpts(queries, 'late'));
    await expect(latecomer.warm()).rejects.toThrow(PumpRefusedError);
    // Refused at the slot, before any process was booted, so the pump never
    // left COLD — there is nothing to report as crashed.
    expect(registry.warmth('late')).toBe('cold');
    for (let i = 0; i < CEILING; i += 1) {
      expect(registry.warmth(`held-${i}`)).toBe('warm');
    }
  });

  it('reclaims a process held only by a background shell, as a last resort', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    for (let i = 0; i < CEILING; i += 1) {
      await warmHolding(registry, queries, `shell-${i}`, 'local_bash');
    }

    // A shell can run forever (a dev server, a `tail -f`), so twelve of them
    // must not lock every other chat out. The least recently used one goes;
    // the CLI's own "stopped" notice reaches its agent on its next turn.
    const latecomer = registry.acquire('late', launchOpts(queries, 'late'));
    // The reclaimed process gets its drain grace window on the fake clock.
    const warming = latecomer.warm();
    await vi.advanceTimersByTimeAsync(1_000);
    await warming;
    expect(registry.warmth('late')).toBe('warm');
    expect(registry.warmth('shell-0')).toBe('cold');
    for (let i = 1; i < CEILING; i += 1) {
      expect(registry.warmth(`shell-${i}`)).toBe('warm');
    }
  });

  it('passes over a process whose report segment has opened, though it is the oldest (DOR-5490)', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    const opts = (id: string) => launchOpts(queries, id, { maxWarmSessions: 2 });
    await registry.acquire('reporting', opts('reporting')).warm();
    // A helper finished; the CLI opened the segment for its report and is
    // waiting on the model's first token.
    for (const frame of [resultMessage(), taskNotificationMessage('t-1'), initMessage()]) {
      queries.get('reporting')!.emit(frame);
    }
    await vi.advanceTimersByTimeAsync(0);
    await registry.acquire('idle', opts('idle')).warm();

    const warming = registry.acquire('late', opts('late')).warm();
    await vi.advanceTimersByTimeAsync(1_000);
    await warming;
    expect(registry.warmth('late')).toBe('warm');
    expect(registry.warmth('idle')).toBe('cold');
    expect(registry.warmth('reporting')).toBe('warm');
  });

  it('never reclaims a process a helper or Workflow holds, even when it is the oldest', async () => {
    const queries = new Map<string, FakeQuery>();
    const registry = new SessionPumpRegistry(identity);
    await warmHolding(registry, queries, 'agent-0', 'local_agent');
    await warmHolding(registry, queries, 'workflow-1', 'local_workflow');
    for (let i = 2; i < CEILING - 1; i += 1) {
      await warmHolding(registry, queries, `workflow-${i}`, 'local_workflow');
    }
    await warmHolding(registry, queries, 'shell-last', 'local_bash');

    const latecomer = registry.acquire('late', launchOpts(queries, 'late'));
    // The reclaimed process gets its drain grace window on the fake clock.
    const warming = latecomer.warm();
    await vi.advanceTimersByTimeAsync(1_000);
    await warming;
    expect(registry.warmth('late')).toBe('warm');
    expect(registry.warmth('shell-last')).toBe('cold');
    expect(registry.warmth('agent-0')).toBe('warm');
    for (let i = 1; i < CEILING - 1; i += 1) {
      expect(registry.warmth(`workflow-${i}`)).toBe('warm');
    }
  });
});
