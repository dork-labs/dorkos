/**
 * @vitest-environment node
 *
 * A person's to-dos after their agent moved to another computer (spec
 * `space-computer-contract` §9; step W20): each runs in the Direct chat, whose
 * seat gets a new chat where the agent is, at the level it had. The real to-do
 * runner, rooms, run record, placements and chat rows; the other computers are
 * one hand-written face.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, todoTurns } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { DirectChats } from '../../../../services/rooms/direct-chat/direct-chats.js';
import {
  onSeatFollowed,
  type FollowedSeat,
} from '../../../../services/rooms/reseat/seat-followers.js';
import { settleUntil } from '../../../../services/rooms/__tests__/room-test-harness.js';
import { runnerSeams } from '../../../../services/todos/__tests__/todo-turn-fixture.js';
import { TodoService } from '../../../../services/todos/todo-service.js';
import { TodoStore } from '../../../../services/todos/todo-store.js';
import { todoTurnSeams } from '../../../../services/todos/todo-turn-wiring.js';
import { TodoTurns } from '../../../../services/todos/todo-turns.js';
import { ANA, hops, modeAt, movedRoomsHome } from './room-seat-moves.fixture.js';

const AGENT_LEVEL = { asks: 'never', reach: 'everything' } as const;

let home: ReturnType<typeof movedRoomsHome>;
let rooms: ReturnType<typeof home.boot>;
let chats: DirectChats;
let cards: string[];
/** Whether the run record saves a to-do's wake. */
let wakes: boolean;
/** Called once a to-do's seat was read, before its turn is saved. */
let onSeatRead: () => void;
let turns: TodoTurns;
let todos: TodoService;

const direct = () => chats.ensureForAgent(ANA.home, ANA.name);
/** The person gives the agent a to-do, and the runner looks at it. */
async function give(what = 'Water the ferns') {
  const { id } = todos.create(
    { kind: 'person', proven: true },
    { what, assignee: { kind: 'agent', agentId: ANA.id } }
  );
  await turns.pump();
  return id;
}
const rowsOf = (todoId: string) =>
  home.db.select().from(todoTurns).where(eq(todoTurns.todoId, todoId)).all();
/** The Direct chat had a turn on a computer, which the agent then left. */
async function leftBehind(mode?: string) {
  home.place(home.garage);
  const { sessionId } = direct();
  await give('Sweep the shed');
  await settleUntil(() => home.sent.length === 1, 'the first to-do to run');
  await hops();
  if (mode) home.change(sessionId, { permissionMode: mode });
  home.place(home.rented);
  return sessionId;
}

