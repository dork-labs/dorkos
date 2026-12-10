/**
 * One `agent_turn_completed` per turn, the same shape on every runtime
 * (DOR-5004), sent through the usage reporter's consent and never in the
 * turn's way.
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
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { AgentTurnCompletedProperties } from '@dorkos/shared/telemetry-product-events';
import type { StreamEvent } from '@dorkos/shared/types';

import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import type { DeliverTelemetry } from '../../../telemetry/sink/telemetry-kinds.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../../../telemetry/reporters/usage-reporter.js';
import { decorateRuntime } from '../decorate-runtime.js';
import { reportTurnUsage } from '../report-turn-usage.js';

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
    isHelperWorking: () => false,
    holdsBackgroundWork: () => false,
    getSessionCwd: () => undefined,
    interruptQuery: async () => true,
    async *sendMessage(_sessionId: string, _content: string, opts?: MessageOpts) {
      if (options.hold && opts?.dispatchHold?.hold(WAITING_ON)) return;
      for (const event of turn) yield event;
      if (options.fail) throw options.fail;
    },
  } as unknown as AgentRuntime;
}

/** The usage report alone, with no tool counted as DorkOS's. */
const watch = (runtime: AgentRuntime) => reportTurnUsage(runtime, () => false);

async function drain(runtime: AgentRuntime, opts?: MessageOpts): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for await (const event of runtime.sendMessage('s', 'a made-up prompt', opts)) seen.push(event);
  return seen;
}

let sent: TelemetryEventInput[];

beforeEach(() => {
  sent = [];
  setProductEventSink((event) => sent.push(event));
});

afterEach(() => {
  setProductEventSink(null);
});

const turns = () => sent.filter((e) => e.event === 'agent_turn_completed').map((e) => e.properties);

describe('agent_turn_completed: one per turn, every runtime', () => {
  it('gives each runtime one record of the same shape through the seam', async () => {
    const runtimes = [
      fakeRuntime(
        'claude-code',
        [
          tool('t1', 'Read'),
          tool('t2', 'mcp__dorkos__post_to_room'),
          status({
            model: 'claude-opus-4-5',
            costUsd: 9.5,
            turnInputTokens: 30_000,
            turnOutputTokens: 2_000,
            turnCostUsd: 0.3,
            cacheReadTokens: 100,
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
        }),
        // The same finished message, announced again: summed once.
        status({
          model: 'anthropic/claude-sonnet-4',
          costUsd: 0.006,
          outputTokens: 700,
          contextTokens: 1_000,
        }),
        status({
          model: 'anthropic/claude-sonnet-4',
          costUsd: 0.003,
          outputTokens: 400,
          contextTokens: 2_500,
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
    for (const runtime of runtimes) {
      await drain(decorateRuntime(runtime, { storedPermissionModeOf: () => undefined }));
    }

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
      // Codex reports no turn tokens and no cost: those keys are left out.
      {
        runtime: 'codex',
        ending: 'completed',
        duration: '<1s',
        cacheUsed: false,
        toolCalls: '1',
        toolKinds: ['shell'],
      },
      // Summed across its messages: 1,100 tokens and $0.009, not the last message's 400.
      {
        runtime: 'opencode',
        ending: 'completed',
        duration: '<1s',
        turnTokensOut: '1k-10k',
        cacheUsed: false,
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
    const runtime = watch(
      fakeRuntime('codex', [
        ev('text_delta', { text: 'a' }),
        ev('text_delta', { text: 'b' }),
        done(),
      ])
    );
    for await (const _event of runtime.sendMessage('s', 'x')) break;
    await runtime.interruptQuery('s');
    const stream = runtime.sendMessage('s', 'x');
    await stream.next();
    await runtime.interruptQuery('s');
    for await (const _event of stream) {
      // drain the rest
    }
    expect(turns().map((record) => record.ending)).toEqual(['stopped', 'stopped']);
  });

  it('reports nothing for a turn the runtime held back', async () => {
    const runtime = watch(fakeRuntime('codex', [done()], { hold: true }));
    await drain(runtime, { dispatchHold: { proceed: () => {}, hold: () => true } } as MessageOpts);
    expect(turns()).toEqual([]);
  });
});

describe('never in the turn’s way', () => {
  it('leaves the events and the error exactly as they were when the send throws', async () => {
    setProductEventSink(() => {
      throw new Error('telemetry down');
    });
    const malformed = { type: 'session_status', data: null } as unknown as StreamEvent;
    const turn = [ev('text_delta', { text: 'hi' }), malformed, done()];
    const bare = await drain(fakeRuntime('claude-code', turn));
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

  it('sends nothing while usage sharing is off, and one event when it is on', async () => {
    register(false);
    await drain(watch(fakeRuntime('codex', [done()])));
    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();

    register(true);
    await drain(watch(fakeRuntime('codex', [done()])));
    await flushUsageEvents();
    const names = deliver.mock.calls.flatMap(([, events]) =>
      (events as Array<{ event: string }>).map((e) => e.event)
    );
    expect(names).toEqual(['agent_turn_completed']);
  });
});
