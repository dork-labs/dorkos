/**
 * One measurement per run's turn, told twice (DOR-5015, DOR-5004): the
 * `usage` run fact the space keeps in its ledger, and one nameless
 * `agent_turn_completed`, the same shape on every runtime. Neither is ever in
 * the turn's way, and nothing the ledger keeps reaches telemetry.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntime,
  DispatchHoldHandshake,
  MessageOpts,
} from '@dorkos/shared/agent-runtime';
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { AgentTurnCompletedProperties } from '@dorkos/shared/telemetry-product-events';
import { UsageRunFactSchema, type RunFact } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';

import { setProductEventSink } from '../../../../../lib/telemetry-events/product-events.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import type { DeliverTelemetry } from '../../../../telemetry/sink/telemetry-kinds.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../../../../telemetry/reporters/usage-reporter.js';
import { turnDeps, withRunTurn } from '../../../message-dispatcher/turn-deps.js';
import { setTurnFactsSink, type TurnFactsSink } from '../../facts.js';
import { setDorkosToolTest } from '../run-usage.js';

const RUN = '01JZ0000000000000000000001';

const ev = (type: string, data: Record<string, unknown> = {}) =>
  ({ type, data: { sessionId: 's', ...data } }) as unknown as StreamEvent;
const tool = (id: string, toolName: string) => ev('tool_call_start', { toolCallId: id, toolName });
const status = (data: Record<string, unknown>) => ev('session_status', data);
const done = () => ev('done');

/** What a held turn waits on. */
const WAITING_ON: Parameters<DispatchHoldHandshake['hold']>[0] = {
  reason: 'background-work',
  holding: { agents: 1, shells: 0, other: 0 },
  pins: [],
  since: 0,
  releaseAt: 0,
};

/** A fake runtime of `type` whose one turn yields `turn`, then throws `fail` if given. */
function fakeRuntime(
  type: string,
  turn: StreamEvent[],
  options: { runningCost?: boolean; fail?: Error; hold?: boolean } = {}
): AgentRuntime {
  return {
    type,
    getCapabilities: () => ({
      ...CLAUDE_CODE_CAPABILITIES,
      costUsdIsRunningTotal: options.runningCost === true,
    }),
    interruptQuery: async () => true,
    getInternalSessionId: () => undefined,
    async *sendMessage(_sessionId: string, _content: string, opts?: MessageOpts) {
      if (options.hold && opts?.dispatchHold?.hold(WAITING_ON)) return;
      for (const event of turn) yield event;
      if (options.fail) throw options.fail;
    },
  } as unknown as AgentRuntime;
}

/** The launch's port for `runtime`, as the dispatcher builds it. */
const watch = (runtime: AgentRuntime, run: { runId: string | undefined } = { runId: RUN }) =>
  withRunTurn(turnDeps(runtime), run.runId, {});

async function drain(
  deps: ReturnType<typeof watch>,
  opts: MessageOpts = {} as MessageOpts
): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for await (const event of deps.sendMessage('s', 'a made-up prompt', opts)) seen.push(event);
  return seen;
}

let sent: TelemetryEventInput[];
let facts: RunFact[];

/** The dispatcher feed as the meter reads it: no Stop recorded on any run. */
const NO_STOPS = stopsOf([]);

/**
 * The dispatcher feed over a run's stop requests, as the run record keeps them:
 * each `true` a stop that counts, each `false` one the runtime answered `failed`.
 */
function stopsOf(requests: boolean[]): TurnFactsSink['dispatcher'] {
  return {
    anyStopAsked: (_runId: string, since = 0) => requests.slice(since).some(Boolean),
    stopMark: () => requests.length,
  } as unknown as TurnFactsSink['dispatcher'];
}

/** A facts sink that keeps every fact, or throws on each when `throws` is set. */
function sinkOf(throws = false): TurnFactsSink {
  return {
    report: (fact) => {
      if (throws) throw new Error('ledger down');
      facts.push(fact);
    },
    dispatcher: NO_STOPS,
  };
}

