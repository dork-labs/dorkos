/** The first real turn in Direct, a handoff, a welcome-back offer or a standalone to-do. */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { eq, roomSessions, sessionBirthAllocations, sessionMetadata, todoTurns } from '@dorkos/db';
import { MeshCore } from '@dorkos/mesh';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createDirectChatRoutes } from '../../../routes/direct-chats.js';
import { createSessionRoutes } from '../../../routes/sessions.js';
import { initConfigManager } from '../../core/config-manager.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { handOverTurn, setRoomSlotSeat, turnPort } from '../../runs/index.js';
import { todoDirectChatPort } from '../../todos/todo-direct-chat.js';
import { localTodoStarts } from '../../../startup/computers/todo-starts.js';
import { wireTodos } from '../../todos/todo-wiring.js';
import { wakeTurnLive } from '../../runs/effects/wake-turn-live.js';
import { WorkQueueStore } from '../../work-queue/work-queue-store.js';
import {
  createAgentLookup,
  createRoomSubsystem,
  setRoomService,
  type RoomSubsystem,
} from '../index.js';
import { chatDoorGroup } from '../../../routes/__tests__/chat-read-routes.js';
import { wireDirectChats } from '../direct-chat/index.js';
import { decodeHandoffEnvelope } from '../handoff/handoff-envelope.js';
import { ANA, BO, REAL_ROOT, useRealRoomTurnDoor } from './room-real-door.fixture.js';
import { postAs, viewerOf } from './room-viewers.js';

const world = useRealRoomTurnDoor();
const target = swappableServer();
let rooms: RoomSubsystem;
let disconnect: () => void;

beforeAll(() => {
  const home = join(REAL_ROOT, 'owner');
  const dorkHome = join(home, '.dork');
  mkdirSync(dorkHome, { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  initConfigManager(dorkHome);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(REAL_ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  rooms = createRoomSubsystem({ db: world.db });
  setRoomService(rooms.service);
  const line = rooms.service.connectTurnLine(world.record.line);
  setRoomSlotSeat(line.slots);
  disconnect = line.disconnect;
});
afterEach(() => {
  rooms.service.dispose();
  disconnect();
});

function newChannel() {
  const viewer = viewerOf(rooms.service, rooms.authors.localHuman().id);
  return rooms.service.createRoom(
    { kind: 'channel', title: 'Orchard', agentPaths: [ANA.home], members: [] },
    viewer
  );
}

/** The to-do runner's run record answers and queue settings, over this world's store. */
function todoRunnerSeams() {
  return {
    db: world.db,
    wake: world.record.wake,
    turnLive: (turnId: string) => wakeTurnLive(world.record, 'todo', turnId),
    limits: new WorkQueueStore(world.db),
    onRunEnded: () => undefined,
    onAgentResumed: () => undefined,
    chatHolds: () => false,
  };
}

function allocation(id: string) {
  return world.db
    .select()
    .from(sessionBirthAllocations)
    .where(eq(sessionBirthAllocations.sessionId, id))
    .get();
}

function metadata(id: string) {
  return world.db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
}

function pendingSeat(roomId: string, authorId: string) {
  const id = rooms.store.getRoomSession(roomId, authorId);
  if (id === null) throw new Error('Expected the new room seat');
  const seat = world.db.select().from(roomSessions).where(eq(roomSessions.sessionId, id)).get();
  expect(seat).toBeDefined();
  expect(allocation(id)).toMatchObject({
    sessionId: id,
    sourceKind: 'internal',
    createdAt: seat!.createdAt,
    internalSource: {
      kind: 'room-seat',
      roomId,
      authorId,
      boundSessionId: id,
      seatCreatedAt: seat!.createdAt,
    },
  });
  expect(metadata(id)).toBeUndefined();
  return id;
}

function expectBound(id: string, origin: 'interactive' | 'room') {
  expect(metadata(id)).toMatchObject({
    sessionId: id,
    runtime: world.runtime.type,
    agentPath: ANA.home,
    launchOrigin: origin,
    modelLaunchState: 'pending-v1',
  });
  expect(allocation(id)).toBeUndefined();
  expect(world.runtime.sendMessage.mock.calls.filter(([sentId]) => sentId === id)).toHaveLength(1);
}

async function* orchardUpdate(): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'The orchard update is ready.' } };
  yield { type: 'done', data: {} };
}

