/**
 * A turn the runtime opened itself is metered too (DOR-5015): its run starts,
 * ends, and only then is its usage told, once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { RunFact } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { resetMessageDispatcher } from '../../message-dispatcher.js';
import { getOrCreateProjector } from '../../session-state-projector.js';
import { setTurnFactsSink, type TurnFactsSink } from '../../turn-port/facts.js';
import { subscribeRuntimeTurns } from '../runtime-turn.js';

/** Let the detached projection make progress. */
async function flush(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

let facts: RunFact[];

beforeEach(() => {
  resetMessageDispatcher();
  facts = [];
  setTurnFactsSink({
    report: (fact) => void facts.push(fact),
    dispatcher: { stopAsked: () => false } as unknown as TurnFactsSink['dispatcher'],
  });
});

afterEach(() => {
  setTurnFactsSink(undefined);
  resetMessageDispatcher();
});

/** One runtime-opened turn of `events` on a fresh chat. */
async function runtimeTurn(events: StreamEvent[]): Promise<void> {
  const sessionId = `runtime-turn-usage-${Math.random().toString(36).slice(2)}`;
  const runtime = new FakeAgentRuntime('codex');
  getOrCreateProjector(sessionId);
  const unsubscribe = subscribeRuntimeTurns(runtime);
  runtime.emitRuntimeTurn(
    sessionId,
    (async function* () {
      yield* events;
    })()
  );
  for (let i = 0; i < 5; i += 1) await flush();
  unsubscribe?.();
}

describe('a runtime-opened turn’s usage', () => {
  it('is told once, after the run has ended', async () => {
    await runtimeTurn([
      { type: 'tool_call_start', data: { toolCallId: 'c1', toolName: 'Shell' } } as StreamEvent,
      { type: 'done', data: {} } as StreamEvent,
    ]);
    const kinds = facts.map((fact) => fact.kind).filter((kind) => kind !== 'delivered');
    expect(kinds).toEqual(['started', 'ended', 'usage']);
    const usage = facts.find((fact) => fact.kind === 'usage');
    const started = facts.find((fact) => fact.kind === 'started');
    expect(usage).toMatchObject({ runtime: 'codex', toolCalls: 1, toolCallsByKind: { shell: 1 } });
    expect(usage && 'runId' in usage ? usage.runId : undefined).toBe(
      started && 'runId' in started ? started.runId : 'missing'
    );
  });
});