beforeEach(() => {
  sent = [];
  facts = [];
  setProductEventSink((event) => sent.push(event));
  setTurnFactsSink(sinkOf());
  // As each runtime spells DorkOS's tools: Claude Code's prefix, OpenCode's server name.
  setDorkosToolTest(
    (runtime, name) =>
      (runtime === 'claude-code' && name.startsWith('mcp__dorkos__')) ||
      (runtime === 'opencode' && name.startsWith('dorkos_'))
  );
});

afterEach(() => {
  setProductEventSink(null);
  setTurnFactsSink(undefined);
  setDorkosToolTest(undefined);
});

const turns = () => sent.filter((e) => e.event === 'agent_turn_completed').map((e) => e.properties);
const usage = () => facts.filter((f) => f.kind === 'usage');

/** One turn on each of the four runtimes, as each really reports it. */
const FOUR_RUNTIMES = () => [
  fakeRuntime(
    'claude-code',
    [
      tool('t1', 'Read'),
      tool('t2', 'mcp__dorkos__post_to_room'),
      tool('t3', 'Read'),
      // Announced again: one call.
      tool('t3', 'Read'),
      status({
        model: 'claude-opus-4-5',
        costUsd: 9.5,
        turnInputTokens: 30_000,
        turnOutputTokens: 2_000,
        turnCostUsd: 0.3,
        // One request's window; the turn's totals are the `turn*` pair.
        cacheReadTokens: 100,
        turnCacheReadTokens: 45_000,
        turnCacheCreationTokens: 1_200,
        terminalReason: 'completed',
      }),
      done(),
    ],
    { runningCost: true }
  ),
  fakeRuntime('codex', [
    tool('c1', 'Shell'),
    status({ outputTokens: 500, cacheReadTokens: 0, terminalReason: 'completed' }),
    done(),
  ]),
  fakeRuntime('opencode', [
    tool('o1', 'bash'),
    tool('o2', 'dorkos_post_to_room'),
    status({
      model: 'anthropic/claude-sonnet-4',
      costUsd: 0.006,
      outputTokens: 700,
      contextTokens: 1_000,
      cacheReadTokens: 300,
      cacheCreationTokens: 50,
    }),
    // The same finished message, announced again: summed once.
    status({
      model: 'anthropic/claude-sonnet-4',
      costUsd: 0.006,
      outputTokens: 700,
      contextTokens: 1_000,
      cacheReadTokens: 300,
      cacheCreationTokens: 50,
    }),
    status({
      model: 'anthropic/claude-sonnet-4',
      costUsd: 0.003,
      outputTokens: 400,
      contextTokens: 2_500,
      cacheReadTokens: 900,
      cacheCreationTokens: 0,
    }),
    done(),
  ]),
  fakeRuntime('doe', [
    tool('d1', 'read'),
    tool('d2', 'web_fetch'),
    status({
      model: 'gpt-5',
      turnInputTokens: 1_200,
      turnOutputTokens: 300,
      turnCostUsd: 0.004,
      costUsd: 0.5,
    }),
    done(),
  ]),
];