it('opens Direct on its own seat and hands its draft to a different fresh room seat', async () => {
  const { authors, store, service } = rooms;
  const agents = createAgentLookup(world.db);
  wireDirectChats({ authors, store, rooms: service, turns: world.record.port });
  const server = target.mount(
    honoGroupListener([
      {
        path: '/api/direct-chats',
        routes: createDirectChatRoutes(() => ({
          getByPath: (path) => agents.byPath(path) ?? undefined,
        })),
      },
      {
        path: '/api/sessions',
        routes: createSessionRoutes({
          roomSessionPlace: world.place,
          turns: { handOver: handOverTurn, port: turnPort },
        }),
      },
      chatDoorGroup(),
    ])
  );
  const open = () => request(server).post('/api/direct-chats').send({ agentPath: ANA.home });
  const opened = await open();
  expect(opened.status).toBe(200);
  const author = authors.resolveAgent(ANA.home, 'Ana');
  const caller = pendingSeat(opened.body.roomId, author.id);
  expect(opened.body.sessionId).toBe(caller);
  expect((await open()).body).toEqual(opened.body);
  world.runtime.withScenarios([orchardUpdate, world.script]);
  const sent = await request(server).post(`/api/sessions/${caller}/messages`).send({
    content: 'Prepare an orchard update',
    create: true,
    cwd: ANA.home,
  });
  expect(sent.status).toBe(202);
  expect(sent.body.sessionId).toBe(caller);
  await vi.waitFor(() => expect(world.record.port.list(caller)[0]?.ending).toBe('completed'));
  expectBound(caller, 'interactive');

  const channel = newChannel();
  service.handoffs.initializeDurable(() => {});
  const accepted = service.handoffs.handOff({
    callerSessionId: caller,
    author,
    roomId: channel.id,
    text: 'The orchard is ready.',
    verbatim: false,
  });
  let seat: string;
  try {
    seat = pendingSeat(channel.id, author.id);
    const receipt = await accepted;
    expect(receipt).toMatchObject({ handedOff: true, handoffId: expect.any(String) });
    const stored = store.handoffOutbox.readOwned(String(receipt.handoffId), author.id);
    expect(decodeHandoffEnvelope(stored!.envelopeJson)).toMatchObject({
      source: { callerSessionId: caller },
      seat: { roomId: channel.id, authorId: author.id, sessionId: seat, canonicalSessionId: seat },
    });
  } finally {
    await service.handoffs.idle();
  }
  expect(seat).not.toBe(caller);
  expectBound(seat, 'room');
  expectBound(caller, 'interactive');
  expect(world.runtime.sendMessage).toHaveBeenCalledTimes(2);
});

it('uses the new seat for the welcome-back offer after the agent posts its status', async () => {
  const channel = newChannel();
  const author = rooms.authors.resolveAgent(ANA.home, 'Ana');
  const entry = postAs(rooms.service, channel.id, {
    authorId: author.id,
    text: 'I sorted the orchard notes.',
  });
  expect(rooms.store.getRoomSession(channel.id, author.id)).toBeNull();
  const offer = rooms.service.askAside({
    roomId: channel.id,
    authorId: author.id,
    aboutEntryId: entry.id,
    prompt: 'Is there a next step?',
  });
  let seat: string;
  try {
    seat = pendingSeat(channel.id, author.id);
  } finally {
    await offer;
  }
  expectBound(seat, 'room');
  expect(world.runtime.sendMessage).toHaveBeenCalledTimes(1);
});

