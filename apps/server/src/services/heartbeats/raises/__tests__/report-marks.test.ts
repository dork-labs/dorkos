/**
 * A report beat that passes on queued lines to another reader keeps the mark of the beats they
 * came from (spec `fewer-asks` §8.2.1): a line from a marked beat, or one with no record of its
 * mark, makes the message hold its reader, whichever chat sends it. Through the real runner,
 * outbox and report queue over a real database, with no turn (a quiet report beat).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { heartbeatBeats, type Db } from '@dorkos/db';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { HeartbeatStore } from '../../heartbeat-store.js';
import { RaiseStore } from '../raise-store.js';
import { BeatOutbox } from '../../outbox.js';
import { BeatRunner, type BeatAgent } from '../../beat-runner.js';
import { resetBeatTurns } from '../../beat-turns.js';

/** Monday 08:00 in New York, an hour before the working day starts. */
const MONDAY_8AM = Date.parse('2026-10-12T12:00:00Z');
/** Monday 09:00 in New York, when the report beat runs. */
const MONDAY_9AM = Date.parse('2026-10-12T13:00:00Z');
const HOURS = resolveWorkingHours({ timezone: 'America/New_York', workingHours: null });
const juno: BeatAgent = {
  id: 'agent-juno',
  name: 'Juno',
  runtime: 'claude-code',
  projectPath: '/a/juno',
};

let db: Db;
let store: HeartbeatStore;
let raises: RaiseStore;
let sends: Array<{ to: string; marked: boolean | undefined }>;

const clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The runner, with a report queue whose only lines are for another agent. */
function runner(): BeatRunner {
  const isAgent = (id: string) => id.startsWith('agent-');
  const presenceOf = () => ({ hours: HOURS, away: null });
  const outbox = new BeatOutbox({
    store,
    raises,
    managerOf: () => 'acct-owner',
    chainPersonOf: () => 'acct-owner',
    isAgent,
    presenceOf,
    postToRoom: () => ({ ok: true }),
    deliverDm: async () => ({ ok: true }),
    deliverNote: async () => ({ ok: true }),
    sendToAgent: async (_agent, _chat, to, _text, marked) => {
      sends.push({ to, marked });
      return { ok: true };
    },
    agentOf: (id) => (id === juno.id ? juno : undefined),
    roomReachesPerson: () => false,
    enabled: () => true,
    clock,
  });
  return new BeatRunner({
    store,
    agents: { list: () => [juno], get: (id) => (id === juno.id ? juno : undefined) },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => HOURS,
    gatherers: {},
    todoPromises: { list: () => [] },
    launcher: {
      launch: async () => ({ status: 'refused', message: 'no turn in a quiet report beat' }),
      isBusy: () => false,
      lastError: () => null,
      rename: async () => undefined,
    },
    outbox,
    readHeartbeat: async () => ({ kind: 'absent' }),
    random: () => 0.5,
    clock,
    reports: { raises, managerOf: () => 'acct-owner', isAgent, presenceOf, nameOf: () => 'Ana' },
  });
}

/** A line for another agent, raised by a beat with this mark on its row. */
function lineFrom(marked: 0 | 1 | null): void {
  db.insert(heartbeatBeats)
    .values({
      id: 'b-line',
      agentId: juno.id,
      startedAt: 'x',
      kind: 'pulse',
      wake: 'timer',
      marked,
    })
    .run();
  raises.queueItem(
    'item-1',
    {
      agentId: juno.id,
      kind: 'raise',
      text: 'Acme is late.',
      toAccount: 'agent-otto',
      beatId: 'b-line',
    },
    new Date().toISOString()
  );
}

/** Run Juno's report beat at the start of the day. */
async function reportBeat(): Promise<void> {
  const r = runner();
  await r.start();
  await vi.advanceTimersByTimeAsync(MONDAY_9AM - MONDAY_8AM);
  for (let at = 0; at < 40; at += 1) await Promise.resolve();
  r.stop();
}

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY_8AM });
  db = createTestDb();
  store = new HeartbeatStore(db);
  raises = new RaiseStore(db);
  sends = [];
});
afterEach(() => {
  resetBeatTurns();
  vi.useRealTimers();
});

describe('a quiet report beat passing on lines to another agent', () => {
  it('holds the reader for a line from a marked beat', async () => {
    lineFrom(1);
    await reportBeat();
    expect(sends).toEqual([{ to: 'agent-otto', marked: true }]);
  });

  it('holds the reader for a line from a beat with no record of its mark', async () => {
    lineFrom(null);
    await reportBeat();
    expect(sends).toEqual([{ to: 'agent-otto', marked: true }]);
  });

  it('passes a line from a clean beat clean', async () => {
    lineFrom(0);
    await reportBeat();
    expect(sends).toEqual([{ to: 'agent-otto', marked: false }]);
  });
});
