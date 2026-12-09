/**
 * The usage reporter's daily cap (DOR-5002): at most {@link USAGE_DAILY_CAP}
 * usage events per install per UTC day, counted in the funnel record so a
 * restart keeps the count, with the once-a-day events outside it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { FUNNEL_STATE_FILENAME } from '../funnel-state.js';
import {
  USAGE_DAILY_CAP,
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
