/**
 * @vitest-environment node
 *
 * A chat's first start on another computer (spec `space-computer-contract` §6.3; step W20): the
 * home saves what started the chat and its agent, and uses up its reservation, before the start is
 * sent, and sends nothing it could not save. On the home startup composes
 * (`two-computers-rig.ts`).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import {
  chatComputerBindings,
  eq,
  sessionBirthAllocations,
  sessionMetadata,
  type InternalBirthSource,
} from '@dorkos/db';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { chatReadOutsideWords } from '../../../../services/core/turn-power/chat-outside-words.js';
import { setChatTurnRecordDb } from '../../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { getRunRecord } from '../../../../services/runs/index.js';
import { refuseChatRows } from '../../__tests__/chat-rows-refused.fixture.js';
import { TestHome, type TwoComputers } from '../../__tests__/two-computers-rig.js';
import { localTodoStarts } from '../../todo-starts.js';
import { runChatsElsewhere } from '../run-chats-elsewhere.js';

const SOON = 60_000;
const NOW = '2026-12-31T09:00:00.000Z';

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
let two: TwoComputers;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  runtimeRegistry.setDb(home.db);
}, 60_000);
beforeEach(async () => {
  two = await home.twoComputers();
});
afterEach(() => home.retire());
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

const rowOf = (chat: string) =>
  home.db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get();
const reserved = (chat: string) =>
  home.db
    .select()
    .from(sessionBirthAllocations)
    .where(eq(sessionBirthAllocations.sessionId, chat))
    .all().length;
const boundThere = (chat: string) =>
  home.db.select().from(chatComputerBindings).where(eq(chatComputerBindings.sessionId, chat)).all()
    .length;
/** Keep a chat's id for its first turn, as whoever makes the chat does. */
const reserve = (sessionId: string, internalSource: InternalBirthSource) =>
  home.db
    .insert(sessionBirthAllocations)
    .values({ version: 1, sessionId, createdAt: NOW, sourceKind: 'internal', internalSource })
    .run();

/** Start a turn in a chat, as what `origin` names does. */
function start(origin: TurnOrigin, chat: string = randomUUID(), over: object = {}) {
  const { agentId } = two;
  const words = { content: 'Tidy the workshop.', origin, tier: 'owner' };
  const { runId } = getRunRecord()!.port.start({
    sessionId: chat,
    agentId,
    ...words,
    ...over,
  } as never);
  return { runId, chat, agentId };
}
/** Start it, and take it to its end on the computer. */
async function ran(origin: TurnOrigin, chat?: string, over?: object): Promise<string> {
  const run = start(origin, chat, over);
  await home.begin(two.a, run);
  await home.answer(two.a.fact({ kind: 'ended', runId: run.runId, ending: 'completed' } as never));
  await home.settle();
  return run.chat;
}

it.each(['outside-sender', 'connector-event'] as const)(
  'keeps outside words on a chat an %s opened, after a clean turn and a restart',
  async (kind) => {
    const chat = await ran({ kind });
    await ran({ kind: 'interactive' }, chat);
    setChatTurnRecordDb(home.db);
    expect(chatReadOutsideWords(chat)).toBe(true);
    expect(rowOf(chat)).toMatchObject({
      launchOrigin: kind,
      agentPath: home.homeOf(two.agentId),
      permissionMode: null,
    });
    // A chat the person opened holds none.
    expect(chatReadOutsideWords(await ran({ kind: 'interactive' }))).toBe(false);
  }
);

it('saves who started a spin-off, and that nobody cleared it', async () => {
  const launchedBy = ulid();
  expect(rowOf(await ran({ kind: 'agent-launch', launchedBy }))).toMatchObject({
    launchOrigin: 'agent-launch',
    launchedBy,
    spinOffStart: 'clean',
  });
});

it.each([
  ['a heartbeat', 'heartbeat', { kind: 'heartbeat', chatDate: '2026-12-31' }],
  ['a to-do', 'chat-message', { kind: 'server-mint', owner: 'todo-turn' }],
  ['a mini app', 'extension-message', { kind: 'server-mint', owner: 'agent-send' }],
] as const)(
  'saves the origin and agent of a chat %s opened, and uses up its reservation',
  async (_name, kind, source) => {
    const chat = randomUUID();
    if ('owner' in source && source.owner === 'todo-turn') {
      const turn = { sessionId: chat, startedAt: NOW } as never;
      home.db.transaction((tx) => localTodoStarts(home.db)!.reserveChat(tx, turn));
    } else {
      const own = { mintedSessionId: chat };
      const agent = source.kind === 'heartbeat' ? { agentId: two.agentId } : {};
      reserve(chat, { ...source, ...own, ...agent } as InternalBirthSource);
    }
    expect(reserved(chat)).toBe(1);
    await ran({ kind }, chat);
    expect(rowOf(chat)).toMatchObject({
      launchOrigin: kind,
      agentPath: home.homeOf(two.agentId),
      runtime: `remote:${two.a.hostId}:claude-code`,
    });
    expect(reserved(chat)).toBe(0);
  }
);

