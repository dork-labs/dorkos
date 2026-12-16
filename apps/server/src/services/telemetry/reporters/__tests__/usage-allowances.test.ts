/**
 * The chatty and rare allowances: a busy day of chatting must not drop the
 * rare product events the dashboards count one by one, and a runaway loop of
 * rare events must still stay bounded. Drops are logged once a day at info.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';

import { logger } from '../../../../lib/logger.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { FUNNEL_STATE_FILENAME } from '../funnel-state.js';
import {
  CHATTY_DAILY_CAP,
  RARE_DAILY_CAP,
  RARE_EVENTS,
  USAGE_DAILY_CAP,
} from '../usage-allowances.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';

/** One valid input for each rare event. */
const RARE: Record<string, TelemetryEventInput> = {
  agent_created: { event: 'agent_created', properties: { template: 'blank', runtime: 'codex' } },
  agent_paused: { event: 'agent_paused', properties: {} },
  room_created: { event: 'room_created', properties: { members: '2-5' } },
  schedule_created: {
    event: 'schedule_created',
    properties: { cadence: 'daily', target: 'agent' },
  },
  connection_granted: { event: 'connection_granted', properties: { app: 'github', level: 'read' } },
  connection_removed: { event: 'connection_removed', properties: {} },
  mcp_server_added: { event: 'mcp_server_added', properties: { scope: 'local' } },
  extension_installed: { event: 'extension_installed', properties: { source: 'marketplace' } },
};

const MESSAGE: TelemetryEventInput = {
  event: 'message_sent',
  properties: { surface: 'app', hasAttachment: false },
};
const CHAT_OPENED: TelemetryEventInput = { event: 'chat_opened', properties: { kind: 'room' } };
const SESSION: TelemetryEventInput = { event: 'session_created', properties: { runtime: 'codex' } };

let dorkHome: string;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;
let now: Date;
let info: ReturnType<typeof vi.spyOn>;

/** Register the reporter on the test clock. */
function register(): void {
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => true,
    dorkHome,
    dorkosVersion: '0.153.0',
    deliver,
    now: () => now,
  });
}

/** Report `input` `n` times. */
function report(input: TelemetryEventInput, n: number): void {
  for (let i = 0; i < n; i++) reportUsageEvent(input);
}

/** Every event name handed to the dispatcher so far, draining the queue. */
async function sentNames(): Promise<string[]> {
  for (;;) {
    const before = deliver.mock.calls.length;
    await flushUsageEvents();
    if (deliver.mock.calls.length === before) break;
  }
  return deliver.mock.calls.flatMap(([, events]) =>
    (events as Array<{ event: string }>).map((e) => e.event)
  );
}

/** How many of `name` were sent. */
function count(names: string[], name: string): number {
  return names.filter((n) => n === name).length;
}

/** The drop-tally lines logged so far. */
function dropLines(): string[] {
  return info.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.includes('over the daily allowances'));
}

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-usage-allowances-'));
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  now = new Date('2026-12-15T00:30:00Z');
  info = vi.spyOn(logger, 'info');
});

afterEach(async () => {
  await shutdownUsageReporter();
  info.mockRestore();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('the chatty allowance', () => {
  it('caps message_sent and chat_opened together, apart from the shared allowance', async () => {
    register();
    report(MESSAGE, CHATTY_DAILY_CAP);
    report(CHAT_OPENED, 5);
    report(SESSION, 1);
    const names = await sentNames();
    expect(count(names, 'message_sent') + count(names, 'chat_opened')).toBe(CHATTY_DAILY_CAP);
    expect(count(names, 'session_created')).toBe(1);
  });
});

describe('the rare allowance', () => {
  it('covers every rare event', () => {
    expect(new Set(Object.keys(RARE))).toEqual(new Set(RARE_EVENTS));
  });

  it.each(Object.entries(RARE))(
    'still sends %s after the chatty and shared allowances are spent',
    async (name, input) => {
      register();
      report(MESSAGE, CHATTY_DAILY_CAP + 50);
      report(SESSION, USAGE_DAILY_CAP + 1);
      reportUsageEvent(input);
      expect(count(await sentNames(), name)).toBe(1);
    }
  );

  it('drops rare events past their own small allowance and counts the drops', async () => {
    register();
    report(RARE.agent_created!, RARE_DAILY_CAP + 2);
    expect(count(await sentNames(), 'agent_created')).toBe(RARE_DAILY_CAP);
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state).toMatchObject({ rareCapDay: '2026-12-15', rareCapCount: RARE_DAILY_CAP });

    await shutdownUsageReporter();
    expect(dropLines()).toEqual([
      '[Telemetry] Usage events over the daily allowances on 2026-12-15: rare 2',
    ]);
  });

  it('keeps its count across a restart and starts again on a new UTC day', async () => {
    register();
    report(RARE.room_created!, RARE_DAILY_CAP);
    await shutdownUsageReporter();
    deliver.mockClear();

    register();
    report(RARE.room_created!, 1);
    expect(await sentNames()).toEqual([]);

    now = new Date('2026-12-16T00:00:01Z');
    report(RARE.room_created!, 1);
    expect(await sentNames()).toEqual(['room_created']);
  });
});

describe('the daily drop log', () => {
  it('logs one line per UTC day, by allowance, once the day is over', async () => {
    register();
    report(MESSAGE, CHATTY_DAILY_CAP + 3);
    report(SESSION, USAGE_DAILY_CAP + 1);
    await sentNames();
    expect(dropLines()).toEqual([]);

    now = new Date('2026-12-16T00:00:30Z');
    await flushUsageEvents();
    await flushUsageEvents();
    expect(dropLines()).toEqual([
      '[Telemetry] Usage events over the daily allowances on 2026-12-15: chatty 3, usage 1',
    ]);
  });
});
