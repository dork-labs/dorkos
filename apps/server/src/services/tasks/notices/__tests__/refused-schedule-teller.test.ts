/**
 * When somebody hears that a schedule keeps being refused a tool, and who
 * (DOR-4545): the second refusal in a row, or the first when the schedule won't
 * run again within about a day; once per problem; the agent when it can act,
 * else the person. Real task store and SQLite; the ways of telling are recorded.
 * What is told, and that it survives a restart, is
 * `startup/steps/capability-wiring/schedules/__tests__/refused-schedules.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, pulseSchedules, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TaskRunStatus } from '@dorkos/shared/types';
import type { RefusalRef, RefusedScheduleWake } from '../../../runs/effects/refused-schedule.js';
import {
  RefusedScheduleTeller,
  type RefusedScheduleTellerDeps,
} from '../refused-schedule-teller.js';
import { failedStreakOf } from '../../history/failed-streak.js';
import { TaskStore } from '../../task-store.js';

const AGENT = 'agent-sample';

let db: Db;
let store: TaskStore;
let agentTold: RefusedScheduleWake[];
let personTold: RefusalRef[];

/** Wire the teller over the store, as a boot does. */
function wire(over: Partial<RefusedScheduleTellerDeps> = {}): void {
  store = new TaskStore(db);
  new RefusedScheduleTeller({
    db,
    store,
    agentCanAct: () => true,
    wakesSince: () => 0,
    startedBy: () => null,
    launchOrigin: () => null,
    wakeAgent: (wake) => agentTold.push(wake),
    tellPerson: (ref) => personTold.push(ref),
    ...over,
  }).observe();
}

function schedule(over: Partial<Parameters<TaskStore['createTask']>[0]> = {}) {
  return store.createTask({
    name: 'nightly-sweep',
    description: 'test',
    prompt: 'test',
    filePath: `/demo/tasks/${crypto.randomUUID()}/SKILL.md`,
    cron: '0 3 * * *',
    timezone: 'America/Chicago',
    agentId: AGENT,
    ...over,
  });
}

/** One run of a schedule, ended. */
function ends(
  taskId: string,
  status: TaskRunStatus,
  over: Parameters<TaskStore['updateRun']>[1] = {}
) {
  // Run ids sort by time, so each run gets a moment of its own.
  vi.advanceTimersByTime(1);
  const run = store.createRun(taskId, 'scheduled');
  store.updateRun(run.id, {
    status,
    ...(status === 'needs_attention' ? { refusedTools: ['Bash'] } : {}),
    ...over,
  });
  return run;
}
const refused = (taskId: string) => ends(taskId, 'needs_attention');
const told = () => [agentTold.length, personTold.length];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-10T08:05:00Z'));
  db = createTestDb();
  agentTold = [];
  personTold = [];
  wire();
});

afterEach(() => vi.useRealTimers());

