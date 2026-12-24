/**
 * A beat's mark is kept on its row, and a later beat that reads what it raised starts marked
 * (spec `fewer-asks` §8.2.1): from a marked beat as an unknown source, from a beat with no record
 * of its mark as one named apart. Through the real runner over a real database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { heartbeatBeats, type Db } from '@dorkos/db';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { HeartbeatStore } from '../../heartbeat-store.js';
import { BeatRunner, type BeatAgent, type BeatOutboxPort } from '../../beat-runner.js';
import type { BeatLaunchRequest, BeatTurnLauncher } from '../../beat-launch.js';
import { endBeatTurn, resetBeatTurns } from '../../beat-turns.js';
import type { Change } from '../../gatherers/index.js';
import type { OpenRaise } from '../../beat-prompt.js';

const MONDAY_10AM = Date.parse('2026-10-12T14:00:00Z');
const HOURS = resolveWorkingHours({ timezone: 'America/New_York', workingHours: null });
const juno: BeatAgent = {
  id: 'agent-juno',
  name: 'Juno',
  runtime: 'claude-code',
  projectPath: '/agents/juno',
};
const WORK: Change = {
  gatherer: 'addressed',
  key: 'room-entry:e1',
  summary: 'Someone wrote to you directly (room r1).',
  at: '2026-10-12T13:55:00Z',
  signal: 'unanswered',
};

let db: Db;
let store: HeartbeatStore;
let launched: BeatLaunchRequest[];
let openRaises: OpenRaise[];
/** Whether the next beat's turn reads outside words before it ends. */
let turnMarked: boolean;
let ids = 0;

const outbox: BeatOutboxPort = {
  accept: async ({ raises }) => raises.length,
  resolve: () => undefined,
  openRaises: () => openRaises,
  raiseFailing: async () => undefined,
  deliverReport: async () => undefined,
};

/** A launcher whose turn ends the beat at once, marked or not. */
const launcher: BeatTurnLauncher = {
  async launch(request) {
    launched.push(request);
    queueMicrotask(() => {
      endBeatTurn(request.sessionId, { summary: 'Checked.' }, turnMarked);
      request.onSettled('ok');
    });
    return { status: 'started', sessionId: request.sessionId };
  },
  isBusy: () => false,
  lastError: () => null,
  rename: async () => undefined,
};

/** A triage that puts every change in the next report: the beat runs no turn. */
const queueAll = {
  triage: async () => ({ decision: 'queue' as const, why: 'It can wait.', record: '{}' }),
  queue: () => undefined,
};

/** One beat with work to do, start to finish; `queued` triages it into the next report. */
async function beat(work: Change = WORK, queued = false): Promise<void> {
  const runner = new BeatRunner({
    store,
    agents: { list: () => [juno], get: (id) => (id === juno.id ? juno : undefined) },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => HOURS,
    gatherers: { addressed: async () => [work] },
    ...(queued ? { triage: queueAll } : {}),
    todoPromises: { list: () => [] },
    launcher,
    outbox,
    readHeartbeat: async () => ({ kind: 'absent' }),
    random: () => 0.5,
    mintId: () => `id-${++ids}`,
  });
  const done = runner.wake(juno.id, { wake: 'event:room-mention' });
  for (let at = 0; at < 20; at += 1) await Promise.resolve();
  await done;
}

/** A raise an earlier beat delivered, from a beat row with this mark. */
function earlierRaise(marked: 0 | 1 | null): void {
  db.insert(heartbeatBeats)
    .values({
      id: 'b-earlier',
      agentId: juno.id,
      startedAt: 'x',
      kind: 'pulse',
      wake: 'timer',
      marked,
    })
    .run();
  openRaises = [{ key: 'invoice:acme', text: 'Acme is late.', beatId: 'b-earlier' }];
}

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY_10AM });
  db = createTestDb();
  store = new HeartbeatStore(db);
  launched = [];
  openRaises = [];
  turnMarked = false;
  ids = 0;
});
afterEach(() => {
  resetBeatTurns();
  vi.useRealTimers();
});

/** The beat row the runner opened, not the earlier one. */
const thisBeat = () =>
  db
    .select()
    .from(heartbeatBeats)
    .all()
    .find((row) => row.id !== 'b-earlier');

describe("a beat's mark on its row", () => {
  it('is kept when its turn read outside words, and clean when it did not', async () => {
    turnMarked = true;
    await beat();
    expect(thisBeat()?.marked).toBe(1);
    db.delete(heartbeatBeats).run();
    turnMarked = false;
    await beat();
    expect(thisBeat()?.marked).toBe(0);
  });
});

describe('a beat that reads what an earlier beat raised', () => {
  it('starts marked after a marked raise, as an unknown source', async () => {
    earlierRaise(1);
    await beat();
    expect(launched[0]?.carriedMarks).toEqual({ outsider: true });
    expect(launched[0]?.startSources).toEqual([{ kind: 'unknown' }]);
  });

  it('starts marked after a raise from before marks were kept, named apart', async () => {
    earlierRaise(null);
    await beat();
    expect(launched[0]?.carriedMarks).toEqual({ outsider: true });
    expect(launched[0]?.startSources).toEqual([
      { kind: 'unknown', reason: 'pre-upgrade-beat-record' },
    ]);
  });

  it('stays clean after a clean raise', async () => {
    earlierRaise(0);
    await beat();
    expect(launched[0]?.carriedMarks).toBeUndefined();
    expect(launched[0]?.startSources).toBeUndefined();
  });
});

describe('a beat that queues what it gathered for the next report', () => {
  it('is marked when a change it queued was written by a marked turn', async () => {
    await beat({ ...WORK, marks: { outsider: true } }, true);
    expect(launched).toEqual([]);
    expect(thisBeat()?.marked).toBe(1);
  });

  it('stays unmarked when what it queued was clean', async () => {
    await beat(WORK, true);
    expect(thisBeat()?.marked).toBe(0);
  });
});