describe('the usage fact: the turn’s real numbers, every runtime', () => {
  it('sends each run one fact whose numbers are the turn’s own', async () => {
    for (const runtime of FOUR_RUNTIMES()) await drain(watch(runtime));

    const kept = usage();
    expect(kept).toHaveLength(4);
    for (const fact of kept) expect(UsageRunFactSchema.safeParse(fact).success).toBe(true);
    const withoutTime = kept.map(({ durationMs, ...rest }) => {
      expect(durationMs).toBeGreaterThanOrEqual(0);
      return rest;
    });
    expect(withoutTime).toEqual([
      {
        kind: 'usage',
        runId: RUN,
        runtime: 'claude-code',
        model: 'claude-opus-4-5',
        inputTokens: 30_000,
        outputTokens: 2_000,
        cacheReadTokens: 45_000,
        cacheCreationTokens: 1_200,
        // The turn's own cost, never the session's running $9.50.
        costUsd: 0.3,
        toolCalls: 3,
        toolCallsByKind: { read: 2, dorkos: 1 },
      },
      // Codex reports no turn tokens, cache totals or cost: left out, never zero.
      {
        kind: 'usage',
        runId: RUN,
        runtime: 'codex',
        toolCalls: 1,
        toolCallsByKind: { shell: 1 },
      },
      // Summed across its messages, each once.
      {
        kind: 'usage',
        runId: RUN,
        runtime: 'opencode',
        model: 'anthropic/claude-sonnet-4',
        outputTokens: 1_100,
        cacheReadTokens: 1_200,
        cacheCreationTokens: 50,
        costUsd: expect.closeTo(0.009, 12),
        toolCalls: 2,
        toolCallsByKind: { shell: 1, dorkos: 1 },
      },
      {
        kind: 'usage',
        runId: RUN,
        runtime: 'doe',
        model: 'gpt-5',
        inputTokens: 1_200,
        outputTokens: 300,
        costUsd: 0.004,
        toolCalls: 2,
        toolCallsByKind: { read: 1, web: 1 },
      },
    ]);
  });

  it('sends no fact for a launch with no run, and still counts the turn in telemetry', async () => {
    await drain(watch(fakeRuntime('codex', [done()]), { runId: undefined }));
    expect(usage()).toEqual([]);
    expect(turns()).toHaveLength(1);
  });

  it('leaves out a model id the ledger may not keep, and keeps the numbers', async () => {
    await drain(
      watch(fakeRuntime('doe', [status({ model: 'gpt<script>', turnOutputTokens: 5 }), done()]))
    );
    expect(usage()[0]).toMatchObject({ runtime: 'doe', outputTokens: 5 });
    expect(usage()[0]).not.toHaveProperty('model');
  });

  it('sends no fact for a runtime the ledger does not know', async () => {
    await drain(watch(fakeRuntime('test-mode', [done()])));
    expect(usage()).toEqual([]);
  });

  it('is told after the turn’s last event, never inside it', async () => {
    const order: string[] = [];
    setTurnFactsSink({
      report: (fact) => void order.push(fact.kind),
      dispatcher: NO_STOPS,
    });
    for await (const event of watch(fakeRuntime('codex', [done()])).sendMessage(
      's',
      'x',
      {} as MessageOpts
    )) {
      order.push(event.type);
    }
    expect(order).toEqual(['done', 'usage']);
  });
});

describe('agent_turn_completed: one per turn, every runtime', () => {
  it('gives each runtime one record of the same shape', async () => {
    for (const runtime of FOUR_RUNTIMES()) await drain(watch(runtime));

    const records = turns();
    expect(records).toHaveLength(4);
    for (const record of records) {
      expect(AgentTurnCompletedProperties.safeParse(record).success).toBe(true);
    }
    expect(records).toEqual([
      {
        runtime: 'claude-code',
        ending: 'completed',
        duration: '<1s',
        turnTokensIn: '10k-50k',
        turnTokensOut: '1k-10k',
        cacheUsed: true,
        cost: '0.10-0.50',
        modelFamily: 'claude-opus',
        toolCalls: '2-5',
        toolKinds: ['read', 'dorkos'],
      },
      {
        runtime: 'codex',
        ending: 'completed',
        duration: '<1s',
        cacheUsed: false,
        toolCalls: '1',
        toolKinds: ['shell'],
      },
      {
        runtime: 'opencode',
        ending: 'completed',
        duration: '<1s',
        turnTokensOut: '1k-10k',
        cacheUsed: true,
        cost: '<0.01',
        modelFamily: 'claude-sonnet',
        toolCalls: '2-5',
        toolKinds: ['shell', 'dorkos'],
      },
      {
        runtime: 'doe',
        ending: 'completed',
        duration: '<1s',
        turnTokensIn: '1k-10k',
        turnTokensOut: '1-1k',
        cacheUsed: false,
        cost: '<0.01',
        modelFamily: 'gpt',
        toolCalls: '2-5',
        toolKinds: ['read', 'web'],
      },
    ]);
  });

  it('carries no field the ledger keeps: no model id, exact count, cost or run', async () => {
    for (const runtime of FOUR_RUNTIMES()) await drain(watch(runtime));
    const wire = JSON.stringify(sent);
    for (const kept of [
      RUN,
      'claude-opus-4-5',
      'anthropic/claude-sonnet-4',
      'gpt-5"',
      '30000',
      '45000',
      '0.3',
      '0.009',
      'toolCallsByKind',
      'cacheReadTokens',
    ]) {
      expect(wire).not.toContain(kept);
    }
    // And no run fact is ever handed to the telemetry sink.
    expect(sent.every((event) => event.event === 'agent_turn_completed')).toBe(true);
  });
});

