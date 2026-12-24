import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../../../core/turn-power/turn-rules/builder.js';
import {
  attachTurnRules,
  setTurnRulesAttach,
} from '../../../../core/runtime-seam/attach-turn-rules.js';
import { holdTurnRulesForRun, resetTurnRules, turnRulesOf } from '../holder.js';

/** A runtime whose turn stays open until `finish` is called. */
function openRuntime(): { runtime: AgentRuntime; finish: () => void } {
  let finish = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  const runtime = {
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as unknown as StreamEvent;
      await done;
    },
  } as unknown as AgentRuntime;
  return { runtime, finish };
}

beforeEach(() => {
  vi.useFakeTimers();
  // As startup wires it.
  setTurnRulesAttach((request) =>
    holdTurnRulesForRun(buildTurnRules(request), TURN_RULES_LEASE_MS)
  );
});

afterEach(() => {
  setTurnRulesAttach(null);
  resetTurnRules();
  vi.useRealTimers();
});

describe("a live run's rules object is renewed until the run ends", () => {
  it('a turn running past 5 minutes keeps its object; once it ends the object is gone', async () => {
    const { runtime, finish } = openRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-a' });
    await events.next();
    const first = turnRulesOf('chat-a')!;
    expect(first.runId).toBe('run-a');

    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS * 3);
    const renewed = turnRulesOf('chat-a');
    expect(renewed?.runId).toBe('run-a');
    expect(renewed!.notAfter).toBeGreaterThan(first.notAfter);
    // Only notAfter moves: a renewal changes no content, so version stays.
    expect(renewed!.version).toBe(first.version);

    finish();
    await events.next();
    expect(turnRulesOf('chat-a')).toBeUndefined();
    // Nothing renews it back afterwards.
    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS);
    expect(turnRulesOf('chat-a')).toBeUndefined();
  });

  it('a send with no run record is not renewed and lapses at its notAfter', async () => {
    const { runtime, finish } = openRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi');
    await events.next();
    expect(turnRulesOf('chat-a')).not.toHaveProperty('runId');
    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS);
    expect(turnRulesOf('chat-a')).toBeUndefined();
    finish();
    await events.next();
  });

  it('a newer run in the same chat is never renewed by the older one', async () => {
    const stopOld = holdTurnRulesForRun(
      buildTurnRules({ computerId: 'computer-a', runId: 'run-a', sessionId: 'chat-a' }),
      TURN_RULES_LEASE_MS
    );
    const fresh = buildTurnRules({ computerId: 'computer-a', sessionId: 'chat-a' });
    holdTurnRulesForRun(fresh, TURN_RULES_LEASE_MS);
    await vi.advanceTimersByTimeAsync(TURN_RULES_LEASE_MS - 1);
    expect(turnRulesOf('chat-a')?.notAfter).toBe(fresh.notAfter);
    // The older run ending lets go of nothing the newer one holds.
    stopOld();
    expect(turnRulesOf('chat-a')?.notAfter).toBe(fresh.notAfter);
  });
});
