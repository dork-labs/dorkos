/**
 * How long the holder keeps a run's rules object (spec `computer-side-starts-alone` §5.2,
 * Security's conditions C4 and C5): renewed while held, held from the stream's first read, kept
 * past the stream's end while the run's background work runs, let go when that work ends or the
 * deadline passes, keyed by (chat, run), and readable under a chat's renamed id.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../../../core/turn-power/turn-rules/builder.js';
import { attachTurnRules } from '../../../../core/runtime-seam/attach-turn-rules.js';
import { wireTurnRules } from '../../../../../startup/runtimes/turn-rules-wiring.js';
import { SESSIONS } from '../../../../../config/constants.js';
import { aliasTurnRules, holdTurnRulesForRun, resetTurnRules, turnRulesOf } from '../holder.js';

const started = (taskId: string) =>
  ({ type: 'background_task_started', data: { taskId } }) as unknown as StreamEvent;
const done = (taskId: string) =>
  ({ type: 'background_task_done', data: { taskId } }) as unknown as StreamEvent;

/** A runtime whose turn yields `events`, then stays open until `finish` is called. */
function openRuntime(events: StreamEvent[] = []): { runtime: AgentRuntime; finish: () => void } {
  let finish = () => {};
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const runtime = {
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as unknown as StreamEvent;
      yield* events;
      await gate;
    },
  } as unknown as AgentRuntime;
  return { runtime, finish };
}

/** Read a stream to its end. */
async function drain(events: AsyncGenerator<StreamEvent>): Promise<void> {
  for await (const _ of events) void _;
}

beforeEach(() => {
  vi.useFakeTimers();
  // As startup wires it.
  wireTurnRules();
});

afterEach(() => {
  wireTurnRules();
  resetTurnRules();
  vi.useRealTimers();
});

describe("a run's rules object is renewed while held", () => {
  it('a turn running past 5 minutes keeps its object; once it ends with no work it is gone', async () => {
    const { runtime, finish } = openRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-a' });
    await events.next();
    const first = turnRulesOf('chat-a', 'run-a')!;
    expect(first.runId).toBe('run-a');

    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS * 3);
    const renewed = turnRulesOf('chat-a', 'run-a');
    expect(renewed!.notAfter).toBeGreaterThan(first.notAfter);
    // Only notAfter moves: a renewal changes no content, so version stays.
    expect(renewed!.version).toBe(first.version);

    finish();
    await drain(events);
    expect(turnRulesOf('chat-a', 'run-a')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS);
    expect(turnRulesOf('chat-a', 'run-a')).toBeUndefined();
  });

  it('holds on the first read: a stream nobody reads holds and renews nothing', async () => {
    const { runtime } = openRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-a' });
    expect(turnRulesOf('chat-a', 'run-a')).toBeUndefined();
    await events.next();
    expect(turnRulesOf('chat-a', 'run-a')).toBeDefined();
  });

  it('a newer run in the same chat holds its own object beside the older one', async () => {
    const older = holdTurnRulesForRun(
      buildTurnRules({
        computerId: 'computer-a',
        runId: 'run-a',
        sessionId: 'chat-a',
        chatIds: ['chat-a'],
      }),
      TURN_RULES_LEASE_MS
    );
    older.observe(started('task-1'));
    holdTurnRulesForRun(
      buildTurnRules({
        computerId: 'computer-a',
        runId: 'run-b',
        sessionId: 'chat-a',
        chatIds: ['chat-a'],
      }),
      TURN_RULES_LEASE_MS
    );
    older.ended();
    expect(turnRulesOf('chat-a', 'run-a')?.runId).toBe('run-a');
    expect(turnRulesOf('chat-a', 'run-b')?.runId).toBe('run-b');
  });
});

describe("a run's object outlives its stream while its background work runs (C4)", () => {
  it('kept after the stream ends, renewed, then let go when the work says it is done', async () => {
    const { runtime, finish } = openRuntime([started('task-1')]);
    const first = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-a' });
    finish();
    await drain(first);
    // The helper the turn started still runs: its calls are still decided by run-a's object.
    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS * 2);
    expect(turnRulesOf('chat-a', 'run-a')?.runId).toBe('run-a');

    // A later turn's stream reports the helper done.
    const later = openRuntime([done('task-1')]);
    const second = attachTurnRules(later.runtime).sendMessage('chat-a', 'more', { runId: 'run-b' });
    later.finish();
    await drain(second);
    expect(turnRulesOf('chat-a', 'run-a')).toBeUndefined();
  });

  it('let go once the deadline after the stream passes, though the work never says done', async () => {
    const { runtime, finish } = openRuntime([started('task-1')]);
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-a' });
    finish();
    await drain(events);
    await vi.advanceTimersByTimeAsync(SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS - 60_000);
    expect(turnRulesOf('chat-a', 'run-a')).toBeDefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(turnRulesOf('chat-a', 'run-a')).toBeUndefined();
  });
});

describe('a renamed chat carries its objects (C5)', () => {
  it('a read under the new id finds the run, named for the new id', () => {
    holdTurnRulesForRun(
      buildTurnRules({
        computerId: 'computer-a',
        runId: 'run-a',
        sessionId: 'chat-a',
        chatIds: ['chat-a'],
      }),
      TURN_RULES_LEASE_MS
    );
    aliasTurnRules('chat-a', 'chat-renamed');
    const read = turnRulesOf('chat-renamed', 'run-a');
    expect(read?.runId).toBe('run-a');
    expect(read?.sessionId).toBe('chat-renamed');
    expect(Object.isFrozen(read)).toBe(true);
    // The old id still reads it too, as its own.
    expect(turnRulesOf('chat-a', 'run-a')?.sessionId).toBe('chat-a');
    // Another chat finds nothing.
    expect(turnRulesOf('chat-other', 'run-a')).toBeUndefined();
  });
});
