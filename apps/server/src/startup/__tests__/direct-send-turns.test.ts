/**
 * A direct send from acceptance to its reply (spec `send-to-an-agent`, D7),
 * through the deps boot builds (`agent-persona-deps.ts`), the real run record
 * and the real computer face: a new chat's first turn binds it to the agent's
 * home, the reply is read by its run, the same key keeps that chat, a chat
 * that is gone is replaced (P18), and a revoked key's waiting run never starts
 * (P17). Only the runtime underneath and the agent registry are doubles.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agents, agentSends, eq, sessionMetadata, type Db } from '@dorkos/db';
import { MeshCore } from '@dorkos/mesh';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import { clampModeToCeiling } from '@dorkos/shared/permission-semantics';
import type { HistoryMessage, StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import type { CapabilityHandlerContext } from '../../services/core/capabilities/registry.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../services/core/turn-power/turn-levels.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import { writeSendPolicy } from '../../services/mesh/send-policy/send-policy-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { ensureDorkBot } from '../../services/mesh/ensure-dorkbot.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { replyFor } from '../../services/runs/sends/run-doors.js';
import { sendToAgent } from '../../services/runs/sends/send-capability.js';
import type { DirectSendDeps } from '../../services/runs/sends/send-deps.js';
import {
  dispatchMessage,
  listQueuedMessages,
  resetMessageDispatcher,
} from '../../services/session/message-dispatcher.js';
import {
  getMessageQueueStore,
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { cancelQueuedMessage } from '../../services/session/queued-message-edits.js';
import { getOrCreateProjector } from '../../services/session/session-state-projector.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../services/session/turn-port/index.js';
import { directSendDepsFor } from '../steps/agent-persona-deps.js';
import { runCallerRevoked } from '../steps/permissions/run-sender.js';
// Hands the registry a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const AGENT = '01JZAGENTAAA0000000000000A';
const KEY = 'key-build-bot';
const caller = { kind: 'program', accountId: 'owner-1', keyId: KEY } as const;
/** The agent that sends and reads, in the agent cases. */
const READER = { id: '01JZAGENTBBB0000000000000B', home: '/agents/fox' } as const;

let db: Db;
let home: string;
let runtime: FakeAgentRuntime;
let deps: DirectSendDeps;

const turn = async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'Drafted.' } };
  yield { type: 'done', data: {} };
};

const send = (
  input: {
    to?: string;
    conversationKey?: string;
    idempotencyKey?: string;
    waitSeconds?: number;
  } = {}
) =>
  sendToAgent(
    { logger: noopLogger, directSendDeps: deps },
    { to: AGENT, words: 'Draft the notes.', ...input },
    { caller } as CapabilityHandlerContext
  );

/** Hand over what waits, and wait for a run's end. */
async function ended(runId: string) {
  await getRunRecord()!.worker.runOnce();
  await vi.waitFor(() => expect(getRunRecord()!.store.get(runId)?.endedAt).toBeTruthy());
  return getRunRecord()!.store.get(runId)!;
}

/** Wait until this many sends are accepted. */
const saves = (count: number) =>
  vi.waitFor(() => expect(db.select().from(agentSends).all()).toHaveLength(count));

const saved = (chat: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get();
const chatId = (ref: string) => ref.slice('dork:chat:'.length);

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'direct-send-')));
  db = installPrograms([{ id: KEY }]);
  const now = new Date().toISOString();
  runtime = new FakeAgentRuntime();
  const agent = { id: AGENT, name: 'Owl', projectPath: home, runtime: runtime.type };
  db.insert(agents)
    .values({ ...agent, registeredAt: now, updatedAt: now })
    .run();
  registerTestHomes([home]);
  setRunAgentResolver((folder) => (folder === home ? AGENT : undefined));
  setMessageQueueStore(new MessageQueueStore(db));
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtime.type);
  runtime.withScenarios([turn, turn, turn]);
  serve({
    get: (id) => (id === AGENT ? agent : undefined),
    getProjectPath: (id) => (id === AGENT ? home : undefined),
    listWithPaths: () => [agent],
  });
});

