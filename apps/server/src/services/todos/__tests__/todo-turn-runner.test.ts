/**
 * The one runner for to-do turns (ADR 261214-165920, DOR-5701, DOR-5702): the agent's queue
 * settings and the install stop govern every to-do turn, in the To-dos list's order, a turn holds
 * its slot until its run ends, and Security's conditions of Dec 14 (the outside mark carries over;
 * a held turn is checked again when it runs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, todos as todoTable, todoTurns, type Db } from '@dorkos/db';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { TodoService } from '../todo-service.js';
import { TodoStore } from '../todo-store.js';
import { TodoTurns, type TodoTurnLaunch, type TodoTurnsDeps } from '../todo-turns.js';
import type { TodoActor } from '../todo-authority.js';
import { runnerSeams, type RunnerWorld } from './todo-turn-fixture.js';

vi.mock('../../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const START = new Date('2026-12-14T09:00:00.000Z');
const PERSON: TodoActor = { kind: 'person', proven: true };
const AGENTS = ['agent-a', 'agent-b'];
const toA = { kind: 'agent', agentId: 'agent-a' } as const;
const fromB: TodoActor = {
  kind: 'agent',
  agentId: 'agent-b',
  level: { asks: 'never', reach: 'everything' },
  marks: {},
};

describe('the to-do turn runner', () => {
  let db: Db;
  let world: RunnerWorld;
  let paused: Set<string>;
  let launches: TodoTurnLaunch[];
  let todos: TodoService;
  let turns: TodoTurns;
  let pending: Promise<unknown>[];
  /** What happens while a launch is being settled. */
  let duringPrepare: (request: TodoTurnLaunch) => void;

  /** Build the runner over the test database: a fresh one after a "restart". */
  function runner(): TodoTurns {
    const seams = runnerSeams(db);
    seams.world.live = world?.live ?? seams.world.live;
    world = seams.world;
    const deps: TodoTurnsDeps = {
      db,
      ...seams,
      now: () => START,
      prepare: async (request) => {
        duringPrepare(request);
        launches.push(request);
        return { sessionId: `chat-${launches.length}`, content: request.content, tier: 'owner' };
      },
      // A saved wake's run is live until the test ends it.
      wake: (request) => world.live.add(request.eventId).size > 0,
      isPaused: (id) => paused.has(id),
      sharedBudget: () => true,
      readSource: () => undefined,
    };
    return new TodoTurns(deps);
  }

  /** End every live run, as the run record would, and run the pass a run's end asks for. */
  async function endRuns() {
    world.live.clear();
    await turns.pump();
  }

  async function settled() {
    await Promise.all(pending.splice(0));
  }

  function ledger() {
    return db.select().from(todoTurns).all();
  }

  beforeEach(() => {
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    world = undefined as unknown as RunnerWorld;
    paused = new Set();
    launches = [];
    pending = [];
    duringPrepare = () => undefined;
    turns = runner();
    todos = new TodoService({
      store: new TodoStore(db),
      agentExists: (id) => AGENTS.includes(id),
      mayAssign: () => true,
      rearm: () => undefined,
      now: () => START,
      onTurnable: (row, chargedTo) => pending.push(turns.request(row, chargedTo)),
    });
  });

  afterEach(() => resetAuditTrail());

  it('starts a second to-do only when the first one’s run ends, frees its Direct chat slot', async () => {
    todos.create(PERSON, { what: 'First', assignee: toA });
    todos.create(PERSON, { what: 'Second', assignee: toA });
    await settled();
    // The person's own to-do runs in their Direct chat, and counts by its run, not the chat.
    expect(launches.map((l) => [l.content.includes('First'), l.inDirectChat])).toEqual([
      [true, true],
    ]);
    expect(ledger().filter((t) => t.status === 'retry')).toHaveLength(1);
    await endRuns();
    expect(launches).toHaveLength(2);
    expect(launches[1]!.content).toContain('Second');
  });

  it('starts as many at once as the agent’s setting allows', async () => {
    world.target = 2;
    for (const what of ['One', 'Two', 'Three']) todos.create(PERSON, { what, assignee: toA });
    await settled();
    expect(launches).toHaveLength(2);
  });

  it('starts in the To-dos list’s order, its own rank first', async () => {
    todos.create(PERSON, { what: 'Busy', assignee: toA });
    await settled();
    // Rank order (c, a, b) is neither the order they were made in nor newest first.
    const [a, b, c] = ['A', 'B', 'C'].map((what) => todos.create(PERSON, { what, assignee: toA }));
    await settled();
    todos.update(PERSON, a!.id, { rank: 'b' });
    todos.update(PERSON, b!.id, { rank: 'c' });
    todos.update(PERSON, c!.id, { rank: 'a' });
    for (let i = 0; i < 3; i++) await endRuns();
    expect(launches.slice(1).map((l) => l.todoId)).toEqual([c!.id, a!.id, b!.id]);
  });

  it('never runs a to-do again once its run ended, unless it is asked for again', async () => {
    const made = todos.create(PERSON, { what: 'Once', assignee: toA });
    await settled();
    await endRuns();
    await turns.pump();
    expect(launches).toHaveLength(1);
    todos.update(PERSON, made.id, { state: 'kept' });
    todos.update(PERSON, made.id, { state: 'open' });
    await settled();
    expect(launches).toHaveLength(2);
  });

  it('holds every to-do turn while the install stop is set, and starts them when it lifts', async () => {
    world.stopped = true;
    todos.create(PERSON, { what: 'Mine', assignee: toA });
    todos.create(fromB, { what: 'Theirs', assignee: toA });
    await settled();
    expect(launches).toEqual([]);
    expect(ledger().map((t) => [t.status, t.reason])).toEqual([
      ['held', 'stopped'],
      ['held', 'stopped'],
    ]);
    world.stopped = false;
    await turns.pump();
    expect(launches).toHaveLength(1);
  });

  it('checks a held turn again when it runs, never reusing why it was held', async () => {
    paused.add('agent-a');
    todos.create(PERSON, { what: 'Held', assignee: toA });
    await settled();
    // Resumed, but the person turned the queue off meanwhile: it stays held, now for that.
    paused.delete('agent-a');
    world.off.add('agent-a');
    await turns.pump();
    expect(launches).toEqual([]);
    expect(ledger()).toEqual([expect.objectContaining({ status: 'held', reason: 'off' })]);
    world.off.delete('agent-a');
    await turns.pump();
    expect(launches).toHaveLength(1);
  });

  it('never starts a self-assigned promise', async () => {
    todos.create(
      {
        kind: 'agent',
        agentId: 'agent-a',
        level: { asks: 'never', reach: 'everything' },
        marks: {},
      },
      { what: 'Note to self', assignee: toA }
    );
    await settled();
    await turns.pump();
    expect(launches).toEqual([]);
    expect(ledger()).toEqual([]);
  });

  it('never caps the owner’s to-dos: thirty in a day all start', async () => {
    for (let i = 0; i < 30; i++) todos.create(PERSON, { what: `Job ${i}`, assignee: toA });
    await settled();
    for (let i = 0; i < 30; i++) await endRuns();
    expect(launches).toHaveLength(30);
  });

  it('starts an outsider’s to-do marked and under its ceiling, however long it waited', async () => {
    todos.create(PERSON, { what: 'Busy', assignee: toA });
    todos.create({ kind: 'outsider', id: 'guest-1' }, { what: 'From outside', assignee: toA });
    await settled();
    expect(launches).toHaveLength(1);
    await endRuns();
    expect(launches[1]).toMatchObject({
      permissionCeiling: 'runtime-default',
      carriedMarks: { outsider: true },
      inDirectChat: false,
    });
  });

  it('loses no to-do turn over a restart, and starts none twice', async () => {
    todos.create(PERSON, { what: 'Running', assignee: toA });
    todos.create(PERSON, { what: 'Waiting', assignee: toA });
    await settled();
    // The process goes; the ledger and the run record stay.
    turns = runner();
    await turns.pump();
    expect(launches).toHaveLength(1);
    await endRuns();
    expect(launches.map((l) => l.content.includes('Waiting'))).toEqual([false, true]);
    await endRuns();
    expect(launches).toHaveLength(2);
  });

  it('starts nothing when the install stop is set while its launch is settled', async () => {
    duringPrepare = () => {
      world.stopped = true;
    };
    todos.create(PERSON, { what: 'Racing the stop', assignee: toA });
    await settled();
    expect(world.live.size).toBe(0);
    expect(ledger()).toEqual([expect.objectContaining({ status: 'held', reason: 'stopped' })]);
  });

  it('starts nothing for a to-do closed while its launch is settled', async () => {
    duringPrepare = (request) => void todos.update(PERSON, request.todoId, { state: 'kept' });
    todos.create(PERSON, { what: 'Closed meanwhile', assignee: toA });
    await settled();
    expect(world.live.size).toBe(0);
    expect(ledger()).toEqual([]);
  });

  describe('a held turn that runs later is checked again then (Security, condition 3)', () => {
    it('reads its marks and ceiling at resume, not from when it was held', async () => {
      paused.add('agent-a');
      const made = todos.create(PERSON, { what: 'Held', assignee: toA });
      await settled();
      // While it waits, its agent edits it from a turn that read outside words.
      const marked: TodoActor = {
        kind: 'agent',
        agentId: 'agent-a',
        level: { asks: 'when-risky', reach: 'workspace' },
        marks: { outsider: true },
      };
      todos.update(marked, made.id, { notes: 'from a message' });
      paused.delete('agent-a');
      await turns.pump();
      expect(launches[0]).toMatchObject({ carriedMarks: { outsider: true }, inDirectChat: false });
      expect(launches[0]!.permissionCeiling).toBeDefined();
    });

    it('reads its assigner’s daily cap at the moment the stop lifts', async () => {
      world.stopped = true;
      todos.create({ kind: 'outsider', id: 'guest-1' }, { what: 'Held', assignee: toA });
      await settled();
      // The same assigner spent its ten for today while the stop held.
      const day = START.toISOString().slice(0, 10);
      for (let i = 0; i < 10; i++) {
        db.insert(todoTurns)
          .values({
            id: `spent-${i}`,
            todoId: `other-${i}`,
            agentId: 'agent-b',
            chargedTo: 'outsider:guest-1',
            status: 'started',
            reason: null,
            day,
            sessionId: null,
            createdAt: START.toISOString(),
            startedAt: START.toISOString(),
          })
          .run();
      }
      world.stopped = false;
      await turns.pump();
      expect(launches).toEqual([]);
      expect(ledger().filter((t) => t.status === 'queued')).toHaveLength(1);
    });
  });

  it('runs a moved queue item in its folder, outside the Direct chat, with its brief whole (DOR-5704)', async () => {
    const made = todos.create(PERSON, { what: 'Moved item', assignee: toA });
    await settled();
    await endRuns();
    db.update(todoTable)
      .set({ folder: '/work/plan', brief: 'The whole long prompt.' })
      .where(eq(todoTable.id, made.id))
      .run();
    todos.update(PERSON, made.id, { state: 'kept' });
    todos.update(PERSON, made.id, { state: 'open' });
    await settled();
    expect(launches[1]).toMatchObject({ folder: '/work/plan', inDirectChat: false });
    expect(launches[1]!.content).toContain('The whole long prompt.');
  });
});
