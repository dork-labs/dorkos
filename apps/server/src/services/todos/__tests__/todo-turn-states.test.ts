/**
 * Where each open to-do's run stands, as its To-dos list row shows it (DOR-5705): running while
 * its run is live, waiting its turn or held (each with why, read now), ran, the agent's own, or
 * never started.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db, TodoRow } from '@dorkos/db';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { TodoService } from '../todo-service.js';
import { TodoStore } from '../todo-store.js';
import { TodoTurns } from '../todo-turns.js';
import type { TodoActor } from '../todo-authority.js';
import { todoRunsOf } from '../turns/todo-turn-states.js';
import { runnerSeams, type RunnerWorld } from './todo-turn-fixture.js';

const START = new Date('2026-12-14T09:00:00.000Z');
const PERSON: TodoActor = { kind: 'person', proven: true };
const toA = { kind: 'agent', agentId: 'agent-a' } as const;
const AGENT_A: TodoActor = {
  kind: 'agent',
  agentId: 'agent-a',
  level: { asks: 'never', reach: 'everything' },
  marks: {},
};

describe('where an agent’s to-dos stand', () => {
  let db: Db;
  let world: RunnerWorld;
  let paused: Set<string>;
  let turns: TodoTurns;
  let todos: TodoService;
  let pending: Promise<unknown>[];
  let store: TodoStore;

  beforeEach(() => {
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    const seams = runnerSeams(db);
    world = seams.world;
    paused = new Set();
    pending = [];
    let chats = 0;
    turns = new TodoTurns({
      db,
      ...seams,
      now: () => START,
      prepare: async (request) => ({
        sessionId: `chat-${++chats}`,
        content: request.content,
        tier: 'owner',
      }),
      wake: (request) => world.live.add(request.eventId).size > 0,
      isPaused: (id) => paused.has(id),
      sharedBudget: () => true,
      readSource: () => undefined,
    });
    store = new TodoStore(db);
    todos = new TodoService({
      store,
      agentExists: (id) => id === 'agent-a',
      mayAssign: () => true,
      rearm: () => undefined,
      now: () => START,
      onTurnable: (row, chargedTo) => pending.push(turns.request(row, chargedTo)),
    });
  });

  afterEach(() => resetAuditTrail());

  async function settled() {
    await Promise.all(pending.splice(0));
  }

  /** Each to-do's run, as the list reads it now. */
  function runs(...ids: string[]) {
    const read = turns.runsOf(ids.map((id) => store.get(id)!));
    return ids.map((id) => read.get(id) ?? null);
  }

  it('says the first runs and the next waits for a free slot', async () => {
    const first = todos.create(PERSON, { what: 'First', assignee: toA });
    const second = todos.create(PERSON, { what: 'Second', assignee: toA });
    await settled();
    expect(runs(first.id, second.id)).toEqual([
      { state: 'running', reason: null },
      { state: 'waiting', reason: 'slot' },
    ]);
  });

  it('stops saying paused once the agent resumes, though the row still says it', async () => {
    paused.add('agent-a');
    const first = todos.create(PERSON, { what: 'First', assignee: toA });
    await settled();
    expect(runs(first.id)).toEqual([{ state: 'held', reason: 'paused' }]);
    // Resumed, with no pass yet to rewrite its row.
    paused.delete('agent-a');
    expect(runs(first.id)).toEqual([{ state: 'waiting', reason: 'slot' }]);
  });

  it('says a to-do ran once its run ended, and an agent’s own never runs', async () => {
    const given = todos.create(PERSON, { what: 'Given', assignee: toA });
    const own = todos.create(AGENT_A, { what: 'Own', assignee: toA });
    await settled();
    world.live.clear();
    expect(runs(given.id, own.id)).toEqual([
      { state: 'ran', reason: null },
      { state: 'own', reason: null },
    ]);
  });

  it('says nothing for a closed to-do', async () => {
    const made = todos.create(PERSON, { what: 'Done soon', assignee: toA });
    await settled();
    todos.update(PERSON, made.id, { state: 'kept' });
    expect(runs(made.id)).toEqual([null]);
  });

  const TODAY = '2026-12-14';
  it.each([
    [{ status: 'held', reason: 'depth over 2' }, undefined, 'held', 'depth'],
    [{ status: 'held', reason: 'depth over 2' }, 'stopped', 'held', 'depth'],
    [{ status: 'retry', reason: 'waiting for a free slot' }, 'stopped', 'held', 'stopped'],
    [{ status: 'retry', reason: 'waiting for a free slot' }, 'off', 'held', 'off'],
    [{ status: 'held', reason: 'paused' }, undefined, 'waiting', 'slot'],
    [{ status: 'queued', reason: 'daily cap' }, undefined, 'waiting', 'tomorrow'],
    [{ status: 'queued', reason: 'daily cap', day: '2026-12-13' }, undefined, 'waiting', 'slot'],
    [{ status: 'retry', reason: 'its last run is still going' }, undefined, 'waiting', 'last-run'],
    [{ status: 'retry', reason: 'rooms budget' }, undefined, 'waiting', 'retry'],
    [{ status: 'retry', reason: 'launch failed: no answer in 60s' }, undefined, 'waiting', 'retry'],
  ] as const)('reads %o, with the agent held by %s, as %s, %s', (row, hold, state, reason) => {
    // A to-do a person gave agent-a, with one waiting row in the ledger.
    const todo = {
      id: 't1',
      state: 'open',
      agentId: 'agent-a',
      assignedByKind: 'person',
      assignedBy: 'owner',
      chainDepth: 0,
    } as TodoRow;
    const facts = new Map([
      ['t1', { live: false, ranBefore: false, waiting: { day: TODAY, ...row } }],
    ]);
    const read = todoRunsOf([todo], facts, () => hold, new Date(`${TODAY}T12:00:00.000Z`));
    expect(read.get('t1')).toEqual({ state, reason });
  });
});