/** Boot the run record, the computer face and the send's deps over an agent registry. */
function serve(registry: {
  get: (id: string) => object | undefined;
  getProjectPath: (id: string) => string | undefined;
  listWithPaths: () => { id: string; name: string; projectPath: string }[];
}): void {
  const getProjectPath = (id: string) => registry.getProjectPath(id);
  const computer = createComputerTurnPort({
    meshCore: () => ({ getProjectPath, listWithPaths: () => registry.listWithPaths() }),
    roomSessionPlace: () => undefined,
  });
  installRunRecord(db, {
    epoch: '01BOOTEPOCHD1RECTSEND00001',
    agentHome: () => getProjectPath,
    computer: () => computer,
    callerRevoked: runCallerRevoked(db),
  });
  deps = directSendDepsFor(db, () => registry as never, {
    agentIdForPath: (path) => (path === READER.home ? READER.id : undefined),
    resolveChat: (id) => id,
    liveRun: () => ({ agentId: READER.id }),
    projectorBusy: () => false,
    chatAgentPath: async () => READER.home,
  }).directSendDeps;
}

afterEach(() => {
  uninstallRunRecord();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  setRunAgentResolver(undefined);
  installProgramReach(null);
  clearTestHomes();
  rmSync(home, { recursive: true, force: true });
});

it('runs a new chat’s first turn in the agent’s home, and the same key keeps the chat', async () => {
  const first = await send({ conversationKey: 'launch' });
  expect(await ended(first.runId)).toMatchObject({ ending: 'completed', agentId: AGENT });
  expect(saved(chatId(first.chat))).toMatchObject({
    agentPath: home,
    launchOrigin: 'direct-send',
  });
  expect(String(runtime.sendMessage.mock.calls[0]![1])).toContain('Draft the notes.');
  // Its owner can tell whose chat it is (§6.4).
  await vi.waitFor(() =>
    expect(runtime.renameSession).toHaveBeenCalledWith(expect.any(String), `From ${KEY}`, home)
  );

  const second = await send({ conversationKey: 'launch' });
  expect(second.chat).toBe(first.chat);
  expect((await ended(second.runId)).ending).toBe('completed');
  expect(runtime.sendMessage.mock.calls.map((call) => call[2]?.cwd)).toEqual([home, home]);
  // Named once: a later send never writes over a name somebody gave the chat.
  expect(runtime.renameSession).toHaveBeenCalledTimes(1);

  // The chat is gone (P18): the same key opens a new one.
  db.delete(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, chatId(first.chat)))
    .run();
  runtimeRegistry.setDb(db);
  const third = await send({ conversationKey: 'launch' });
  expect(third.chat).not.toBe(first.chat);
  expect((await ended(third.runId)).ending).toBe('completed');
});

it('answers with the reply when the run ends inside the wait', async () => {
  runtime.getMessageHistory.mockImplementation(async () => [
    { id: 'm1', role: 'user', content: 'Draft the notes.' },
    { id: 'm2', role: 'assistant', content: 'Drafted.', timestamp: new Date().toISOString() },
  ]);
  const waiting = send({ waitSeconds: 20 });
  await saves(1);
  await getRunRecord()!.worker.runOnce();
  expect((await waiting).reply).toMatchObject({ text: 'Drafted.', moreInChat: false });
});

