/**
 * A turn the runtime opened itself is metered too (DOR-5015): its run starts,
 * ends, and only then is its usage told, once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import type { RunFact } from '@dorkos/shared/turn-port';
import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';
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
let stopOnRun: boolean;
let sent: TelemetryEventInput[];

beforeEach(() => {
  resetMessageDispatcher();
  facts = [];
  stopOnRun = false;
  sent = [];
  setProductEventSink((event) => sent.push(event));
  setTurnFactsSink({
    report: (fact) => void facts.push(fact),
    dispatcher: {
      anyStopAsked: () => stopOnRun,
      stopMark: () => 0,
    } as unknown as TurnFactsSink['dispatcher'],
  });
});

afterEach(() => {
  setProductEventSink(null);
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

  it('counts a turn a pause stopped as stopped, and still keeps its usage', async () => {
    // A pause writes `via: 'pause'` on the run before it ends the runtime's session.
    stopOnRun = true;
    await runtimeTurn([
      { type: 'text_delta', data: { text: 'working' } } as StreamEvent,
      { type: 'done', data: {} } as StreamEvent,
    ]);
    const endings = sent
      .filter((event) => event.event === 'agent_turn_completed')
      .map((event) => (event.properties as { ending: string }).ending);
    expect(endings).toEqual(['stopped']);
    expect(facts.filter((fact) => fact.kind === 'usage')).toHaveLength(1);
  });
});
