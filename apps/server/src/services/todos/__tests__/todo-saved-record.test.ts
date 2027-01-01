/**
 * A to-do keeps where its writers' words came from (`mark-record/work-words.ts`), and the saved
 * record of each chat that gets them takes it: a chat that reads the to-do, the chat its turn runs
 * in, and its agent's beat. It is a record only: it marks no turn. Through the real registry,
 * services and stores.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { CapabilityDeps } from '../../core/capabilities/index.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/registry.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../core/turn-power/mark-record/ever-outside.js';
import { restart, turn } from '../../core/turn-power/mark-record/__tests__/whole-chat-fixture.js';
import { turnReadOutsideWords } from '../../core/turn-power/outsider-turn.js';
import { rowCarriesOutsideWords } from '../todo-authority.js';
import { todosDomain } from '../todo-capabilities.js';
import { todoPromisesDomain } from '../todo-promise-capabilities.js';
import { TodoPromiseService } from '../todo-promise-service.js';
import { TodoPromiseStore } from '../todo-promise-store.js';
import { TodoService } from '../todo-service.js';
import type { TodoSourceFacts } from '../todo-source.js';
import { TodoStore } from '../todo-store.js';
import { TodoTurns, type TodoTurnLaunch } from '../todo-turns.js';
import { launchSeams, runnerSeams } from './todo-turn-fixture.js';

const identity = (name: string) => ({
  agentPath: `/agents/${name}`,
  displayName: name,
  createdAt: '2026-11-23T12:00:00.000Z',
});
const [WREN, BO] = [identity('wren'), identity('bo')];
const agentIdForPath = (path: string) => path.replace('/agents/', 'agent-');
const PAGE = { kind: 'web', host: 'example.com' } as const;

let counter = 0;
const fresh = () => `todo-record-${(counter += 1)}`;

let db: Db;
let registry: CapabilityRegistry;
let todos: TodoService;
let promises: TodoPromiseService;
let sources: Record<string, TodoSourceFacts>;
let turns: TodoTurns;
let launches: TodoTurnLaunch[];
let requested: Promise<unknown>[];
/** What `chat-1`, the first to-do turn's chat, had on its record as its wake was saved. */
let atWake: unknown;

beforeEach(() => {
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  db = createTestDb();
  restart(db);
  sources = {};
  launches = [];
  requested = [];
  atWake = undefined;
  promises = new TodoPromiseService({ store: new TodoPromiseStore(db) });
  const { world, ...seams } = runnerSeams(db);
  const launching = launchSeams(world, launches);
  turns = new TodoTurns({
    db,
    ...seams,
    ...launching,
    wake: (request) => {
      atWake ??= everOutsideOf('chat-1');
      return launching.wake(request);
    },
  });
  const store = new TodoStore(db);
  const carriesOutsideWords = (id: string) => rowCarriesOutsideWords(store.get(id));
  todos = new TodoService({
    store,
    agentExists: () => true,
    mayAssign: () => true,
    rearm: () => {},
    onTurnable: (row, chargedTo) => requested.push(turns.request(row, chargedTo)),
  });
  registry = composeRegistry([todosDomain, todoPromisesDomain], {
    logger: noopLogger,
    todoPromiseDeps: { service: promises, agentIdForPath, carriesOutsideWords },
    todoDeps: {
      todos,
      agentIdForPath,
      parentOf: () => undefined,
      readSource: (entryId: string) => sources[entryId],
      agentInRoom: () => true,
      carriesOutsideWords,
    },
  } as unknown as CapabilityDeps);
});

afterEach(async () => {
  await Promise.all(requested);
  promises.stop();
  setEverOutsideDb(undefined);
  vi.restoreAllMocks();
});

/** Call a to-do tool as an agent, Wren by default. */
async function call(id: string, input: unknown, sessionId: string, who = WREN) {
  return (await registry.invoke(id, input, {
    identity: who,
    sessionId,
    mcpServer: 'in-session',
    retryChannel: 'mcp-argument',
  })) as Record<string, unknown>;
}