it('never starts a waiting run whose key was revoked (P17)', async () => {
  const waiting = send({ waitSeconds: 20 });
  await saves(1);
  db.$client.prepare('DELETE FROM apikey WHERE id = ?').run(KEY);
  await getRunRecord()!.worker.runOnce();
  // The caller's wait ends with the run, not twenty seconds later.
  const answer = await waiting;
  expect(answer).toMatchObject({ status: 'cancelled' });
  expect(answer.reply).toBeUndefined();
  const run = getRunRecord()!.store.get(answer.runId)!;
  expect(run.status).toBe('cancelled');
  expect(JSON.stringify(run.endingDetail)).toContain('caller_revoked');
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it('never starts a send that waited for a program once its key was revoked (P17)', async () => {
  let ask: TurnSlotAsk | undefined;
  (runtime as AgentRuntime).claimTurnSlot = (_chat, waiting) => {
    ask = waiting;
    return { ready: false, cancel: () => undefined };
  };
  runtimeRegistry.register(runtime);
  const { runId } = await send();
  await getRunRecord()!.worker.runOnce();
  await vi.waitFor(() => expect(ask).toBeDefined());
  db.$client.prepare('DELETE FROM apikey WHERE id = ?').run(KEY);
  ask!.onAnswer(() => undefined);
  const run = await ended(runId);
  expect(run).toMatchObject({ ending: 'refused', endingDetail: { refusal: 'caller-revoked' } });
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

/** A turn that works until its `release` is called. */
function heldTurn() {
  const hold = { release: () => {} };
  const held = async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'text_delta', data: { text: 'Working.' } };
    await new Promise<void>((resolve) => (hold.release = resolve));
    yield { type: 'done', data: {} };
  };
  return { held, release: () => hold.release() };
}

it('waits behind a person’s message with its real place, and a person can remove it (P14)', async () => {
  const { held, release } = heldTurn();
  runtime.withScenarios([held, turn, turn]);
  const busy = await send({ conversationKey: 'launch' });
  await getRunRecord()!.worker.runOnce();
  await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledTimes(1));
  const chat = chatId(busy.chat);
  await dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: chat,
    clientId: 'web-person-window',
    content: 'the person’s words',
    projector: getOrCreateProjector(chat, home),
    runtime,
    cwd: home,
  });

  const [removed, kept] = [
    { conversationKey: 'launch', idempotencyKey: 'second' },
    { conversationKey: 'launch', idempotencyKey: 'third' },
  ];
  const first = await send(removed);
  expect(first).toMatchObject({ status: 'queued', queuePosition: 2 });
  // Before the first send is a queue row, and once both are.
  const last = await send(kept);
  expect(last).toMatchObject({ status: 'queued', queuePosition: 3 });
  expect(await send(removed)).toMatchObject({ repeat: true, queuePosition: 2 });
  await getRunRecord()!.worker.runOnce();
  expect(await send(removed)).toMatchObject({ repeat: true, queuePosition: 2 });
  expect(await send(kept)).toMatchObject({ repeat: true, queuePosition: 3 });

  const rows = listQueuedMessages(chat);
  expect(rows.map((row) => row.content)).toEqual([
    'the person’s words',
    expect.stringContaining(KEY),
    expect.stringContaining(KEY),
  ]);
  // A person moves the last one up: a repeat answers the place the chat now shows.
  getMessageQueueStore()!.move(rows[2]!.id, { before: rows[1]!.id });
  expect(await send(kept)).toMatchObject({ queuePosition: 2 });
  expect(await send(removed)).toMatchObject({ queuePosition: 3 });
  cancelQueuedMessage(chat, rows[1]!.id);
  expect(getRunRecord()!.store.get(first.runId)?.status).toBe('cancelled');

  release();
  expect((await ended(last.runId)).ending).toBe('completed');
  expect(runtime.sendMessage.mock.calls.slice(1).map((call) => String(call[1]))).toEqual([
    'the person’s words',
    expect.stringContaining('Draft the notes.'),
  ]);
});

