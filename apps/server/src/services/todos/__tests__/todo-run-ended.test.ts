/**
 * When a to-do's run ends with it still open (ADR 261214-165920, DOR-5703): whoever gave it is
 * asked once per run, an outsider's or a gone agent's ask goes to the person, the runner never
 * starts it again without an answer, and "run it again" starts exactly one new run.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { wakeStartKey } from '@dorkos/shared/turn-port';
import { todoTurns, type Db } from '@dorkos/db';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../core/turn-power/mark-record/ever-outside.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import type { EffectStore, NewEffect } from '../../runs/effects/effect-store.js';
import { TurnNotices } from '../../runs/effects/turn-notices.js';
import type { TurnRun } from '../../runs/run-store.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import type { TodoChangePayloads } from '../notice/todo-change-notifications.js';
import {
  createTodoRunEndedAsk,
  runEndedAsked,
  type TodoRunEndedAskDeps,
} from '../notice/todo-run-ended-ask.js';
import type { TodoActor } from '../todo-authority.js';
import { TodoPromiseError } from '../todo-promise-types.js';
import { TodoService } from '../todo-service.js';
import { TodoStore } from '../todo-store.js';
import { TodoTurns, type TodoTurnLaunch } from '../todo-turns.js';
import { TodoRunEnded } from '../turns/todo-run-ended.js';
import { RUN_ENDED, RUN_ENDED_ASKED, TodoTurnLedger } from '../turns/todo-turn-ledger.js';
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
  /** Run chats whose message would carry a hold on. */
  let holding: Set<string>;
  let todos: TodoService;
  let turns: TodoTurns;
  let runEnded: TodoRunEnded;

  /** The run-end asks over the test database: a fresh one after a "restart". */
  function asks(): TodoRunEnded {
    const askDeps: TodoRunEndedAskDeps = {
      isAgent: (id) => team.has(id),
      agentName: (id) => (id === 'agent-a' ? 'Ada' : undefined),
      agentPath: (id) => `/agents/${id}`,
      chatHolds: (sessionId) => holding.has(sessionId),
      notifyPerson: (payload) => void people.push(payload),
      sendToAgent: async (from, to, text) => {
        if (sendFails) throw new Error('chat messages are not running');
        agentAsks.push({ from, to, text });
      },
      now: () => START,
    };
    return new TodoRunEnded({
      db,
      store: new TodoStore(db),
      turnLive: (turnId) => world.live.has(turnId),
      now: () => START,
      request: (row, chargedTo) => void pending.push(turns.request(row, chargedTo)),
      audit: (row, actor, action, change) => todos.audit(row, actor, action, 'modify', change),
      ask: createTodoRunEndedAsk(askDeps),
      asksPerson: (todo, turn) => runEndedAsked(todo, turn, askDeps).kind === 'person',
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
    holding = new Set();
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
    // A reply would start a turn in the run's chat outside the queue, so the ask says not to.
    expect(agentAsks[0]!.text).toContain('not by replying');
    expect(people).toEqual([]);
    expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED_ASKED]);
    // A second run is its own ask.
    runEnded.runAgain(agent('agent-b'), made.id);
    await settled();
    await endRuns();
    expect(agentAsks).toHaveLength(2);
  });

  it('gives the new run’s chat what the chat that asked for it had on its record', async () => {
    setEverOutsideDb(db);
    onTestFinished(() => setEverOutsideDb(undefined));
    const page = { kind: 'web', host: 'example.com' } as const;
    addEverOutside('asking-chat', [page]);
    const made = todos.create(
      { ...agent('agent-b'), sessionId: 'clean-chat' },
      { what: 'Tidy the made-up notes', assignee: toA }
    );
    await settled();
    await endRuns();
    runEnded.runAgain({ ...agent('agent-b'), sessionId: 'asking-chat' }, made.id);
    await settled();
    expect(launches).toHaveLength(2);
    expect(everOutsideOf('chat-1')).toEqual([]);
    expect(everOutsideOf('chat-2')).toEqual([page]);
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

  it('asks the person when the agent that gave it could only read the ask in a marked turn', async () => {
    todos.create(agent('agent-b'), { what: 'Check the made-up stock', assignee: toA });
    await settled();
    // The run's chat read outside words, so its message would hold the turn it starts.
    holding.add('chat-1');
    await endRuns();
    expect(people).toHaveLength(1);
    const touched = todos.create(agent('agent-b'), {
      what: 'Count the made-up chairs',
      assignee: toA,
    });
    await settled();
    // A stranger's words reached the to-do itself.
    const marked: TodoActor = { ...agent('agent-a'), marks: { outsider: true } };
    todos.update(marked, touched.id, { notes: 'From a made-up stranger' });
    await endRuns();
    expect(people).toHaveLength(2);
    expect(agentAsks).toEqual([]);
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

  it('tells the list which to-dos wait for an answer: an ended run, nothing new waiting or running', async () => {
    const made = todos.create(PERSON, { what: 'Pack the made-up boxes', assignee: toA });
    await settled();
    expect(runEnded.awaitingAnswer([made.id])).toEqual(new Set());
    await endRuns();
    expect(runEnded.awaitingAnswer([made.id])).toEqual(new Set([made.id]));
    world.stopped = true;
    runEnded.runAgain(PERSON, made.id);
    await settled();
    expect(runEnded.awaitingAnswer([made.id])).toEqual(new Set());
  });

  describe('the person’s Inbox for one ended run', () => {
    /**
     * End the to-do's run the way the run record does, then sweep; the Inbox items it left. The run
     * is keyed the way its wake keys it, unless `keyed` is false (another turn in the same chat).
     */
    async function endAndCount(keyed = true): Promise<number> {
      const finished: NewEffect[] = [];
      const notices = new TurnNotices(
        { insert: (effect: NewEffect) => void finished.push(effect) } as unknown as EffectStore,
        () => START.getTime(),
        (_chatId, run) => runEnded.endAsksPerson(run.startKey)
      );
      const startKey = keyed ? wakeStartKey('todo', startedRows()[0]!.id) : null;
      const run = { id: 'run-1', sessionId: 'chat-1', ending: 'completed', startKey } as TurnRun;
      notices.noteActed(run.id);
      notices.atTurnEnd(run, { ending: 'completed' });
      await endRuns();
      return finished.length + people.length;
    }

    it('holds one item, the ask, when the run ends with the person’s to-do still open', async () => {
      todos.create(PERSON, { what: 'Plan the made-up party', assignee: toA });
      await settled();
      expect(await endAndCount()).toBe(1);
      expect(people).toEqual([expect.objectContaining({ change: 'run-ended' })]);
    });

    it('keeps "finished" for another turn in the same chat, which is not the to-do’s run', async () => {
      todos.create(PERSON, { what: 'Count the made-up cups', assignee: toA });
      await settled();
      expect(await endAndCount(false)).toBe(2);
    });

    it('keeps "finished" when the ask goes to the agent that gave it', async () => {
      todos.create(agent('agent-b'), { what: 'Check the made-up ledger', assignee: toA });
      await settled();
      expect(await endAndCount()).toBe(1);
      expect(agentAsks).toHaveLength(1);
    });
  });

  describe('the races the once-per-run claim rests on', () => {
    it('asks nothing about an ended run once a new one was asked for before the sweep', async () => {
      const made = todos.create(PERSON, { what: 'Tidy the made-up shelf', assignee: toA });
      await settled();
      // The run ends; before any sweep, the person says run it again, and it waits on the stop.
      world.live.clear();
      world.stopped = true;
      runEnded.runAgain(PERSON, made.id);
      await settled();
      await runEnded.askAll();
      expect(people).toEqual([]);
      expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED]);
    });

    it('asks only about the latest of two ended runs handled in one sweep', async () => {
      const made = todos.create(PERSON, { what: 'Water the made-up plants', assignee: toA });
      await settled();
      world.live.clear();
      runEnded.runAgain(PERSON, made.id);
      await settled();
      // The second run ends too, and only now does a sweep look.
      world.live.clear();
      await runEnded.askAll();
      expect(people).toHaveLength(1);
      expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED, RUN_ENDED_ASKED]);
    });

    it('lets one of two claims on the same ended run win', async () => {
      todos.create(PERSON, { what: 'Fold the made-up maps', assignee: toA });
      await settled();
      world.live.clear();
      // Two sweepers read the same row before either claims it.
      const one = new TodoTurnLedger({ db, now: () => START, turnLive: () => false });
      const two = new TodoTurnLedger({ db, now: () => START, turnLive: () => false });
      const [row] = one.endedUnhandled();
      expect(two.endedUnhandled().map((t) => t.id)).toEqual([row!.id]);
      expect(one.markEnded(row!.id, RUN_ENDED_ASKED)).toBe(true);
      expect(two.markEnded(row!.id, RUN_ENDED)).toBe(false);
      expect(startedRows().map((t) => t.reason)).toEqual([RUN_ENDED_ASKED]);
    });
  });
});