describe('when somebody is told', () => {
  it.each([
    ['an hourly schedule', { cron: '0 * * * *' }, '2026-06-10T08:05:00Z', 2],
    ['a daily one', {}, '2026-06-10T08:05:00Z', 2],
    // 03:05 on Oct 31: the clocks go back that night, so the next run is 25 hours off.
    ['a daily one on the day the clocks change', {}, '2026-10-31T08:05:00Z', 2],
    ['a weekday one on a Friday', { cron: '0 3 * * 1-5' }, '2026-06-12T08:05:00Z', 1],
    ['a weekly one', { cron: '0 3 * * 1' }, '2026-06-10T08:05:00Z', 1],
    ['one with no timer', { cron: null }, '2026-06-10T08:05:00Z', 1],
  ])('%s: at refusal %#', (_name, over, at, due) => {
    vi.setSystemTime(new Date(at));
    const task = schedule(over);
    for (let n = 1; n <= 4; n += 1) {
      refused(task.id);
      expect(agentTold).toHaveLength(n >= due ? 1 : 0);
    }
    expect(personTold).toEqual([]);
  });

  it('a one-time schedule: at its only refusal, whatever its row says of a timer', () => {
    const task = schedule();
    store.runControls.set(task.id, { runOnce: true });
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('a run that does its job ends the problem; a later one is told about again', () => {
    const task = schedule();
    refused(task.id);
    ends(task.id, 'completed');
    refused(task.id);
    expect(told()).toEqual([0, 0]);
    refused(task.id);
    ends(task.id, 'completed');
    refused(task.id);
    refused(task.id);
    expect(told()).toEqual([2, 0]);
    expect(agentTold[0]!.problemId).not.toBe(agentTold[1]!.problemId);
  });

  it('an older run that ends well after a newer refusal does not end the problem', () => {
    const task = schedule();
    const slow = store.createRun(task.id, 'scheduled');
    refused(task.id);
    store.updateRun(slow.id, { status: 'completed' });
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('a refusal older than a run that already did its job starts no problem', () => {
    const task = schedule({ cron: '0 3 * * 1' });
    const slow = store.createRun(task.id, 'scheduled');
    ends(task.id, 'completed');
    store.updateRun(slow.id, { status: 'needs_attention', refusedTools: ['Bash'] });
    expect(told()).toEqual([0, 0]);
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('nor does it count toward one that began since', () => {
    const task = schedule();
    const slow = store.createRun(task.id, 'scheduled');
    ends(task.id, 'completed');
    refused(task.id);
    store.updateRun(slow.id, { status: 'needs_attention', refusedTools: ['Bash'] });
    expect(told()).toEqual([0, 0]);
  });

  it('neither an edit nor a failed, stopped or skipped run ends it or counts toward it', () => {
    const task = schedule();
    refused(task.id);
    ends(task.id, 'failed', { error: 'sample error' });
    ends(task.id, 'cancelled');
    ends(task.id, 'skipped');
    expect(told()).toEqual([0, 0]);
    store.updateTask(task.id, { prompt: 'something else' });
    refused(task.id);
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('counts across a restart, and tells nobody twice after one', () => {
    const task = schedule();
    refused(task.id);
    wire();
    refused(task.id);
    expect(told()).toEqual([1, 0]);
    wire();
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('keeps the count when history is pruned', () => {
    const task = schedule();
    refused(task.id);
    db.$client.prepare('DELETE FROM pulse_runs').run();
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('tells nobody about a schedule that is off, until it is on and refused again', () => {
    const task = schedule();
    store.updateTask(task.id, { enabled: false });
    refused(task.id);
    refused(task.id);
    expect(told()).toEqual([0, 0]);
    store.updateTask(task.id, { enabled: true });
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('starts the count again when the stored one cannot be read', () => {
    const task = schedule();
    db.update(pulseSchedules)
      .set({ refusalProblem: '{"id":7' })
      .where(eq(pulseSchedules.id, task.id))
      .run();
    refused(task.id);
    expect(told()).toEqual([0, 0]);
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });
});

describe('who is told', () => {
  /** Two refusals of a schedule under these conditions: who heard. */
  function heardWhen(
    deps: Partial<RefusedScheduleTellerDeps>,
    over: Parameters<typeof schedule>[0] = {}
  ): number[] {
    wire(deps);
    const task = schedule(over);
    refused(task.id);
    refused(task.id);
    return told();
  }

  it('the person alone, when no agent can act', () => {
    expect(heardWhen({}, { agentId: null })).toEqual([0, 1]);
    expect(heardWhen({ agentCanAct: () => false })).toEqual([0, 2]);
  });

  it('the person alone, for a run held because its file changed', () => {
    const task = schedule();
    refused(task.id);
    ends(task.id, 'needs_attention', { cappedAt: 'dontAsk' });
    expect(told()).toEqual([0, 1]);
  });

  it('the person alone, at the first refusal, for a run somebody started by hand while it was off', () => {
    const task = schedule();
    store.updateTask(task.id, { enabled: false });
    for (let i = 0; i < 2; i += 1) {
      const run = store.createRun(task.id, 'manual');
      store.updateRun(run.id, { status: 'needs_attention', refusedTools: ['Bash'] });
      expect(told()).toEqual([0, 1]);
    }
  });

  it('the person alone, once an agent has had its day’s share', () => {
    const since: number[] = [];
    const wakesSince = (_agent: string, from: number) => {
      since.push(from);
      return 10;
    };
    expect(heardWhen({ wakesSince })).toEqual([0, 1]);
    expect(since).toEqual([Date.parse('2026-06-10T00:00:00Z')]);
    expect(heardWhen({ wakesSince: () => 10 - 1 })).toEqual([1, 1]);
  });

  it('the person alone, for a schedule such a turn made, or a chat it started', () => {
    const launchOrigin = (chat: string) => (chat === 'told-chat' ? 'refused-schedule' : null);
    const startedBy = (chat: string) => (chat === 'its-spin-off' ? 'told-chat' : null);
    const deps = { launchOrigin, startedBy };
    expect(heardWhen(deps, { proposedBySessionId: 'told-chat' })).toEqual([0, 1]);
    expect(heardWhen(deps, { proposedBySessionId: 'its-spin-off' })).toEqual([0, 2]);
    expect(heardWhen(deps, { proposedBySessionId: 'another-chat' })).toEqual([1, 2]);
  });
});

describe('beside the run’s own ending', () => {
  it('telling that throws leaves the run ended and nothing else saved, so the next refusal tries again', () => {
    wire({
      wakeAgent: () => {
        throw new Error('the outbox is full');
      },
    });
    const task = schedule({ cron: '0 3 * * 1' });
    const run = refused(task.id);
    expect(store.getRun(run.id)?.status).toBe('needs_attention');
    wire();
    refused(task.id);
    expect(told()).toEqual([1, 0]);
  });

  it('does not make the failure after an untold refusal look like old news', () => {
    const task = schedule();
    refused(task.id);
    ends(task.id, 'failed', { error: 'sample error' });
    expect(failedStreakOf(store, task.id)).toBe(1);
    ends(task.id, 'failed', { error: 'sample error' });
    expect(failedStreakOf(store, task.id)).toBe(2);
    ends(task.id, 'completed');
    expect(failedStreakOf(store, task.id)).toBe(0);
  });
});
