/**
 * @vitest-environment node
 *
 * A person's to-dos after their agent moved to another computer (spec
 * `space-computer-contract` §9; step W20): each runs in a chat of its own, held
 * to the Direct chat's mode, while its card stays in the Direct chat. The real
 * runner and seams over the real placements, bindings and chat rows; only the
 * Direct chat's making and the turn itself are made up.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionBirthAllocations, sessionMetadata, todoTurns, type Db } from '@dorkos/db';
import { READ_ONLY_LEVEL, type DeclaredModes } from '@dorkos/shared/permission-semantics';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { WakeRequest } from '@dorkos/shared/turn-port';
import { createTestDb } from '@dorkos/test-utils/db';
import { ChatComputerBindings } from '../../../../services/runs/remote-runs/chat-bindings.js';
import {
  PlacementSync,
  installSpaceComputerStore,
} from '../../../../services/space-computers/index.js';
import { runnerSeams } from '../../../../services/todos/__tests__/todo-turn-fixture.js';
import { TodoService } from '../../../../services/todos/todo-service.js';
import { TodoStore } from '../../../../services/todos/todo-store.js';
import { todoTurnSeams } from '../../../../services/todos/todo-turn-wiring.js';
import { TodoTurns } from '../../../../services/todos/todo-turns.js';
import type { DirectChatPlace } from '../../../../services/todos/turns/direct-chat-place.js';
import { runStartSources } from '../../remote-hand-over.js';
import { localTodoStarts } from '../../todo-starts.js';
import { createDirectChatPlace } from '../direct-chat-places.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const DIRECT = 'direct-chat';
const AGENT_LEVEL = { asks: 'when-risky', reach: 'everything' } as const;
const EDITS_ASK = { asks: 'always', reach: 'edit' } as const;
/** Two runtimes whose modes share no name. */
const MODES: Record<string, DeclaredModes> = {
  'claude-code': { values: [{ id: 'careful', ...EDITS_ASK }] } as never,
  codex: { values: [{ id: 'free', asks: 'never', reach: 'everything' }] } as never,
};

let db: Db;
let garage: string;
let woken: WakeRequest[];
let cards: string[];
/** What happens while a turn's place is being settled. */
let meanwhile: () => void;
let place: DirectChatPlace;
let turns: TodoTurns;
let todos: TodoService;

/** The agent is now on a computer, or on this home. */
const move = (hostId: string | null) =>
  hostId === null
    ? new PlacementSync(db).unplace(AGENT)
    : new PlacementSync(db).place(AGENT, hostId, new Date().toISOString());
/** The Direct chat had its first turn on this home. */
const directChatRan = (row: { runtime: string; permissionMode?: string }) =>
  db
    .insert(sessionMetadata)
    .values({ sessionId: DIRECT, createdAt: 'x', ...row } as never)
    .run();
/** The person gives the agent a to-do; the turn that started for it. */
async function give(what = 'Water the ferns') {
  const { id } = todos.create(
    { kind: 'person', proven: true },
    { what, assignee: { kind: 'agent', agentId: AGENT } }
  );
  await turns.pump();
  return { id, start: woken.at(-1)?.start };
}

beforeEach(() => {
  db = createTestDb();
  garage = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-garage',
    name: 'Garage box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;
  runStartSources(db, {} as never);
  woken = [];
  cards = [];
  meanwhile = () => undefined;
  place = createDirectChatPlace(db, undefined, (type) => MODES[type]);
  const { readTodo, turnLive, limits } = runnerSeams(db);
  turns = new TodoTurns({
    db,
    readTodo,
    turnLive,
    limits,
    ...todoTurnSeams({
      db,
      meshCore: () => ({
        get: () => ({ id: AGENT, name: 'Juno', runtime: 'claude-code' }) as never,
        getProjectPath: () => '/agents/juno',
      }),
      directChats: {
        chatFor: () => ({ roomId: 'direct-room', sessionId: DIRECT }),
        postCardOnce: (roomId, todoId) => void cards.push(`${roomId} ${todoId}`),
        agentLevel: async () => AGENT_LEVEL,
      },
      directChatPlace: {
        staysBehind: (sessionId, agentId) => place.staysBehind(sessionId, agentId),
        modeLevel: (sessionId) => {
          meanwhile();
          return place.modeLevel(sessionId);
        },
      },
      reserveChat: localTodoStarts(db)?.reserveChat,
      wake: (request) => woken.push(request) > 0,
    }),
  });
  todos = new TodoService({
    store: new TodoStore(db),
    agentExists: () => true,
    mayAssign: () => true,
    rearm: () => undefined,
    onTurnable: (row, chargedTo) => void turns.request(row, chargedTo),
  });
});
afterEach(() => {
  db.$client.close();
});

