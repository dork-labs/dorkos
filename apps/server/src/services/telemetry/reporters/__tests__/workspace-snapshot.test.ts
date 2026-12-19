/**
 * Tests for the daily `workspace_snapshot` (DOR-5072), through the install
 * funnel's day check and the real usage reporter, with a dispatcher double: what
 * reaches the double is what would leave the computer.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getOrCreateTelemetryId,
  markTelemetryIdLinked,
} from '../../../../lib/identity/telemetry-id.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  shutdownUsageReporter,
} from '../usage-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { startInstallFunnel, type FunnelConfig } from '../install-funnel.js';
import type { WorkspaceCounts } from '../workspace-snapshot.js';

const COUNTS: WorkspaceCounts = {
  agents: 12,
  agentsCreated7d: 1,
  rooms: 3,
  directChats: 4,
  roomPeople: 1,
  chatConnections: 1,
  connectedApps: 0,
  schedules: 7,
  beatsOn: 2,
  workQueues: 1,
  miniApps: 60,
  packages: 5,
  workspaces: 21,
  cloudLinked: true,
  tunnelRunning: false,
  pushOn: true,
};

/** What {@link COUNTS} becomes, with the settings below. */
const SNAPSHOT = {
  agents: '6-20',
  agentsCreated7d: '1',
  rooms: '2-5',
  directChats: '2-5',
  roomPeople: '1',
  chatConnections: '1',
  connectedApps: '0',
  schedules: '6-20',
  beatsOn: '2-5',
  workQueues: '1',
  miniApps: '51+',
  packages: '2-5',
  workspaces: '21-50',
  runtimesConfigured: ['claude-code', 'codex'],
  cloudLinked: true,
  tunnelRunning: false,
  pushOn: true,
  onboardingFinished: true,
  autonomyPreset: 'act',
};

const SETTINGS: Record<string, unknown> = {
  runtimes: { codex: { enabled: true }, opencode: { enabled: false }, defaultTrustStop: 'act' },
  onboarding: { completedAt: '2026-10-01T08:00:00Z', dismissedAt: null },
};

const config = {
  get: (key: string) => SETTINGS[key],
  onChange: () => () => {},
} as unknown as FunnelConfig;

interface SentEvent {
  event: string;
  distinctId: string;
  properties: Record<string, unknown>;
}

let dorkHome: string;
let stop: () => void;
let deliverMock: ReturnType<typeof vi.fn<DeliverTelemetry>>;
let usageOn: boolean;
let linked: boolean;
let doeOn: boolean;
let today: Date;

beforeEach(() => {
  vi.useFakeTimers();
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-snapshot-'));
  deliverMock = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  usageOn = true;
  linked = false;
  doeOn = false;
  today = new Date('2026-12-08T09:00:00Z');
  stop = () => {};
});

afterEach(async () => {
  stop();
  await shutdownUsageReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
  vi.useRealTimers();
});

/** Register the real usage reporter and start the funnel with a counts reader. */
function start(readCounts: () => Promise<WorkspaceCounts | null> = async () => COUNTS): void {
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => usageOn,
    isAnalyticsLinkedToAccount: () => linked,
    dorkHome,
    dorkosVersion: '9.9.9',
    deliver: deliverMock,
    flushIntervalMs: 60 * 60 * 1000,
  });
  stop = startInstallFunnel({
    dorkHome,
    config,
    now: () => today,
    checkIntervalMs: 1000,
    snapshotFirstCheckMs: 10,
    readWorkspaceCounts: readCounts,
    doeOn: () => doeOn,
  });
}

/** Run the timers past one check, flush, and return every snapshot handed on. */
async function snapshotsAfter(ms: number): Promise<SentEvent[]> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushUsageEvents();
  return deliverMock.mock.calls
    .flatMap(([, events]) => events as SentEvent[])
    .filter((e) => e.event === 'workspace_snapshot');
}

describe('workspace_snapshot', () => {
  it('sends an unlinked install anonymous, with no $set', async () => {
    start();
    const [snapshot, ...rest] = await snapshotsAfter(20);
    expect(rest).toEqual([]);
    expect(snapshot.properties).toEqual({ ...SNAPSHOT, $process_person_profile: false });
  });

  it('sets the same values on the person for a linked install', async () => {
    linked = true;
    // The account link carried this install's id (DOR-5723).
    await markTelemetryIdLinked(dorkHome, await getOrCreateTelemetryId(dorkHome));
    start();
    const [snapshot] = await snapshotsAfter(20);
    const { $set, $groups, ...properties } = snapshot.properties;
    expect(properties).toEqual(SNAPSHOT);
    expect($set).toEqual(SNAPSHOT);
    expect($groups).toEqual({ install: snapshot.distinctId });
  });

  it('sends at most once per UTC day, and again the next day', async () => {
    start();
    expect(await snapshotsAfter(20)).toHaveLength(1);
    expect(await snapshotsAfter(3000)).toHaveLength(1);
    today = new Date('2026-12-09T00:30:00Z');
    expect(await snapshotsAfter(1000)).toHaveLength(2);
  });

  it('sends nothing while usage is off or a kill switch is set', async () => {
    usageOn = false;
    start();
    expect(await snapshotsAfter(5000)).toEqual([]);
  });

  it('names doe, and counts it in app_started, only when it counts as on', async () => {
    doeOn = true;
    start();
    const [snapshot] = await snapshotsAfter(20);
    expect(snapshot.properties.runtimesConfigured).toEqual(['claude-code', 'codex', 'doe']);
    const started = deliverMock.mock.calls
      .flatMap(([, events]) => events as SentEvent[])
      .find((e) => e.event === 'app_started');
    expect(started?.properties.runtimesConfigured).toBe(3);
  });

  it('tries again the same day after a snapshot was dropped, not the next day', async () => {
    const runtimes = SETTINGS.runtimes;
    // A preset the registry does not list: the reporter refuses the event.
    SETTINGS.runtimes = { ...(runtimes as object), defaultTrustStop: 'made-up' };
    try {
      start();
      expect(await snapshotsAfter(20)).toEqual([]);
    } finally {
      SETTINGS.runtimes = runtimes;
    }
    expect(await snapshotsAfter(1000)).toHaveLength(1);
  });

  it('waits for a later check while the counts are not ready', async () => {
    let ready = false;
    start(async () => (ready ? COUNTS : null));
    expect(await snapshotsAfter(20)).toEqual([]);
    ready = true;
    expect(await snapshotsAfter(1000)).toHaveLength(1);
  });
});
