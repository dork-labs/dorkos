/**
 * A command intent's turn (a `/compact`) is counted like a message's
 * (DOR-5696): one nameless `agent_turn_completed`, the same shape, through the
 * same consent and the same daily allowance. It has no run, so the turn usage
 * ledger gets nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { AgentTurnCompletedProperties } from '@dorkos/shared/telemetry-product-events';
import type { RunFact } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';

import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import type { DeliverTelemetry } from '../../../telemetry/sink/telemetry-kinds.js';
import { AGENT_TURN_DAILY_CAP } from '../../../telemetry/reporters/usage-allowances.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../../../telemetry/reporters/usage-reporter.js';
import { setTurnFactsSink, type TurnFactsSink } from '../../turn-port/facts.js';
import { commandIntentTurns } from '../turn-deps.js';

const SESSION = '00000000-0000-4000-8000-00000000c0de';

const ev = (type: string, data: Record<string, unknown> = {}) =>
  ({ type, data: { sessionId: SESSION, ...data } }) as unknown as StreamEvent;

/** A runtime whose compact says what Claude Code's does: progress, its cost, a boundary, done. */
function compactingRuntime(): AgentRuntime {
  return {
    type: 'claude-code',
    getCapabilities: () => ({ ...CLAUDE_CODE_CAPABILITIES, costUsdIsRunningTotal: true }),
    interruptQuery: async () => ({ outcome: 'acked' }),
    async *executeCommandIntent() {
      yield ev('operation_progress', { operation: 'compaction' });
      yield ev('session_status', {
        model: 'claude-opus-5-5',
        costUsd: 4.2,
        turnInputTokens: 60_000,
        turnOutputTokens: 1_500,
        turnCostUsd: 0.2,
        terminalReason: 'completed',
      });
      yield ev('compact_boundary', { trigger: 'manual' });
      yield ev('done');
    },
  } as unknown as AgentRuntime;
}

async function compact(): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  const turns = commandIntentTurns(compactingRuntime());
  for await (const event of turns.executeCommandIntent(SESSION, 'compact', {})) seen.push(event);
  return seen;
}

let facts: RunFact[];

beforeEach(() => {
  facts = [];
  setTurnFactsSink({
    report: (fact) => void facts.push(fact),
    dispatcher: { anyStopAsked: () => false } as unknown as TurnFactsSink['dispatcher'],
  });
});

afterEach(() => {
  setProductEventSink(null);
  setTurnFactsSink(undefined);
});

describe('a compact’s turn', () => {
  it('sends one agent_turn_completed of a message turn’s shape, and no ledger fact', async () => {
    const sent: TelemetryEventInput[] = [];
    setProductEventSink((event) => sent.push(event));
    const events = await compact();

    // The stream passes through untouched.
    expect(events.map((event) => event.type)).toEqual([
      'operation_progress',
      'session_status',
      'compact_boundary',
      'done',
    ]);
    expect(sent.map((event) => event.event)).toEqual(['agent_turn_completed']);
    const record = sent[0]!.properties;
    expect(AgentTurnCompletedProperties.safeParse(record).success).toBe(true);
    expect(record).toMatchObject({
      runtime: 'claude-code',
      ending: 'completed',
      turnTokensIn: '50k-200k',
      cost: '0.10-0.50',
      modelFamily: 'claude-opus',
    });
    // No session, model id, exact count or cost: only the bands a message turn sends.
    const wire = JSON.stringify(sent);
    for (const kept of [SESSION, 'claude-opus-5-5', '60000', '1500', '4.2']) {
      expect(wire).not.toContain(kept);
    }
    expect(facts).toEqual([]);
  });

  it('counts a compact the stall guard interrupted as stopped', async () => {
    const sent: TelemetryEventInput[] = [];
    setProductEventSink((event) => sent.push(event));
    const turns = commandIntentTurns(compactingRuntime());
    const stream = turns.executeCommandIntent(SESSION, 'compact', {});
    await stream.next();
    await turns.interruptQuery(SESSION);
    for await (const _event of stream) {
      // drain the rest
    }
    expect(sent.map((event) => (event.properties as { ending?: string }).ending)).toEqual([
      'stopped',
    ]);
  });

  it('lets a runtime that refuses at once refuse the call itself, and counts nothing', () => {
    const sent: TelemetryEventInput[] = [];
    setProductEventSink((event) => sent.push(event));
    const refusing = {
      ...compactingRuntime(),
      type: 'codex',
      executeCommandIntent: () => {
        throw new Error('turns go through the turn port');
      },
    } as unknown as AgentRuntime;
    expect(() => commandIntentTurns(refusing).executeCommandIntent(SESSION, 'compact', {})).toThrow(
      'turns go through the turn port'
    );
    expect(sent).toEqual([]);
  });
});

describe('through the same consent and allowance as a message turn', () => {
  let dorkHome: string;
  let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

  beforeEach(() => {
    dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-compact-usage-'));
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
      dorkosVersion: '0.156.0',
      deliver,
      now: () => new Date('2026-12-19T10:00:00Z'),
    });

  /** Every event name delivered, across flushes. */
  async function delivered(): Promise<string[]> {
    for (let before = -1; before !== deliver.mock.calls.length;) {
      before = deliver.mock.calls.length;
      await flushUsageEvents();
    }
    return deliver.mock.calls.flatMap(([, events]) =>
      (events as Array<{ event: string }>).map((e) => e.event)
    );
  }

  it('sends nothing with sharing off, and the event with sharing on', async () => {
    register(false);
    await compact();
    expect(await delivered()).toEqual([]);

    register(true);
    await compact();
    expect(await delivered()).toEqual(['agent_turn_completed']);
  });

  it('spends the day’s agent_turn_completed allowance, and is dropped once it is spent', async () => {
    register(true);
    // One short of the day's allowance; the compact takes the last place, and the next is dropped.
    for (let i = 0; i < AGENT_TURN_DAILY_CAP - 1; i++) {
      reportUsageEvent({
        event: 'agent_turn_completed',
        properties: {
          runtime: 'codex',
          ending: 'completed',
          duration: '1-5s',
          cacheUsed: false,
          toolCalls: '0',
          toolKinds: [],
        },
      });
    }
    await compact();
    const turns = async () => (await delivered()).filter((name) => name === 'agent_turn_completed');
    expect(await turns()).toHaveLength(AGENT_TURN_DAILY_CAP);
    await compact();
    expect(await turns()).toHaveLength(AGENT_TURN_DAILY_CAP);
  });
});