describe('how a turn ended', () => {
  const endingOf = async (turn: StreamEvent[], fail?: Error) => {
    sent = [];
    await drain(watch(fakeRuntime('codex', turn, fail ? { fail } : {}))).catch(() => {});
    return turns().map((record) => record.ending);
  };

  it('reads completed, failed, limited and stopped from codes, never from text', async () => {
    expect(await endingOf([ev('text_delta', { text: 'hi' }), done()])).toEqual(['completed']);
    expect(await endingOf([ev('error', { message: 'boom' }), done()])).toEqual(['failed']);
    expect(await endingOf([status({ terminalReason: 'error' }), done()])).toEqual(['failed']);
    expect(await endingOf([ev('error', { message: 'x', code: 'rate_limit' }), done()])).toEqual([
      'limited',
    ]);
    expect(await endingOf([status({ terminalReason: 'aborted_streaming' }), done()])).toEqual([
      'stopped',
    ]);
    expect(await endingOf([ev('error', { message: 'x', code: 'hook_failure' }), done()])).toEqual([
      'completed',
    ]);
    expect(await endingOf([ev('text_delta', { text: 'hi' })], new Error('crash'))).toEqual([
      'failed',
    ]);
  });

  it('counts a turn the caller stopped reading, or asked to stop, as stopped', async () => {
    const deps = watch(
      fakeRuntime('codex', [
        ev('text_delta', { text: 'a' }),
        ev('text_delta', { text: 'b' }),
        done(),
      ])
    );
    for await (const _event of deps.sendMessage('s', 'x', {} as MessageOpts)) break;
    const stream = deps.sendMessage('s', 'x', {} as MessageOpts);
    await stream.next();
    await deps.interruptQuery('s');
    for await (const _event of stream) {
      // drain the rest
    }
    expect(turns().map((record) => record.ending)).toEqual(['stopped', 'stopped']);
  });

  it('tells nothing for a turn the runtime held back', async () => {
    await drain(watch(fakeRuntime('codex', [done()], { hold: true })), {
      dispatchHold: { proceed: () => {}, hold: () => true },
    } as unknown as MessageOpts);
    expect(turns()).toEqual([]);
    expect(usage()).toEqual([]);
  });

  it('counts a turn a pause cut mid-way as stopped, and leaves its ledger row to the rerun', async () => {
    const paused = Object.assign(new Error('paused'), { code: AGENT_PAUSED_CODE });
    await expect(
      drain(watch(fakeRuntime('codex', [ev('text_delta', { text: 'working' })], { fail: paused })))
    ).rejects.toBe(paused);
    expect(turns().map((record) => record.ending)).toEqual(['stopped']);
    // Its run goes back in line under the same id; the first write would take the row.
    expect(usage()).toEqual([]);
  });

  it('counts a turn as stopped when its run records a Stop', async () => {
    setTurnFactsSink({
      report: (fact) => void facts.push(fact),
      // The Stop button, a chat stop, the turn port's stop and a pause write it on the run.
      dispatcher: {
        anyStopAsked: () => true,
        stopMark: () => 0,
      } as unknown as TurnFactsSink['dispatcher'],
    });
    await drain(watch(fakeRuntime('codex', [ev('text_delta', { text: 'a' }), done()])));
    expect(turns().map((record) => record.ending)).toEqual(['stopped']);
  });

  it('keeps a finished turn completed when the Stop came after its last event', async () => {
    const requests: boolean[] = [];
    setTurnFactsSink({ report: (fact) => void facts.push(fact), dispatcher: stopsOf(requests) });
    const deps = watch(fakeRuntime('codex', [status({ terminalReason: 'completed' }), done()]));
    for await (const event of deps.sendMessage('s', 'x', {} as MessageOpts)) {
      // The Stop button, pressed once the turn has said all it will, before its run ends.
      if (event.type === 'done') {
        requests.push(true);
        await deps.interruptQuery('s');
      }
    }
    expect(turns().map((record) => record.ending)).toEqual(['completed']);
  });

  it('still counts a Stop asked before the turn finished', async () => {
    const requests: boolean[] = [];
    setTurnFactsSink({ report: (fact) => void facts.push(fact), dispatcher: stopsOf(requests) });
    const deps = watch(fakeRuntime('codex', [ev('text_delta', { text: 'a' }), done()]));
    for await (const event of deps.sendMessage('s', 'x', {} as MessageOpts)) {
      if (event.type === 'text_delta') requests.push(true);
    }
    expect(turns().map((record) => record.ending)).toEqual(['stopped']);
  });

  it('never counts a stop left from the run’s earlier try, cut by a pause', async () => {
    // An unconfirmed Stop the pause cut kept; the run runs again under the same id.
    setTurnFactsSink({ report: (fact) => void facts.push(fact), dispatcher: stopsOf([true]) });
    await drain(watch(fakeRuntime('codex', [ev('text_delta', { text: 'a' }), done()])));
    expect(turns().map((record) => record.ending)).toEqual(['completed']);
    expect(usage()).toHaveLength(1);
  });

  it('tells nothing for a send a paused agent refused', async () => {
    const paused = Object.assign(new Error('paused'), { code: AGENT_PAUSED_CODE });
    await expect(drain(watch(fakeRuntime('codex', [], { fail: paused })))).rejects.toBe(paused);
    expect(turns()).toEqual([]);
    expect(usage()).toEqual([]);
  });
});