it('never spends an orphan Direct reservation on a chat message', async () => {
  const chat = randomUUID();
  reserve(chat, {
    kind: 'room-seat',
    roomId: 'r',
    authorId: 'a',
    boundSessionId: chat,
    seatCreatedAt: NOW,
  });
  const { runId } = start({ kind: 'chat-message' }, chat);
  await home.pass(3_000);
  expect(two.a.ran(runId)).toBe(false);
  expect([boundThere(chat), reserved(chat)]).toEqual([0, 1]);
  expect(rowOf(chat)).toBeUndefined();
});

it('keeps the origin a chat already has', async () => {
  const chat = randomUUID();
  home.db
    .insert(sessionMetadata)
    .values({ sessionId: chat, launchOrigin: 'outside-sender', createdAt: NOW })
    .run();
  await ran({ kind: 'interactive' }, chat);
  expect(rowOf(chat)).toMatchObject({
    launchOrigin: 'outside-sender',
    agentPath: home.homeOf(two.agentId),
  });
});

it('starts a schedule’s chat with its agent, or none when its run was capped or cannot be read', async () => {
  const runs = new Map<string, { scheduleId: string; cappedAt?: string }>();
  Object.assign(home.refs, {
    taskStore: {
      getRun: (id: string) => runs.get(id) ?? null,
      getTask: () => ({ id: 'task', name: 'Daily notes', prompt: 'Write the notes.' }),
    },
  });
  /** A scheduled turn, for a run the task store holds or not. */
  const scheduled = (run?: { cappedAt?: string }, chat?: string) => {
    const id = ulid();
    if (run) runs.set(id, { scheduleId: 'task', ...run });
    const task = { permissionMode: 'default' };
    return ran({ kind: 'schedule' }, chat, {
      originRef: `dork:run:${id}`,
      task,
      unattended: true,
    });
  };
  const agentPath = home.homeOf(two.agentId);
  expect(rowOf(await scheduled({}))).toMatchObject({ launchOrigin: 'schedule', agentPath });

  for (const run of [{ cappedAt: NOW }, undefined]) {
    const chat = await scheduled(run);
    expect(rowOf(chat)).toMatchObject({ launchOrigin: 'schedule', agentPath: null });
    await scheduled({}, chat);
    expect(rowOf(chat)?.agentPath).toBeNull();
  }

  // The scheduler saved the chat first, with no agent for its capped run.
  const saved = randomUUID();
  runChatsElsewhere.recordChat(home.db, saved, undefined, undefined);
  await scheduled({}, saved);
  expect(rowOf(saved)).toMatchObject({ launchOrigin: 'schedule', agentPath: null });
  Object.assign(home.refs, { taskStore: undefined });
});

it('sends nothing into a chat another agent has', async () => {
  const chat = randomUUID();
  const other = { agentPath: '/agents/someone-else', launchOrigin: 'interactive' };
  home.db
    .insert(sessionMetadata)
    .values({ sessionId: chat, createdAt: NOW, ...other })
    .run();
  const { runId } = start({ kind: 'interactive' }, chat);
  await home.until(() => home.run(runId).status === 'cancelled', SOON);
  expect(home.run(runId).endingDetail.cancelledBecause).toBe('start_failed');
  expect(two.a.ran(runId)).toBe(false);
  expect(boundThere(chat)).toBe(0);
  expect(rowOf(chat)).toMatchObject({ ...other, runtime: null });
});

it('waits for the agent list after a restart, then goes; ends only when the agent is gone', async () => {
  const { meshCore } = home.refs;
  Object.assign(home.refs, { meshCore: undefined });
  const early = start({ kind: 'interactive' });
  await home.pass(5_000);
  expect(home.run(early.runId)).toMatchObject({
    status: 'queued',
    waitReason: 'computer_not_ready',
  });
  Object.assign(home.refs, { meshCore });
  await home.begin(two.a, early);
  expect(rowOf(early.chat)?.agentPath).toBe(home.homeOf(two.agentId));

  Object.assign(home.refs, {
    meshCore: { ...meshCore, getProjectPath: () => undefined, get: () => undefined },
  });
  const late = start({ kind: 'interactive' });
  await home.until(() => home.run(late.runId).status === 'cancelled', SOON);
  expect(two.a.ran(late.runId)).toBe(false);
  Object.assign(home.refs, { meshCore });
});

it('sends nothing when the chat’s records cannot be saved, and goes once they can', async () => {
  const chat = randomUUID();
  reserve(chat, { kind: 'server-mint', owner: 'agent-send', mintedSessionId: chat });
  const allow = refuseChatRows(home.db);
  const { runId, agentId } = start({ kind: 'extension-message' }, chat);
  await home.pass(3_000);
  expect(two.a.ran(runId)).toBe(false);
  expect(home.run(runId).status).toBe('queued');
  expect([boundThere(chat), reserved(chat)]).toEqual([0, 1]);
  allow();
  await home.begin(two.a, { runId, chat, agentId });
  expect(rowOf(chat)?.launchOrigin).toBe('extension-message');
  expect([boundThere(chat), reserved(chat)]).toEqual([1, 0]);
});