describe('where a to-do’s words came from goes to the record of each chat that gets them', () => {
  /** A new chat of a clean turn, whose saved record names `sources`. */
  async function chatWith(...sources: (typeof PAGE)[]): Promise<string> {
    const chat = fresh();
    addEverOutside(chat, sources);
    await turn(chat);
    return chat;
  }

  it('from a teammate’s to-do, marking nothing', async () => {
    const given = { what: 'Made-up', assignee: 'agent-wren' };
    await call('todos.add', given, await chatWith(PAGE), BO);
    const reader = await chatWith();
    await call('todos.list', {}, reader);
    expect(everOutsideOf(reader)).toEqual([PAGE]);
    expect(turnReadOutsideWords(reader, WREN.agentPath)).toBe(false);
  });

  it('nothing from a clean one, until an edit from a chat that has some', async () => {
    const given = { what: 'Made-up', assignee: 'agent-wren' };
    const made = (await call('todos.add', given, await chatWith(), BO)) as {
      todo: { id: string };
    };
    const [before, after] = [await chatWith(), await chatWith()];
    await call('todos.list', {}, before);
    expect(everOutsideOf(before)).toEqual([]);
    const edit = { id: made.todo.id, state: 'open', note: 'Moved.', dueAt: '2030-01-02T09:00:00Z' };
    expect(await call('todos.update', edit, await chatWith(PAGE))).toMatchObject({ ok: true });
    await call('todos.list', {}, after);
    expect(everOutsideOf(after)).toEqual([PAGE]);
  });

  it('from an agent’s own promise, to its list and to its beat', async () => {
    await call('todo_promises.add', { what: 'Made-up' }, await chatWith(PAGE));
    const reader = await chatWith();
    await call('todo_promises.list', {}, reader);
    expect(everOutsideOf(reader)).toEqual([PAGE]);
    const [beat, others] = [fresh(), fresh()];
    promises.passOpenWords('agent-wren', beat);
    promises.passOpenWords('agent-bo', others);
    expect(everOutsideOf(beat)).toEqual([PAGE]);
    expect(everOutsideOf(others)).toEqual([]);
  });

  it('from words a later edit wrote on a promise', async () => {
    const own = (await call('todo_promises.add', { what: 'Made-up' }, await chatWith())) as {
      todoPromise: { id: string };
    };
    const edit = { id: own.todoPromise.id, state: 'open', note: 'Made-up, again' };
    const edited = await call('todo_promises.update', edit, await chatWith(PAGE));
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
    const beat = fresh();
    promises.passOpenWords('agent-wren', beat);
    expect(everOutsideOf(beat)).toEqual([PAGE]);
  });

  it('from the message a to-do was made from', async () => {
    sources['entry-kept'] = {
      entryId: 'entry-kept',
      roomId: 'room-1',
      author: 'Bo',
      marks: {},
      passedOn: [PAGE],
      text: 'Made-up',
    };
    await call(
      'todos.add',
      { what: 'Made-up', assignee: 'agent-bo', sourceEntryId: 'entry-kept' },
      await chatWith()
    );
    const reader = await chatWith();
    await call('todos.list', {}, reader, BO);
    expect(everOutsideOf(reader)).toEqual([PAGE]);
  });

  it('unknown for a guest’s, nothing for the person’s own', async () => {
    const assignee = { kind: 'agent', agentId: 'agent-wren' } as const;
    todos.create({ kind: 'person', proven: true }, { what: 'Made-up', assignee });
    const first = await chatWith();
    await call('todos.list', {}, first);
    expect(everOutsideOf(first)).toEqual([]);
    todos.create({ kind: 'outsider', id: 'made-up-visitor' }, { what: 'Made-up', assignee });
    const second = fresh();
    promises.passOpenWords('agent-wren', second);
    expect(everOutsideOf(second)).toEqual([{ kind: 'unknown' }]);
  });

  it('to the chat its turn runs in, before the turn', async () => {
    const given = { what: 'Made-up', assignee: 'agent-wren' };
    await call('todos.add', given, await chatWith(PAGE), BO);
    await Promise.all(requested);
    expect(launches[0]).toMatchObject({ agentId: 'agent-wren', carriedMarks: undefined });
    expect(atWake).toEqual([PAGE]);
  });
});