it('drains each waiting send with its own run’s ceiling and marks (P49)', async () => {
  const { held, release } = heldTurn();
  runtime.withScenarios([held, turn, turn]);
  const busy = await send({ conversationKey: 'launch' });
  await getRunRecord()!.worker.runOnce();
  await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledTimes(1));

  // Two sends wait behind it. The owner raises the program between them, so
  // each was accepted under its own level and mark.
  const lowest = await send({ conversationKey: 'launch' });
  await getRunRecord()!.worker.runOnce();
  const level = { asks: 'when-risky', reach: 'edit' };
  db.$client
    .prepare(
      `INSERT INTO program_callers (key_id, level_json, words_trusted, reach, updated_at)
       VALUES (?, ?, 1, 'own', 'now')`
    )
    .run(KEY, JSON.stringify(level));
  const raised = await send({ conversationKey: 'launch' });
  await getRunRecord()!.worker.runOnce();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
  expect(db.$client.prepare('SELECT origin_kind FROM session_message_queue').all()).toEqual([
    { origin_kind: 'direct-send' },
    { origin_kind: 'direct-send' },
  ]);

  release();
  for (const answer of [busy, lowest, raised]) {
    expect((await ended(answer.runId)).ending).toBe('completed');
  }
  const [, second, third] = runtime.sendMessage.mock.calls.map((call) => call[2]);
  expect(second).toMatchObject({
    permissionCeiling: { asks: 'always', reach: 'read' },
    carriedMarks: { outsider: true },
  });
  expect(third).toMatchObject({ permissionCeiling: level });
  expect(third?.carriedMarks).toBeUndefined();
});

it.each([
  ['the history keeps each message’s id', true],
  ['the history has only times', false],
])('reads two back-to-back runs each with its own reply, when %s', async (_name, keepsIds) => {
  const history: HistoryMessage[] = [];
  const says = (...texts: string[]) =>
    async function* (_chat: string, words: string, opts?: MessageOpts) {
      const id = keepsIds ? opts!.messageId! : `m${history.length}`;
      history.push({ id, role: 'user', content: words, timestamp: new Date().toISOString() });
      for (const content of texts) {
        const timestamp = new Date().toISOString();
        history.push({ id: `m${history.length}`, role: 'assistant', content, timestamp });
        yield { type: 'text_delta', data: { text: content } } as StreamEvent;
        // The next message, and the next run, are at least a clock tick later.
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      yield { type: 'done', data: {} } as StreamEvent;
    };
  runtime.sendMessage.mockImplementationOnce(says('One.') as never);
  runtime.sendMessage.mockImplementationOnce(says('Looking.', 'Two.') as never);
  runtime.getMessageHistory.mockImplementation(async () => history);

  const first = await send({ conversationKey: 'launch' });
  await ended(first.runId);
  const second = await send({ conversationKey: 'launch' });
  await ended(second.runId);
  expect(second.chat).toBe(first.chat);

  const reply = async (runId: string) => {
    const run = getRunRecord()!.store.get(runId)!;
    const context = { caller } as CapabilityHandlerContext;
    return replyFor(deps, { ...run, endedAt: run.endedAt! }, context);
  };
  expect(await reply(first.runId)).toMatchObject({ text: 'One.', moreInChat: false });
  expect(await reply(second.runId)).toMatchObject({ text: 'Two.', moreInChat: true });
});

it('titles the chat when its turn ends, if the runtime could not at its start', async () => {
  runtime.renameSession.mockRejectedValueOnce(new Error('no transcript yet'));
  const answer = await send();
  await ended(answer.runId);
  await vi.waitFor(() => expect(runtime.renameSession).toHaveBeenCalledTimes(2));
});

it('runs a send on a server whose only agent is DorkBot (P20)', async () => {
  uninstallRunRecord();
  db.delete(agents).run();
  const mesh = new MeshCore({ db, logger: noopLogger, agentsHomeDir: join(home, 'agents') });
  try {
    await ensureDorkBot(mesh, home);
    const only = mesh.listWithPaths();
    expect(only.map((agent) => agent.name)).toEqual(['dorkbot']);
    const bot = only[0]!;
    registerTestHomes([bot.projectPath]);
    setRunAgentResolver((folder) => (folder === bot.projectPath ? bot.id : undefined));
    serve(mesh);
    const answer = await send({ to: bot.id });
    expect(await ended(answer.runId)).toMatchObject({ ending: 'completed', agentId: bot.id });
    expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
  } finally {
    mesh.close();
  }
});

/** Run one turn of the reading chat, so there is a turn to mark. */
async function readerTurn(chat: string): Promise<void> {
  const reading = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      sendMessage: turn,
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of reading.sendMessage(chat, 'hi')) {
    // drain
  }
}

