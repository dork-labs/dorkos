/**
 * When a to-do's run ends with it still open (ADR 261214-165920, DOR-5703): whoever gave it is
 * asked once per run, an outsider's or a gone agent's ask goes to the person, the runner never
 * starts it again without an answer, and "run it again" starts exactly one new run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { todoTurns, type Db } from '@dorkos/db';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import type { TodoChangePayloads } from '../notice/todo-change-notifications.js';
import { createTodoRunEndedAsk } from '../notice/todo-run-ended-ask.js';
import type { TodoActor } from '../todo-authority.js';
import { TodoPromiseError } from '../todo-promise-types.js';
import { TodoService } from '../todo-service.js';
import { TodoStore } from '../todo-store.js';
import { TodoTurns, type TodoTurnLaunch } from '../todo-turns.js';
import { TodoRunEnded } from '../turns/todo-run-ended.js';
import { RUN_ENDED, RUN_ENDED_ASKED } from '../turns/todo-turn-ledger.js';
import { launchSeams, runnerSeams, type RunnerWorld } from './todo-turn-fixture.js';

const START = new Date('2026-12-14T09:00:00.000Z');
const PERSON: TodoActor = { kind: 'person', proven: true };
const toA = { kind: 'agent', agentId: 'agent-a' } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;

/** An agent acting from a clean turn at `level`. */
function agent(
  agentId: string,
  level: Extract<TodoActor, { kind: 'agent' }>['level'] = FULL
): Extract<TodoActor, { kind: 'agent' }> {
  return { kind: 'agent', agentId, level, marks: {} };
}