it('runs a person’s first and next to-do on the same Direct seat', async () => {
  const { authors, store, service } = rooms;
  const direct = wireDirectChats({ authors, store, rooms: service, turns: world.record.port });
  const mesh = new MeshCore({ db: world.db, defaultScanRoot: REAL_ROOT });
  const runtime = new FakeAgentRuntime(mesh.get(ANA.id)!.runtime);
  runtime.withScenarios([orchardUpdate, orchardUpdate]);
  runtimeRegistry.register(runtime);
  const todos = wireTodos({
    reserveChat: localTodoStarts(world.db)?.reserveChat,
    meshCore: () => mesh,
    ...todoRunnerSeams(),
  });
  try {
    const ceiling = await todoDirectChatPort(world.db).agentLevel(ANA.home, runtime.type);
    const assign = async (what: string) => {
      const todo = todos.todos.create(
        { kind: 'person', proven: true },
        { what, assignee: { kind: 'agent', agentId: ANA.id } }
      );
      return vi.waitFor(() => {
        const chat = todos.todoTurns.lastSessionOf(todo.id);
        if (!chat) throw new Error('Waiting for the to-do and its wake');
        return { chat, todoId: todo.id };
      });
    };
    const { chat: id, todoId } = await assign('Describe the orchard');
    const seat = direct.forSession(id)!;
    expect(pendingSeat(seat.roomId, seat.agentAuthorId)).toBe(id);
    const run = async (count: number, askedBy: string) => {
      await world.record.worker.runOnce();
      const latest = world.record.port.list(id).at(-1)!;
      expect(world.record.store.get(latest.id)?.askedByRef).toBe(`dork:todo:${askedBy}`);
      expect(world.record.effects.openStartOf(latest.id)?.outcome ?? {}).not.toHaveProperty(
        'error'
      );
      await vi.waitFor(() => {
        const runs = world.record.port.list(id);
        expect(runs).toHaveLength(count);
        expect(runs.at(-1)).toMatchObject({
          origin: { kind: 'chat-message' },
          ending: 'completed',
        });
      });
      expect(runtime.sendMessage).toHaveBeenCalledTimes(count);
      expect(runtime.sendMessage.mock.lastCall?.[0]).toBe(id);
      expect(runtime.sendMessage.mock.lastCall?.[2]?.permissionCeiling).toEqual(ceiling);
      expect(allocation(id)).toBeUndefined();
      expect(metadata(id)).toMatchObject({
        agentPath: ANA.home,
        runtime: runtime.type,
        launchOrigin: 'chat-message',
        modelLaunchState: 'pending-v1',
      });
    };
    await run(1, todoId);
    const next = await assign('Summarize the orchard update');
    expect(next.chat).toBe(id);
    expect(allocation(id)).toBeUndefined();
    await run(2, next.todoId);
  } finally {
    todos.stop();
    mesh.close();
  }
});

