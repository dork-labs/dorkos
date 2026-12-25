/**
 * A run's background work, from the runtime's event to the run record (spec
 * `computer-side-starts-alone` §5.1 condition 1 and §5.5, C10-3b; security K3
 * and R4). The producer reports through the real facts sink.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import { reportBackgroundWork } from '../../session/turn-port/background-work.js';
import { requireRecordSink, setTurnFactsSink } from '../../session/turn-port/index.js';
import { createRunBackgroundWork } from '../run-background-work.js';
import { openLocalRecords } from '../records/local-records.js';
import { linkingFactsSink, setLocalRecords } from '../run-bindings.js';
import { RunStore, type TurnRun } from '../run-store.js';

const CHAT = 'chat-demo-1';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';
const STARTED = Date.parse('2026-11-24T12:00:00.000Z');

let db: Db;
let store: RunStore;

/** A run of the chat on Codex, put straight into `status`. */
function runIn(status: RunStatus): TurnRun {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime: 'codex', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const started = (taskId: string, over: Record<string, unknown> = {}): StreamEvent =>
  ({
    type: 'background_task_started',
    data: { taskId, taskType: 'agent', startedAt: STARTED, description: 'Read the docs', ...over },
  }) as StreamEvent;

const registered = (run: TurnRun, taskId: string) =>
  createRunBackgroundWork(db, store).registered(run.id, taskId);

// As this Mac's boot does (`wireRecordPorts`).
setLocalRecords(openLocalRecords);

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => STARTED + 2_000 });
  setTurnFactsSink(linkingFactsSink(db, store));
});

afterEach(() => setTurnFactsSink(undefined));

describe('a run registers its background work as it starts', () => {
  it('keeps the item, with what the runtime said about it', () => {
    const run = runIn('running');
    reportBackgroundWork(run.id, 'codex', started('task-1', { toolUseId: 'call-1' }));
    expect(registered(run, 'task-1')).toMatchObject({
      workKind: 'agent',
      label: 'Read the docs',
      startedAt: STARTED,
      toolUseId: 'call-1',
      subagentSessionId: null,
    });
  });

  it('registers an item once and never overwrites it', () => {
    const run = runIn('started');
    reportBackgroundWork(run.id, 'codex', started('task-1'));
    reportBackgroundWork(run.id, 'codex', started('task-1', { description: 'Something else' }));
    expect(registered(run, 'task-1')?.label).toBe('Read the docs');
  });

  it('ignores every other event', () => {
    const run = runIn('running');
    reportBackgroundWork(run.id, 'codex', {
      type: 'text_delta',
      data: { text: 'hi' },
    } as StreamEvent);
    expect(db.select().from(turnRuns).all()).toHaveLength(1);
    expect(registered(run, 'task-1')).toBeUndefined();
  });
});

describe('a registration that does not hold registers nothing (K3)', () => {
  it.each<[string, () => { run: TurnRun; taskId: string }]>([
    ['an id too long for the record', () => ({ run: runIn('running'), taskId: 'x'.repeat(201) })],
    ['an id outside the record’s characters', () => ({ run: runIn('running'), taskId: 'a b' })],
    ['a run that has ended', () => ({ run: runIn('ended'), taskId: 'task-1' })],
    ['a run still starting', () => ({ run: runIn('starting'), taskId: 'task-1' })],
  ])('%s', (_case, setup) => {
    const { run, taskId } = setup();
    reportBackgroundWork(run.id, 'codex', started(taskId));
    expect(registered(run, taskId)).toBeUndefined();
  });

  it('an actor that is not the run’s', () => {
    const run = runIn('running');
    reportBackgroundWork(run.id, 'opencode', started('task-1'));
    expect(registered(run, 'task-1')).toBeUndefined();
  });

  it('logs only the run and why', () => {
    const run = runIn('ended');
    const warn = vi.spyOn(logger, 'warn');
    reportBackgroundWork(run.id, 'codex', started('task-1'));
    expect(warn).toHaveBeenCalledWith('[runs] a background work record was refused', {
      runId: run.id,
      why: 'a run that is not live',
    });
    warn.mockRestore();
  });
});

describe('a boot with a record producer and no sink that takes records fails, naming it (R4)', () => {
  it('fails with no sink, and passes once the run record is the sink', () => {
    setTurnFactsSink(undefined);
    expect(() => requireRecordSink()).toThrow(/background-work/);
    setTurnFactsSink(linkingFactsSink(db, store));
    expect(() => requireRecordSink()).not.toThrow();
  });
});
