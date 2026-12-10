/**
 * A stalled lane sets the beat cadence like an open to-do (DOR-5154): an agent whose spin-off
 * went quiet is checked within half an hour, off hours and with no to-do open, and only until
 * every nudge for that stall has been due.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { HeartbeatStore } from '../heartbeat-store.js';
import { BeatRunner, FILE_SCAN_MS, type BeatAgent } from '../beat-runner.js';
import { BEAT_INTERVALS } from '../beat-scheduler.js';
import { parseHeartbeatText, hashFrontmatter, type HeartbeatFileRead } from '../heartbeat-file.js';
import { lanesPending, type OpenLane, type OpenWorkReader } from '../gatherers/open-work.js';

/** Saturday 03:00 in New York: outside working hours, where the beat is every 2 hours. */
const SATURDAY_3AM = Date.parse('2026-10-17T07:00:00Z');
const MINUTE = 60_000;

const juno: BeatAgent = {
  id: 'agent-juno',
  name: 'Juno',
  runtime: 'claude-code',
  projectPath: '/agents/juno',
};

const LANE: OpenLane = { sessionId: 'lane-ember', startedAt: '2026-10-16T00:00:00Z' };

let store: HeartbeatStore;
let lanes: OpenLane[];
let lastActive: number | undefined;

/** The lanes Juno started, quiet since `lastActive`. */
const reader: OpenWorkReader = {
  lanesOf: async () => lanes,
  isRunning: () => false,
  lastActiveAt: () => lastActive,
  agentActivity: () => undefined,
  watchingSince: () => SATURDAY_3AM - 48 * 60 * MINUTE,
};

/** `wake: timed`, as read from HEARTBEAT.md. */
function timedFile(): HeartbeatFileRead {
  const parsed = parseHeartbeatText('---\nwake: timed\n---\n');
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    kind: 'valid',
    frontmatter: parsed.frontmatter,
    body: parsed.body,
    hash: hashFrontmatter(parsed.frontmatter),
    mtimeMs: 1,
  };
}

/** A runner for Juno with no open to-dos, over the real lane rule. */
function runner(): BeatRunner {
  return new BeatRunner({
    store,
    agents: { list: () => [juno], get: (id) => (id === juno.id ? juno : undefined) },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => resolveWorkingHours({ timezone: 'America/New_York', workingHours: null }),
    gatherers: {},
    todoPromises: { list: () => [] },
    launcher: {} as never,
    outbox: {} as never,
    lanesPending: (agent, at) => lanesPending(agent, at, reader, new Set()),
    readHeartbeat: async () => timedFile(),
    random: () => 0.5,
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
}

/** Minutes until Juno's next timed beat. */
function minutesToNextBeat(r: BeatRunner): number | undefined {
  const at = r.nextBeatAt(juno.id)?.getTime();
  return at === undefined ? undefined : (at - Date.now()) / MINUTE;
}

beforeEach(() => {
  vi.useFakeTimers({ now: SATURDAY_3AM });
  store = new HeartbeatStore(createTestDb());
  lanes = [];
  lastActive = undefined;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a stalled lane and no to-dos', () => {
  it('is checked within 30 minutes, off hours too', async () => {
    // Purpose: fails if a quiet lane with no to-do waits out the 2-hour off-hours beat.
    lanes = [LANE];
    lastActive = SATURDAY_3AM - 40 * MINUTE;
    const r = runner();
    await r.start();
    await r.refreshAgent(juno.id);
    expect(minutesToNextBeat(r)).toBe(BEAT_INTERVALS.openWork / MINUTE);
    r.stop();
  });

  it('stops setting the cadence once every nudge for the stall has been due', async () => {
    lanes = [LANE];
    lastActive = SATURDAY_3AM - 3 * 60 * MINUTE;
    const r = runner();
    await r.start();
    await r.refreshAgent(juno.id);
    expect(minutesToNextBeat(r)).toBe(BEAT_INTERVALS.offHours / MINUTE);
    r.stop();
  });

  it('pulls a far beat in when a lane appears after it was armed, and only once', async () => {
    const r = runner();
    await r.start();
    await r.refreshAgent(juno.id);
    expect(minutesToNextBeat(r)).toBe(BEAT_INTERVALS.offHours / MINUTE);

    lanes = [LANE];
    lastActive = SATURDAY_3AM;
    await vi.advanceTimersByTimeAsync(FILE_SCAN_MS);
    const pulledIn = r.nextBeatAt(juno.id)?.getTime();
    expect(minutesToNextBeat(r)).toBe(BEAT_INTERVALS.openWork / MINUTE);

    // The next scan leaves it be: a lane that stays quiet never keeps pushing the beat back.
    await vi.advanceTimersByTimeAsync(FILE_SCAN_MS);
    expect(r.nextBeatAt(juno.id)?.getTime()).toBe(pulledIn);
    r.stop();
  });
});

describe('the scan, with a lane quiet', () => {
  it.each([
    ['three failed beats in a row', () => store.patchState(juno.id, { consecutiveFailures: 3 })],
    [
      'an asked-for hourly pace',
      () =>
        store.patchState(juno.id, {
          pace: JSON.stringify({
            everyMinutes: 60,
            untilIso: new Date(SATURDAY_3AM + 24 * 60 * MINUTE).toISOString(),
          }),
        }),
    ],
  ])('never moves a beat later under %s', async (_name, slowDown) => {
    // Purpose: fails if each scan re-arms a slower cadence's beat and it never fires.
    slowDown();
    const r = runner();
    await r.start();
    await r.refreshAgent(juno.id);
    const armed = r.nextBeatAt(juno.id)!.getTime();

    lanes = [LANE];
    lastActive = SATURDAY_3AM;
    await vi.advanceTimersByTimeAsync(FILE_SCAN_MS);
    await vi.advanceTimersByTimeAsync(FILE_SCAN_MS);
    expect(r.nextBeatAt(juno.id)!.getTime()).toBeLessThanOrEqual(armed);
    r.stop();
  });
});