it.each([
  ['read a web page', true],
  ['read nothing from outside', false],
])('marks the chat that waited for a reply only when the run %s', async (_name, outside) => {
  const at = new Date().toISOString();
  const reader = { id: READER.id, name: 'Fox', projectPath: READER.home, runtime: runtime.type };
  db.insert(agents)
    .values({ ...reader, registeredAt: at, updatedAt: at })
    .run();
  const listed = { mode: 'listed' as const, ids: [READER.id] };
  const policy = { programs: { mode: 'all' as const }, agents: listed, outsidePeers: false };
  writeSendPolicy(db, AGENT, policy, 'owner-1');
  const chat = crypto.randomUUID();
  await readerTurn(chat);
  runtime.sendMessage.mockImplementationOnce(async function* (sessionId: string) {
    if (outside) markRunningTurnOutsider(sessionId, home, { kind: 'web', tool: 'WebFetch' });
    yield* turn();
  } as never);
  runtime.getMessageHistory.mockImplementation(async () => [
    { id: 'm1', role: 'assistant', content: 'Drafted.', timestamp: new Date().toISOString() },
  ]);
  // As HTTP hands it over: the token's chat on the identity, and no `sessionId`.
  const waiting = sendToAgent(
    { logger: noopLogger, directSendDeps: deps },
    { to: AGENT, words: 'Draft the notes.', waitSeconds: 20 },
    {
      caller: { kind: 'agent', agentId: READER.id },
      identity: { agentPath: READER.home, displayName: 'Fox', createdAt: '', chatId: chat },
    } as CapabilityHandlerContext
  );
  await saves(1);
  await getRunRecord()!.worker.runOnce();
  const { reply } = await waiting;
  expect(reply).toMatchObject({ outsideWords: outside });
  expect(reply!.text).toContain('A message from a teammate agent');
  expect(marksHold(marksOf(chat, READER.home))).toBe(outside);
});

it('holds a send to the agent’s level when a person raised its kept chat', async () => {
  const settings = mkdtempSync(join(tmpdir(), 'direct-send-config-'));
  initConfigManager(settings);
  try {
    configManager.set('runtimes', {
      ...configManager.get('runtimes'),
      defaultTrustStop: 'ask',
    });
    runtime.getCapabilities.mockReturnValue({
      ...CLAUDE_CODE_CAPABILITIES,
      type: runtime.type,
    } as never);
    const asPerson = () =>
      sendToAgent(
        { logger: noopLogger, directSendDeps: deps },
        { to: AGENT, words: 'Draft the notes.', conversationKey: 'launch' },
        { caller: { kind: 'person', accountId: 'owner-1' } } as CapabilityHandlerContext
      );
    const first = await asPerson();
    await ended(first.runId);
    db.update(sessionMetadata)
      .set({ permissionMode: 'bypassPermissions' })
      .where(eq(sessionMetadata.sessionId, chatId(first.chat)))
      .run();
    const second = await asPerson();
    expect(second.chat).toBe(first.chat);
    await ended(second.runId);
    const { permissionCeiling } = runtime.sendMessage.mock.calls[1]![2]!;
    expect(
      clampModeToCeiling(
        CLAUDE_CODE_CAPABILITIES.permissionModes,
        'bypassPermissions',
        permissionCeiling!
      )
    ).toBe('default');
  } finally {
    rmSync(settings, { recursive: true, force: true });
  }
});