/** The refusal code a call throws. */
function refusal(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof TodoPromiseError) return err.code;
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('a to-do whose run ended with it still open', () => {
  let db: Db;
  let world: RunnerWorld;
  let team: Set<string>;
  let launches: TodoTurnLaunch[];
  let pending: Promise<unknown>[];
  let people: TodoChangePayloads['todo.changed'][];
  let agentAsks: { from: { sessionId: string; agentPath: string }; to: string; text: string }[];
  let sendFails: boolean;
  let todos: TodoService;
  let turns: TodoTurns;
  let runEnded: TodoRunEnded;

  /** The run-end asks over the test database: a fresh one after a "restart". */
  function asks(): TodoRunEnded {
    return new TodoRunEnded({
      db,
      store: new TodoStore(db),
      turnLive: (turnId) => world.live.has(turnId),
      now: () => START,
      request: (row, chargedTo) => void pending.push(turns.request(row, chargedTo)),
      ask: createTodoRunEndedAsk({
        isAgent: (id) => team.has(id),
        agentName: (id) => (id === 'agent-a' ? 'Ada' : undefined),
        agentPath: (id) => `/agents/${id}`,
        notifyPerson: (payload) => void people.push(payload),
        sendToAgent: async (from, to, text) => {
          if (sendFails) throw new Error('chat messages are not running');
          agentAsks.push({ from, to, text });
        },
        now: () => START,
      }),
    });
  }

  /** End every live run, then the pass and the asks a run's end starts. */
  async function endRuns() {
    world.live.clear();
    await turns.pump();
    await runEnded.askAll();
  }

  async function settled() {
    await Promise.all(pending.splice(0));
  }

  function startedRows() {
    return db
      .select()
      .from(todoTurns)
      .all()
      .filter((t) => t.status === 'started');
  }

  beforeEach(() => {
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    team = new Set(['agent-a', 'agent-b']);
    launches = [];
    pending = [];
    people = [];
    agentAsks = [];
    sendFails = false;
    const seams = runnerSeams(db);
    world = seams.world;
    turns = new TodoTurns({ db, ...seams, ...launchSeams(world, launches), now: () => START });
    runEnded = asks();
    todos = new TodoService({
      store: new TodoStore(db),
      agentExists: (id) => team.has(id),
      mayAssign: () => true,
      rearm: () => undefined,
      now: () => START,
      onTurnable: (row, chargedTo) => pending.push(turns.request(row, chargedTo)),
    });
  });

  afterEach(() => resetAuditTrail());

  it('asks the agent that gave it once per run, from the run’s own chat', async () => {
    const made = todos.create(agent('agent-b'), {
      what: 'Check the made-up report',
      assignee: toA,
    });
    await settled();
    await endRuns();
    // A second run-end event, another pass, and a restart all ask nothing more.
    await endRuns();
    await asks().askAll();
    expect(agentAsks).toHaveLength(1);
    expect(agentAsks[0]).toMatchObject({
      from: { sessionId: 'chat-1', agentPath: '/agents/agent-a' },
      to: 'agent-b',
    });
    expect(agentAsks[0]!.text).toContain(made.id);
    expect(agentAsks[0]!.text).not.toContain('made-up report');
    expect(people).toEqual([]);
    expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED_ASKED]);
    // A second run is its own ask.
    runEnded.runAgain(agent('agent-b'), made.id);
    await settled();
    await endRuns();
    expect(agentAsks).toHaveLength(2);
  });

  it('never starts an ended run’s to-do again without an answer', async () => {
    todos.create(PERSON, { what: 'Tidy the made-up notes', assignee: toA });
    await settled();
    for (let i = 0; i < 5; i++) await endRuns();
    expect(launches).toHaveLength(1);
    expect(
      db
        .select()
        .from(todoTurns)
        .all()
        .filter((t) => t.status !== 'started')
    ).toEqual([]);
    expect(people).toEqual([expect.objectContaining({ change: 'run-ended', agentName: 'Ada' })]);
  });

  it('starts exactly one new run on “run it again”, however often it is said', async () => {
    const made = todos.create(PERSON, { what: 'Draft the made-up plan', assignee: toA });
    await settled();
    await endRuns();
    expect(runEnded.runAgain(PERSON, made.id).run).toBe('queued');
    expect(['waiting', 'running']).toContain(runEnded.runAgain(PERSON, made.id).run);
    await settled();
    expect(runEnded.runAgain(PERSON, made.id).run).toBe('running');
    await settled();
    expect(launches).toHaveLength(2);
    await endRuns();
    expect(launches).toHaveLength(2);
  });

  it('runs again only under the runner’s holds: nothing starts while the stop is set', async () => {
    const made = todos.create(PERSON, { what: 'Send the made-up invoice', assignee: toA });
    await settled();
    await endRuns();
    world.stopped = true;
    runEnded.runAgain(PERSON, made.id);
    await settled();
    expect(launches).toHaveLength(1);
    world.stopped = false;
    await turns.pump();
    expect(launches).toHaveLength(2);
  });

  it('asks the person about an outsider’s to-do, and one whose agent is gone', async () => {
    todos.create({ kind: 'outsider', id: 'guest-1' }, { what: 'From outside', assignee: toA });
    await settled();
    await endRuns();
    expect(people).toHaveLength(1);
    expect(agentAsks).toEqual([]);
    todos.create(agent('agent-b'), { what: 'From a teammate', assignee: toA });
    await settled();
    team.delete('agent-b');
    await endRuns();
    expect(people).toHaveLength(2);
    expect(agentAsks).toEqual([]);
  });

  it('asks the person when the agent that gave it can’t be told', async () => {
    sendFails = true;
    todos.create(agent('agent-b'), { what: 'Review the made-up draft', assignee: toA });
    await settled();
    await endRuns();
    expect(people).toEqual([expect.objectContaining({ change: 'run-ended' })]);
  });

  it('asks nothing about a to-do closed before its run ended', async () => {
    const made = todos.create(PERSON, { what: 'Book the made-up room', assignee: toA });
    await settled();
    todos.update(agent('agent-a'), made.id, { state: 'kept', note: 'Booked' });
    await endRuns();
    expect(people).toEqual([]);
    expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED]);
  });

  it('lets only the person, or the agent that gave it, run it again', async () => {
    const made = todos.create(agent('agent-b'), { what: 'Plan the made-up trip', assignee: toA });
    await settled();
    await endRuns();
    expect(refusal(() => runEnded.runAgain(agent('agent-a'), made.id))).toBe('NOT_YOURS');
    expect(refusal(() => runEnded.runAgain(agent('agent-c'), made.id))).toBe('NOT_YOURS');
    expect(refusal(() => runEnded.runAgain({ kind: 'outsider', id: 'guest-1' }, made.id))).toBe(
      'NOT_YOURS'
    );
    expect(refusal(() => runEnded.runAgain({ kind: 'person', proven: false }, made.id))).toBe(
      'NOT_YOURS'
    );
    const held: TodoActor = { kind: 'person', proven: false, ownerless: true, held: true };
    expect(refusal(() => runEnded.runAgain(held, made.id))).toBe('HELD_DEVICE');
    expect(launches).toHaveLength(1);
    expect(runEnded.runAgain(agent('agent-b'), made.id).run).toBe('queued');
  });

  it('holds the to-do to the lower power of the agent that says run it again (Must 3)', async () => {
    const made = todos.create(agent('agent-b'), { what: 'Sort the made-up files', assignee: toA });
    await settled();
    await endRuns();
    const ran = runEnded.runAgain(agent('agent-b', { asks: 'always', reach: 'read' }), made.id);
    await settled();
    expect(ran.run).toBe('queued');
    expect(new TodoStore(db).get(made.id)!.authority).toContain('"reach":"read"');
    expect(launches[1]!.permissionCeiling).toMatchObject({ reach: 'read' });
  });

  it('lets the agent that gave it close it, but not reopen it or close it from a marked turn', async () => {
    const made = todos.create(agent('agent-b'), { what: 'File the made-up form', assignee: toA });
    const marked: TodoActor = { ...agent('agent-b'), marks: { outsider: true } };
    expect(refusal(() => todos.update(marked, made.id, { state: 'kept' }))).toBe('NOT_YOURS');
    expect(todos.update(agent('agent-b'), made.id, { state: 'kept' }).state).toBe('kept');
    expect(refusal(() => todos.update(agent('agent-b'), made.id, { state: 'open' }))).toBe(
      'NOT_YOURS'
    );
    await settled();
  });
});
