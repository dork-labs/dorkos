/**
 * The usage reporter's daily cap (DOR-5002): at most {@link USAGE_DAILY_CAP}
 * usage events per install per UTC day, counted in the funnel record so a
 * restart keeps the count, with the once-a-day and rare lifecycle events
 * outside it, and `server_restarted` on its own allowance.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { FUNNEL_STATE_FILENAME } from '../funnel-state.js';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';

import {
  AGENT_TURN_DAILY_CAP,
  SERVER_RESTARTED_DAILY_CAP,
  TELEMETRY_CHOICE_DAILY_CAP,
  USAGE_DAILY_CAP,
} from '../usage-allowances.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';

let dorkHome: string;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;
let now: Date;

/** Register (or re-register, as a restart would) the reporter. */
function register(): void {
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => true,
    dorkHome,
    dorkosVersion: '0.147.0',
    deliver,
    now: () => now,
  });
}

/** Report `n` capped events. */
function reportSessions(n: number): void {
  for (let i = 0; i < n; i++) {
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
  }
}

/** Every event name handed to the dispatcher, across flushes. */
async function sentNames(): Promise<string[]> {
  while ((await flushOnce()) > 0) {
    // Drain: a flush sends at most one batch.
  }
  return deliver.mock.calls.flatMap(([, events]) =>
    (events as Array<{ event: string }>).map((e) => e.event)
  );
}

async function flushOnce(): Promise<number> {
  const before = deliver.mock.calls.length;
  await flushUsageEvents();
  return deliver.mock.calls.length - before;
}

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-usage-cap-'));
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  now = new Date('2026-12-09T10:00:00Z');
});

afterEach(async () => {
  await shutdownUsageReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('usage reporter daily cap', () => {
  it('sends the first 60 events of a UTC day and drops the 61st', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP + 1);
    expect(await sentNames()).toHaveLength(USAGE_DAILY_CAP);
  });

  it('always lets the once-a-day events through', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP);
    reportUsageEvent({ event: 'instance_active', properties: {} });
    reportSessions(1);
    expect((await sentNames()).filter((n) => n === 'instance_active')).toHaveLength(1);
    expect((await sentNames()).filter((n) => n === 'session_created')).toHaveLength(
      USAGE_DAILY_CAP
    );
  });

  it('keeps the count across a restart', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP - 1);
    await shutdownUsageReporter();
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state).toMatchObject({ capDay: '2026-12-09', capCount: USAGE_DAILY_CAP - 1 });

    deliver.mockClear();
    register();
    reportSessions(2);
    expect(await sentNames()).toHaveLength(1);
  });

  it('starts again at zero on a new UTC day', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP + 1);
    await sentNames();
    deliver.mockClear();

    now = new Date('2026-12-10T00:00:01Z');
    reportSessions(2);
    expect(await sentNames()).toHaveLength(2);
  });

  it('sends nothing about a dropped event', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP + 5);
    const names = await sentNames();
    expect(new Set(names)).toEqual(new Set(['session_created']));
  });
});

/** One of each event that is outside every allowance. */
const EXEMPT: TelemetryEventInput[] = [
  { event: 'app_updated', properties: { from: '0.146.0', to: '0.147.0', channel: 'npm' } },
  { event: 'onboarding_step_completed', properties: { step: 'power' } },
  { event: 'onboarding_completed', properties: {} },
  {
    event: 'workspace_snapshot',
    properties: {
      agents: '6-20',
      agentsCreated7d: '1',
      rooms: '2-5',
      directChats: '2-5',
      roomPeople: '1',
      chatConnections: '1',
      connectedApps: '2-5',
      schedules: '2-5',
      beatsOn: '1',
      workQueues: '0',
      miniApps: '1',
      packages: '2-5',
      workspaces: '1',
      runtimesConfigured: ['claude-code', 'codex'],
      cloudLinked: true,
      tunnelRunning: false,
      pushOn: true,
      onboardingFinished: true,
      autonomyPreset: 'autonomy',
    },
  },
];

/** Report `n` restarts. */
function reportRestarts(n: number): void {
  for (let i = 0; i < n; i++) {
    reportUsageEvent({ event: 'server_restarted', properties: { reason: 'unclean' } });
  }
}

