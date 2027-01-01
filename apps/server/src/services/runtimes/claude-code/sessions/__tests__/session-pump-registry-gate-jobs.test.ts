/**
 * A chat whose background job waits or runs in the load gate keeps its program
 * when another chat needs a slot. On 2026-12-30 four such chats were closed in
 * one evening, and each job went to the back of an hours-long line.
 *
 * The bound matters as much as the sparing: a pool full of waiting jobs must
 * still give a new turn a slot.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { SESSIONS } from '../../../../../config/constants.js';
import { logger } from '../../../../../lib/logger.js';
import {
  SessionPumpRegistry,
  shutdownSessionPumps,
  type AcquirePumpOptions,
} from '../session-pump-registry.js';
import { backgroundTasksMessage, FakeQuery, initMessage } from './fake-pump-query.js';

/** The ceiling these tests fill. */
const CEILING = 3;
/** Past every drain grace a close waits out. */
const CLOSED_MS = 1_000;
/** The line's own backstop: a waiting launch looks again at least this often. */
const RECHECK_MS = 15_000;

let registry: SessionPumpRegistry;
let queries: Map<string, FakeQuery>;

function opts(sessionId: string, extra: Partial<AcquirePumpOptions> = {}): AcquirePumpOptions {
  return {
    maxWarmSessions: CEILING,
    warmIdleMs: SESSIONS.WARM_IDLE_MS,
    slotWaitMs: SESSIONS.WARM_SLOT_WAIT_MS,
    launch: () => {
      const query = new FakeQuery();
      queries.set(sessionId, query);
      queueMicrotask(() => query.emit(initMessage()));
      return query;
    },
    drainGraceMs: 20,
    ...extra,
  };
}

/** Warm a chat holding one shell; `joinedAt` is when its gate job joined the line, if it has one. */
async function chatWithShell(sessionId: string, joinedAt?: number): Promise<void> {
  await registry.acquire(sessionId, opts(sessionId, { gateJobJoinedAt: () => joinedAt })).warm();
  queries
    .get(sessionId)!
    .emit(backgroundTasksMessage([{ id: `${sessionId}-shell`, type: 'local_bash' }]));
  await vi.advanceTimersByTimeAsync(0);
}

/** Start one more chat, and let any close it causes finish. */
async function startLate(extra: Partial<AcquirePumpOptions> = {}): Promise<void> {
  void registry.acquire('late', opts('late', extra)).warm();
  await vi.advanceTimersByTimeAsync(CLOSED_MS);
}

const open = (...ids: string[]) => ids.filter((id) => registry.warmth(id) === 'warm');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000);
  vi.spyOn(logger, 'info');
  registry = new SessionPumpRegistry((id) => id);
  queries = new Map();
});

afterEach(async () => {
  // Real timers first: the teardown waits out each pump's drain grace.
  vi.useRealTimers();
  vi.restoreAllMocks();
  await shutdownSessionPumps();
});

describe('a chat with a job in the load gate, when every slot is taken', () => {
  it('is passed over for a dev server used more recently', async () => {
    await chatWithShell('waiting-job', 500);
    await chatWithShell('running-job', 0);
    await chatWithShell('dev-server');

    await startLate();

    expect(open('waiting-job', 'running-job', 'dev-server', 'late')).toEqual([
      'waiting-job',
      'running-job',
      'late',
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionPumpRegistry] reclaimed a warm slot from a background shell or timer',
      expect.objectContaining({ reaped: 'dev-server', shells: 1, gateJob: false })
    );
  });

  it('gives a new turn a slot in bounded time when every slot is held by one', async () => {
    await chatWithShell('running', 0);
    await chatWithShell('joined-last', 900);
    await chatWithShell('joined-first', 100);

    await startLate();
    await vi.advanceTimersByTimeAsync(SESSIONS.GATE_JOB_SPARED_MS - RECHECK_MS - CLOSED_MS);
    expect(open('running', 'joined-last', 'joined-first', 'late')).toEqual([
      'running',
      'joined-last',
      'joined-first',
    ]);

    await vi.advanceTimersByTimeAsync(2 * RECHECK_MS + CLOSED_MS);
    // The one with the least to lose went, and only that one.
    expect(open('running', 'joined-last', 'joined-first', 'late')).toEqual([
      'running',
      'joined-first',
      'late',
    ]);
    expect(SESSIONS.GATE_JOB_SPARED_MS).toBeLessThan(SESSIONS.WARM_SLOT_WAIT_MS);
  });

  it('is closed last of all once its job runs', async () => {
    await chatWithShell('running', 0);
    await chatWithShell('joined-last', 900);
    await chatWithShell('joined-first', 100);

    const left: string[][] = [];
    for (const id of ['new-1', 'new-2', 'new-3']) {
      void registry.acquire(id, opts(id)).warm();
      await vi.advanceTimersByTimeAsync(SESSIONS.GATE_JOB_SPARED_MS + RECHECK_MS + CLOSED_MS);
      // A helper at work, so the next launch cannot take this chat instead.
      queries.get(id)!.emit(backgroundTasksMessage([{ id: `${id}-helper`, type: 'local_agent' }]));
      await vi.advanceTimersByTimeAsync(0);
      left.push(open('running', 'joined-last', 'joined-first'));
    }

    expect(left).toEqual([['running', 'joined-first'], ['running'], []]);
  });

  it('is spared a shorter time when a person waits', async () => {
    for (const id of ['a', 'b', 'c']) await chatWithShell(id, 100);

    await startLate({ skipReclaimGrace: () => true });
    expect(open('late')).toEqual([]);

    await vi.advanceTimersByTimeAsync(
      SESSIONS.GATE_JOB_SPARED_FROM_PERSON_MS + RECHECK_MS + CLOSED_MS
    );
    expect(open('late')).toEqual(['late']);
  });
});