beforeEach(() => {
  home = movedRoomsHome();
  rooms = home.boot({ real: true });
  const { service, store, authors } = rooms;
  chats = new DirectChats({
    store,
    authors,
    rooms: service,
    operator: () => authors.localHuman(),
    ownerViewer: () => rooms.viewer,
  });
  cards = [];
  wakes = true;
  onSeatRead = () => undefined;
  const { readTodo, turnLive, limits } = runnerSeams(home.db);
  turns = new TodoTurns({
    db: home.db,
    readTodo,
    turnLive,
    limits,
    ...todoTurnSeams({
      db: home.db,
      meshCore: () => ({
        get: () => ({ id: ANA.id, name: ANA.name, runtime: 'claude-code' }) as never,
        getProjectPath: () => ANA.home,
      }),
      directChats: {
        chatFor: (agentPath, name) => chats.ensureForAgent(agentPath, name),
        seatFor: async (chat, agentId) => {
          const seat = await chats.turnSeat(chat, agentId);
          onSeatRead();
          return seat;
        },
        postCardOnce: (roomId, todoId) => void cards.push(`${roomId} ${todoId}`),
        agentLevel: async () => AGENT_LEVEL,
      },
      wake: (request) => wakes && rooms.record.wake(request),
    }),
  });
  todos = new TodoService({
    store: new TodoStore(home.db),
    agentExists: () => true,
    mayAssign: () => true,
    rearm: () => undefined,
    onTurnable: (row, chargedTo) => void turns.request(row, chargedTo),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  rooms.record.worker.stop();
  await hops(5);
  home.close();
});

describe('a person’s to-do once their agent moved', () => {
  it('runs first after the move, in the Direct chat’s new chat, at the kept level', async () => {
    const old = await leftBehind(modeAt('claude-code', 'ask'));
    const followed: FollowedSeat[] = [];
    onSeatFollowed(rooms.store, (seat) => followed.push(seat));
    const id = await give();
    await settleUntil(() => home.sent.length === 2, 'the to-do to run there');

    const { roomId, sessionId } = direct();
    expect(sessionId).not.toBe(old);
    expect(home.sent[1]!.request).toMatchObject({
      sessionId,
      agentId: ANA.id,
      unattended: true,
      permissionCeiling: AGENT_LEVEL,
    });
    expect(home.hostOf(sessionId)).toBe(hostRefOf(home.rented));
    expect(home.row(sessionId)?.permissionMode).toBe(modeAt('claude-code', 'ask'));
    expect(turns.lastSessionOf(id)).toBe(sessionId);
    expect(cards.at(-1)).toBe(`${roomId} ${id}`);
    expect(home.moves()).toHaveLength(1);
    expect(followed).toMatchObject([{ fromSessionId: old, toSessionId: sessionId }]);

    // The next one runs there too, with no second move.
    await hops();
    await give('Rake the path');
    await settleUntil(() => home.sent.length === 3, 'the next to-do to run there');
    expect(home.sent[2]!.request.sessionId).toBe(sessionId);
    expect(home.moves()).toHaveLength(1);
  });

  it('runs in a new chat at home, when the old one stayed on a computer', async () => {
    const old = await leftBehind();
    home.place(null);
    const id = await give();
    const { sessionId } = direct();
    expect(sessionId).not.toBe(old);
    expect(turns.lastSessionOf(id)).toBe(sessionId);
    await settleUntil(() => rooms.computer.requests.length === 1, 'the to-do to run here');
    expect(home.sent).toHaveLength(1);
  });

  it('opens the Direct chat where the agent is, when that chat has had no turn', async () => {
    home.place(home.garage);
    const { sessionId } = direct();
    await give();
    await settleUntil(() => home.sent.length === 1, 'the to-do to run there');
    expect(home.sent[0]!.request.sessionId).toBe(sessionId);
    expect(home.moves()).toHaveLength(0);
  });

  it.each([
    ['a mode nobody declares', { permissionMode: 'gone' }],
    ['a runtime nobody knows', { permissionMode: 'default', runtime: 'long-gone' }],
  ])('runs at the strictest level after %s', async (_what, row) => {
    const old = await leftBehind();
    home.change(old, row);
    await give();
    expect(home.row(direct().sessionId)).toMatchObject({
      permissionMode: modeAt('claude-code', 'ask'),
      permissionModeByPerson: true,
    });
  });

  it('is settled again when the agent goes back while its chat is being settled', async () => {
    const old = await leftBehind();
    home.dials.onRead = async () => void home.place(home.garage);
    await give();
    await settleUntil(() => home.sent.length === 2, 'the to-do to run there');
    // The first try starts nothing; the next pass finds the agent back.
    expect(home.sent[1]!.request.sessionId).toBe(old);
    expect(home.moves()).toHaveLength(0);
  });

  it('is settled again when the agent moves right after its chat was read', async () => {
    home.place(home.garage);
    const { sessionId: old } = direct();
    await give('Sweep the shed');
    await settleUntil(() => home.sent.length === 1, 'the first to-do to run');
    await hops();
    onSeatRead = () => void home.place(home.rented);
    await give();
    await settleUntil(() => home.sent.length === 2, 'the to-do to run there');
    expect(direct().sessionId).not.toBe(old);
    expect(home.sent[1]!.request.sessionId).toBe(direct().sessionId);
    expect(home.moves()).toHaveLength(1);
  });

  it('starts nothing in a chat the seat no longer has', async () => {
    await leftBehind();
    const { roomId } = direct();
    onSeatRead = () => {
      onSeatRead = () => undefined;
      rooms.store.rebindRoomSession(roomId, rooms.ana, 'chat-given-by-hand');
    };
    const id = await give();
    await settleUntil(() => home.sent.length === 2, 'the to-do to run');
    expect(home.sent[1]!.request.sessionId).toBe('chat-given-by-hand');
    expect(turns.lastSessionOf(id)).toBe('chat-given-by-hand');
    expect(home.moves()).toHaveLength(0);
  });

  it('does not start when where the chat stays can’t be read, and keeps waiting with that reason', async () => {
    const old = await leftBehind();
    vi.spyOn(rooms.places, 'placeOf').mockImplementation(() => {
      throw new Error('The placement could not be read.');
    });
    const id = await give();
    expect(rowsOf(id)).toMatchObject([
      { status: 'retry', reason: expect.stringContaining('The placement could not be read.') },
    ]);
    expect(direct().sessionId).toBe(old);
  });

  it('waits while the agent is still moving', async () => {
    const old = await leftBehind();
    home.beginMove(home.rented, home.garage);
    const id = await give();
    expect(rowsOf(id)).toMatchObject([
      { status: 'retry', reason: expect.stringContaining('can’t take turns right now') },
    ]);
    expect(direct().sessionId).toBe(old);
  });

  it('moves no seat when its turn can’t be saved', async () => {
    const old = await leftBehind();
    wakes = false;
    const id = await give();
    expect(rowsOf(id)).toMatchObject([{ status: 'retry' }]);
    expect(direct().sessionId).toBe(old);
    expect(home.moves()).toHaveLength(0);
  });

  it('keeps waiting with its reason when the seat’s move can’t be saved', async () => {
    const old = await leftBehind();
    vi.spyOn(rooms.store, 'rebindRoomSession').mockReturnValue(false);
    const id = await give();
    expect(rowsOf(id)).toMatchObject([{ status: 'retry' }]);
    expect(direct().sessionId).toBe(old);
    expect(home.moves()).toHaveLength(0);
  });
});