describe('events outside the shared cap', () => {
  it.each(EXEMPT.map((input) => [input.event, input] as const))(
    'still sends %s after the cap is spent',
    async (name, input) => {
      register();
      reportSessions(USAGE_DAILY_CAP + 1);
      reportUsageEvent(input);
      const names = await sentNames();
      expect(names.filter((n) => n === name)).toHaveLength(1);
      expect(names.filter((n) => n === 'session_created')).toHaveLength(USAGE_DAILY_CAP);
    }
  );

  it('gives server_restarted its own ceiling, apart from the shared cap', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP);
    reportRestarts(SERVER_RESTARTED_DAILY_CAP + 1);
    const names = await sentNames();
    expect(names.filter((n) => n === 'server_restarted')).toHaveLength(SERVER_RESTARTED_DAILY_CAP);
    expect(names.filter((n) => n === 'session_created')).toHaveLength(USAGE_DAILY_CAP);
  });

  it('keeps both counts across a restart and starts both again on a new UTC day', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP - 1);
    reportRestarts(SERVER_RESTARTED_DAILY_CAP - 1);
    await shutdownUsageReporter();
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state).toMatchObject({
      capDay: '2026-12-09',
      capCount: USAGE_DAILY_CAP - 1,
      restartCapDay: '2026-12-09',
      restartCapCount: SERVER_RESTARTED_DAILY_CAP - 1,
    });

    deliver.mockClear();
    register();
    reportSessions(2);
    reportRestarts(2);
    let names = await sentNames();
    expect(names.filter((n) => n === 'session_created')).toHaveLength(1);
    expect(names.filter((n) => n === 'server_restarted')).toHaveLength(1);

    deliver.mockClear();
    now = new Date('2026-12-10T00:00:01Z');
    reportSessions(2);
    reportRestarts(2);
    names = await sentNames();
    expect(names.filter((n) => n === 'session_created')).toHaveLength(2);
    expect(names.filter((n) => n === 'server_restarted')).toHaveLength(2);
  });
});

/** Report `n` turn-ons of sharing. */
function reportChoices(n: number): void {
  for (let i = 0; i < n; i++) {
    reportUsageEvent({
      event: 'telemetry_choice_made',
      properties: { surface: 'settings', regionGated: false },
    });
  }
}

describe('telemetry_choice_made allowance', () => {
  it('sends 3 a day apart from the shared cap, and drops the 4th', async () => {
    register();
    reportSessions(USAGE_DAILY_CAP);
    reportChoices(TELEMETRY_CHOICE_DAILY_CAP + 1);
    const names = await sentNames();
    expect(names.filter((n) => n === 'telemetry_choice_made')).toHaveLength(
      TELEMETRY_CHOICE_DAILY_CAP
    );
    expect(names.filter((n) => n === 'session_created')).toHaveLength(USAGE_DAILY_CAP);
  });

  it('keeps its count across a restart and starts again on a new UTC day', async () => {
    register();
    reportChoices(TELEMETRY_CHOICE_DAILY_CAP);
    await shutdownUsageReporter();
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state).toMatchObject({
      choiceCapDay: '2026-12-09',
      choiceCapCount: TELEMETRY_CHOICE_DAILY_CAP,
    });

    deliver.mockClear();
    register();
    reportChoices(1);
    expect(await sentNames()).toEqual([]);

    now = new Date('2026-12-10T00:00:01Z');
    reportChoices(1);
    expect(await sentNames()).toEqual(['telemetry_choice_made']);
  });
});

/** Report `n` agent turns. */
function reportTurns(n: number): void {
  for (let i = 0; i < n; i++) {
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
}

describe('agent_turn_completed allowance', () => {
  it('sends 100 a day apart from the shared cap, and drops the 101st', async () => {
    register();
    reportTurns(AGENT_TURN_DAILY_CAP + 1);
    reportSessions(USAGE_DAILY_CAP);
    const names = await sentNames();
    expect(names.filter((n) => n === 'agent_turn_completed')).toHaveLength(AGENT_TURN_DAILY_CAP);
    expect(names.filter((n) => n === 'session_created')).toHaveLength(USAGE_DAILY_CAP);
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state).toMatchObject({ turnCapDay: '2026-12-09', turnCapCount: AGENT_TURN_DAILY_CAP });
  });
});