describe('never in the turn’s way', () => {
  it('leaves the events and the error exactly as they were when both outputs throw', async () => {
    setProductEventSink(() => {
      throw new Error('telemetry down');
    });
    setTurnFactsSink(sinkOf(true));
    const malformed = { type: 'session_status', data: null } as unknown as StreamEvent;
    const turn = [ev('text_delta', { text: 'hi' }), malformed, done()];
    const bare: StreamEvent[] = [];
    for await (const event of fakeRuntime('claude-code', turn).sendMessage('s', 'x')) {
      bare.push(event);
    }
    expect(await drain(watch(fakeRuntime('claude-code', turn)))).toEqual(bare);

    const crash = new Error('runtime crash');
    await expect(drain(watch(fakeRuntime('codex', [], { fail: crash })))).rejects.toBe(crash);
  });
});

describe('consent', () => {
  let dorkHome: string;
  let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

  beforeEach(() => {
    dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-turn-usage-'));
    deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
    setProductEventSink(reportUsageEvent);
  });

  afterEach(async () => {
    await shutdownUsageReporter();
    fs.rmSync(dorkHome, { recursive: true, force: true });
  });

  const register = (consent: boolean) =>
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => consent,
      dorkHome,
      dorkosVersion: '0.147.0',
      deliver,
    });

  it('keeps the ledger fact with sharing off, and sends telemetry only with consent', async () => {
    register(false);
    await drain(watch(fakeRuntime('codex', [done()])));
    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();
    expect(usage()).toHaveLength(1);

    register(true);
    await drain(watch(fakeRuntime('claude-code', [done()])));
    await flushUsageEvents();
    const delivered = deliver.mock.calls.flatMap(
      ([, events]) => events as Array<{ event: string }>
    );
    expect(delivered.map((e) => e.event)).toEqual(['agent_turn_completed']);
    expect(JSON.stringify(delivered)).not.toContain(RUN);
    expect(usage()).toHaveLength(2);
  });
});