describe('a person’s to-do once their agent moved', () => {
  it('runs in a chat of its own, with its card in the Direct chat leading there', async () => {
    directChatRan({ runtime: 'claude-code' });
    const before = await give();
    expect(before.start).toMatchObject({
      sessionId: DIRECT,
      askedByRef: `dork:todo:${before.id}`,
      permissionCeiling: AGENT_LEVEL,
    });

    move(garage);
    const after = await give('Sort the seeds');
    const chat = after.start!.sessionId;
    expect(chat).not.toBe(DIRECT);
    expect(after.start).toMatchObject({ unattended: true, permissionCeiling: AGENT_LEVEL });
    expect(after.start).not.toHaveProperty('askedByRef');
    expect(after.start).not.toHaveProperty('placeHolds');
    expect(cards).toEqual([`direct-room ${before.id}`, `direct-room ${after.id}`]);
    expect(turns.lastSessionOf(after.id)).toBe(chat);
    expect(db.select().from(sessionBirthAllocations).all()).toMatchObject([{ sessionId: chat }]);

    // Home again, the Direct chat takes the person's to-dos as before.
    move(null);
    expect((await give('Rake the path')).start?.sessionId).toBe(DIRECT);
  });

  it('runs in a chat of its own at home too, when the Direct chat stayed on a computer', async () => {
    new ChatComputerBindings(db).bind({
      sessionId: DIRECT,
      hostId: hostRefOf(garage),
      agentId: AGENT,
      runtimeType: 'claude-code',
      boundAt: 'x',
    } as never);
    directChatRan({ runtime: `remote:${garage}:claude-code`, permissionMode: 'careful' });
    move(garage);
    expect((await give()).start?.sessionId).toBe(DIRECT);
    move(null);
    const { start } = await give('Sort the seeds');
    expect(start?.sessionId).not.toBe(DIRECT);
    expect(start?.permissionCeiling).toEqual([AGENT_LEVEL, EDITS_ASK]);
  });

  it('opens the Direct chat where the agent is, when that chat has had no turn', async () => {
    move(garage);
    expect((await give()).start?.sessionId).toBe(DIRECT);
  });

  it.each([
    ['its own level', { runtime: 'claude-code', permissionMode: 'careful' }, EDITS_ASK],
    ['the strictest one', { runtime: 'claude-code', permissionMode: 'gone' }, READ_ONLY_LEVEL],
    ['the strictest one', { runtime: 'long-gone', permissionMode: 'careful' }, READ_ONLY_LEVEL],
  ])('is held to %s by the mode set on the Direct chat (%o)', async (_what, row, level) => {
    directChatRan(row);
    move(garage);
    expect((await give()).start?.permissionCeiling).toEqual([AGENT_LEVEL, level]);
  });

  it('is settled again when the agent comes home while its chat is being settled', async () => {
    directChatRan({ runtime: 'claude-code' });
    move(garage);
    meanwhile = () => move(null);
    await give();
    // The first try starts nothing; the next pass finds the agent home.
    expect(woken.map(({ start }) => start.sessionId)).toEqual([DIRECT]);
    expect(db.select().from(sessionBirthAllocations).all()).toEqual([]);
  });

  it('does not start when where the chat stays can’t be read, and keeps waiting with that reason', async () => {
    directChatRan({ runtime: 'claude-code' });
    move(garage);
    place = {
      ...place,
      staysBehind: () => {
        throw new Error('The placement could not be read.');
      },
    };
    const { id } = await give();
    expect(woken).toEqual([]);
    expect(db.select().from(todoTurns).where(eq(todoTurns.todoId, id)).all()).toMatchObject([
      { status: 'retry', reason: expect.stringContaining('The placement could not be read.') },
    ]);
  });
});