it.each(['completed', 'restart', 'queued', 'changed'])(
  'runs an agent-assigned to-do in its own chat (%s)',
  async (outcome) => {
    const mesh = new MeshCore({ db: world.db, defaultScanRoot: REAL_ROOT });
    const runtime = new FakeAgentRuntime(mesh.get(ANA.id)!.runtime);
    async function* working(): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', data: { text: 'Counting' } };
      await new Promise<never>(() => undefined);
    }
    runtime.withScenarios(outcome === 'restart' ? [working, orchardUpdate] : [orchardUpdate]);
    runtimeRegistry.register(runtime);
    const todos = wireTodos({
      reserveChat: localTodoStarts(world.db)?.reserveChat,
      meshCore: () => mesh,
      ...todoRunnerSeams(),
    });
    const level = { asks: 'when-risky', reach: 'workspace' } as const;
    try {
      const todo = todos.todos.create(
        { kind: 'agent', agentId: BO.id, level, marks: {} },
        { what: 'Count the apple trees', assignee: { kind: 'agent', agentId: ANA.id } }
      );
      const id = await vi.waitFor(() => {
        const chat = todos.todoTurns.lastSessionOf(todo.id);
        if (!chat) throw new Error('Waiting for the separate chat and wake');
        return chat;
      });
      const turn = world.db.select().from(todoTurns).where(eq(todoTurns.todoId, todo.id)).get()!;
      expect(allocation(id)).toMatchObject({
        sessionId: id,
        version: 1,
        createdAt: turn.startedAt,
        sourceKind: 'internal',
        internalSource: { kind: 'server-mint', owner: 'todo-turn', mintedSessionId: id },
      });
      expect(metadata(id)).toBeUndefined();
      if (outcome === 'queued') {
        const reserved = allocation(id);
        expect(world.record.port.list(id)).toEqual([]);
        world.restart({ continuesCut: true });
        expect(allocation(id)).toEqual(reserved);
        expect(runtime.sendMessage).not.toHaveBeenCalled();
      }
      if (outcome === 'changed') {
        world.db.update(todoTurns).set({ agentId: BO.id }).where(eq(todoTurns.id, turn.id)).run();
      }
      await world.record.worker.runOnce();
      const run = world.record.port.list(id).at(-1)!;
      if (outcome === 'changed') {
        expect(world.record.effects.openStartOf(run.id)?.outcome).toHaveProperty('error');
        expect(runtime.sendMessage).not.toHaveBeenCalled();
        expect(metadata(id)).toBeUndefined();
        expect(allocation(id)?.createdAt).toBe(turn.startedAt);
        return;
      }
      expect(world.record.effects.openStartOf(run.id)?.outcome ?? {}).not.toHaveProperty('error');
      expect(allocation(id)).toBeUndefined();
      if (outcome === 'restart') {
        await vi.waitFor(() => expect(world.record.store.get(run.id)?.status).toBe('running'));
        const birth = metadata(id)!;
        world.restart({ continuesCut: true });
        expect(world.record.store.get(run.id)?.endingDetail.restart).toBe('continued');
        await world.record.worker.runOnce();
        const next = world.record.port.list(id).at(-1)!;
        expect(next).toMatchObject({ attempt: 2, continuesRunId: run.id });
        expect(world.record.effects.openStartOf(next.id)?.outcome ?? {}).not.toHaveProperty(
          'error'
        );
        await vi.waitFor(() => expect(world.record.store.get(next.id)?.ending).toBe('completed'));
        expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
        expect(runtime.sendMessage.mock.lastCall?.[0]).toBe(id);
        expect(runtime.sendMessage.mock.lastCall?.[1]).toContain('DorkOS restarted');
        expect(runtime.sendMessage.mock.lastCall?.[2]?.permissionCeiling).toEqual(level);
        expect(metadata(id)).toMatchObject({
          createdAt: birth.createdAt,
          runtime: runtime.type,
          agentPath: ANA.home,
          launchOrigin: 'chat-message',
          modelLaunchState: birth.modelLaunchState,
        });
        expect(allocation(id)).toBeUndefined();
        return;
      }
      await vi.waitFor(() => {
        expect(world.record.port.list(id)).toMatchObject([
          { origin: { kind: 'chat-message' }, ending: 'completed' },
        ]);
      });
      expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
      expect(runtime.sendMessage.mock.lastCall?.[0]).toBe(id);
      expect(runtime.sendMessage.mock.lastCall?.[2]?.permissionCeiling).toEqual(level);
      expect(metadata(id)).toMatchObject({
        agentPath: ANA.home,
        runtime: runtime.type,
        launchOrigin: 'chat-message',
        modelLaunchState: 'pending-v1',
      });
    } finally {
      todos.stop();
      mesh.close();
    }
  }
);
