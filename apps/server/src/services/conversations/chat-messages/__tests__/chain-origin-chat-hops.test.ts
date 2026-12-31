/**
 * Who started the chain, one hop on between chats: by a message, a steer, a spin-off's first
 * message and its report. The real chat-message service, dispatcher, queue, report outbox and level
 * seam over one database; only the runtime and what DorkOS knows about each chat stand in. A
 * restart here is what a restart does: every in-memory record goes and the database stays.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agents,
  chatMessages,
  roomReportOutbox,
  sessionMetadata,
  sessionStartedBy,
  type Db,
} from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { setChainOriginDb } from '../../../core/turn-power/chain-origin/origin-records.js';
import { resetCarriedSources } from '../../../core/turn-power/carried-sources.js';
import { resetHeldChatMarks } from '../../../core/turn-power/held-chat-mark.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { resetMarkRecord } from '../../../core/turn-power/mark-record/mark-record.js';
import { setTrustedSourcesPort } from '../../../core/turn-power/mark-record/trusted-sources.js';
import { recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import {
  chainOriginOf,
  liveChainOriginOf,
  resetChainOrigins,
} from '../../../core/turn-power/turn-start-marks.js';
import * as sessionFacts from '../../../extensions/agent-send/agent-send-defaults.js';
import {
  dispatchMessage,
  resetMessageDispatcher,
  setQueuedChatCeilingResolver,
  setQueuedChatHoldResolver,
  setQueuedChatWordsResolver,
} from '../../../session/message-dispatcher.js';
import {
  setQueuedChatJoiner,
  setQueuedChatOriginResolver,
} from '../../../session/message-dispatcher/state.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
  setQueuedChatView,
} from '../../../session/message-queue-store.js';
import { getOrCreateProjector } from '../../../session/session-state-projector.js';
import { setChatMessageService } from '../chat-message-current.js';
import { ChatMessageStore, setChatMessageStore } from '../chat-message-store.js';
import { wireChatMessaging } from '../chat-message-wiring.js';
import { ChatReportBack } from '../chat-report-back.js';
import { resetChatStartedTurns } from '../chat-started-turns.js';
import { turnsOver } from './chat-turns.fixture.js';

const ANA = { id: 'agent-ana', name: 'ana', projectPath: '/agents/ana' };
const BO = { id: 'agent-bo', name: 'bo', projectPath: '/agents/bo' };
const AGENTS = [ANA, BO];
const AT = '2026-12-25T12:00:00.000Z';

let db: Db;
let fake: FakeAgentRuntime;
let runtime: AgentRuntime;
let service: ReturnType<typeof wireChatMessaging>['service'];
let counter = 0;
const fresh = (what: string) => `chat-hop-${what}-${(counter += 1)}`;

/** Say which agents the owner made. */
function ownerMade(...paths: string[]): void {
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => [],
    ownerMadeAt: (path) => paths.includes(path),
  });
}

/** Forget everything a restart forgets. */
function restart(): void {
  resetChainOrigins();
  resetHeldChatMarks();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
}

/** The owner typing into a chat, launched by the real dispatcher. */
async function ownerTypes(chat: string, disposition?: 'steer'): Promise<void> {
  await dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: chat,
    clientId: 'owners-window',
    content: 'please look into it',
    turnStarter: 'person',
    ...(disposition ? { disposition } : {}),
    projector: getOrCreateProjector(chat),
    runtime,
  });
}

/** A turn of the chat held for a stranger. */
async function strangerRuns(chat: string): Promise<void> {
  const held = runtime.sendMessage(chat, 'hi', { permissionCeiling: 'runtime-default' });
  for await (const _event of held) {
    // drain
  }
}

/** A turn of the chat nobody vouches for, as a schedule's is. */
async function nobodyRuns(chat: string): Promise<void> {
  for await (const _event of runtime.sendMessage(chat, 'hi', {})) {
    // drain
  }
}

/** A chat of Ana's whose latest turn is the owner's, or a stranger's. */
async function anasChat(origin: 'team' | 'stranger'): Promise<string> {
  const chat = fresh('ana');
  if (origin === 'team') await ownerTypes(chat);
  else await strangerRuns(chat);
  await vi.waitFor(() => expect(chainOriginOf(chat)).toBe(origin));
  return chat;
}

/** Wait for the chat's next turn to start, then read who started its chain. */
async function originOnceRun(chat: string): Promise<ChainOrigin> {
  await vi.waitFor(() =>
    expect(fake.sendMessage.mock.calls.some(([id]) => id === chat)).toBe(true)
  );
  return chainOriginOf(chat);
}

beforeEach(() => {
  db = createTestDb();
  setChainOriginDb(db);
  runtimeRegistry.setDb(db);
  setMessageQueueStore(new MessageQueueStore(db));
  registerTestHomes([ANA.projectPath, BO.projectPath]);
  ownerMade(ANA.projectPath, BO.projectPath);
  fake = new FakeAgentRuntime();
  fake.getInternalSessionId.mockReturnValue(undefined);
  fake.sendMessage.mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'done', data: {} } as StreamEvent;
  });
  runtime = recordTurnLevels(fake as unknown as AgentRuntime, () => null);
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime);
  vi.spyOn(sessionFacts, 'describeSessionFor').mockReturnValue(async () => ({
    bound: true,
    launchOrigin: 'interactive',
    agentPath: BO.projectPath,
    startedByExtension: null,
    roomBound: false,
  }));
  vi.spyOn(sessionFacts, 'isSessionBusy').mockResolvedValue(false);
  const mesh = {
    get: (id: string) => AGENTS.find((agent) => agent.id === id),
    getProjectPath: (id: string) => AGENTS.find((agent) => agent.id === id)?.projectPath,
    listWithPaths: () => AGENTS,
  };
  ({ service } = wireChatMessaging({
    db,
    store: new ChatMessageStore(db),
    meshCore: () => mesh as never,
    roomSessionPlace: () => undefined,
    turns: turnsOver((opts) =>
      dispatchMessage({
        origin: { kind: 'interactive' },
        sessionId: opts.sessionId,
        clientId: opts.clientId,
        content: opts.request.content,
        messageId: opts.messageId,
        projector: getOrCreateProjector(opts.sessionId),
        runtime,
      })
    ),
  }));
});

afterEach(() => {
  service.stop();
  setChatMessageService(undefined);
  setChatMessageStore(undefined);
  setQueuedChatCeilingResolver(undefined);
  setQueuedChatHoldResolver(undefined);
  setQueuedChatWordsResolver(undefined);
  setQueuedChatOriginResolver(undefined);
  setQueuedChatJoiner(undefined);
  setQueuedChatView(undefined);
  resetMessageDispatcher();
  resetChatStartedTurns();
  setMessageQueueStore(undefined);
  setTrustedSourcesPort(undefined);
  setChainOriginDb(undefined);
  restart();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('a message from one agent’s chat to another’s', () => {
  /** Ana's chat messages Bo, opening their chat. */
  async function anaMessagesBo(from: string): Promise<string> {
    const receipt = await service.send(
      { sessionId: from, agentPath: ANA.projectPath },
      { to: BO.id, message: 'take the sample task' }
    );
    return receipt.chatId;
  }

  it.each(['team', 'stranger'] as const)('hands on a %s chain', async (origin) => {
    const bo = await anaMessagesBo(await anasChat(origin));
    expect(await originOnceRun(bo)).toBe(origin);
    restart();
    expect(chainOriginOf(bo)).toBe(origin);
    // This process's own record, which older readers take, stays as narrow as it was.
    expect(liveChainOriginOf(bo)).toBe('unknown');
  });

  it.each(['team', 'stranger'] as const)(
    'hands on a %s chain from a chat older than the restart',
    async (origin) => {
      const ana = await anasChat(origin);
      restart();
      expect(await originOnceRun(await anaMessagesBo(ana))).toBe(origin);
    }
  );

  it('is unknown through an agent the owner did not make, and still a stranger’s', async () => {
    ownerMade(BO.projectPath);
    expect(await originOnceRun(await anaMessagesBo(await anasChat('team')))).toBe('unknown');
    const stranger = await service.send(
      { sessionId: await anasChat('stranger'), agentPath: ANA.projectPath },
      { to: BO.id, message: 'one more' }
    );
    await vi.waitFor(() => expect(chainOriginOf(stranger.chatId)).toBe('stranger'));
  });

  it('is unknown when the message’s row holds no origin', async () => {
    const ana = await anasChat('team');
    const bo = await anaMessagesBo(ana);
    expect(await originOnceRun(bo)).toBe('team');
    const queued = vi.spyOn(ChatMessageStore.prototype, 'listByQueueMessage');
    queued.mockImplementation(() =>
      db
        .select()
        .from(chatMessages)
        .all()
        .map((row) => ({ ...row, chainOrigin: null }))
    );
    await anaMessagesBo(ana);
    await vi.waitFor(() => expect(chainOriginOf(bo)).toBe('unknown'));
  });
});

describe('words that join a running turn', () => {
  /** Ana's chat steers into Bo's running turn. */
  async function anaSteers(from: string, into: string): Promise<void> {
    vi.mocked(sessionFacts.isSessionBusy).mockResolvedValue(true);
    fake.getLockInfo.mockReturnValue({ clientId: 'owners-window', acquiredAt: 1 });
    fake.isLocked.mockImplementation((_id, client) => client !== 'owners-window');
    const receipt = await service.send(
      { sessionId: from, agentPath: ANA.projectPath },
      { to: into, message: 'one more thing', delivery: 'steer' }
    );
    expect(receipt.status).toBe('steered');
  }

  it('keep a team turn team when a team chain steers it, before and after a restart', async () => {
    const ana = await anasChat('team');
    const bo = await anasChat('team');
    await anaSteers(ana, bo);
    expect(chainOriginOf(bo)).toBe('team');
    expect(liveChainOriginOf(bo)).toBe('unknown');
    restart();
    expect(chainOriginOf(bo)).toBe('team');
  });

  it('make a team turn a stranger’s for good when a stranger’s chain steers it', async () => {
    const ana = await anasChat('team');
    const bo = await anasChat('team');
    // Ana's chat had a stranger in it before the restart; its level now is an ordinary one.
    await strangerRuns(ana);
    restart();
    await ownerTypes(ana);
    await ownerTypes(bo);
    await vi.waitFor(() => expect(chainOriginOf(bo)).toBe('team'));
    await anaSteers(ana, bo);
    expect(chainOriginOf(bo)).toBe('stranger');
    restart();
    expect(chainOriginOf(bo)).toBe('stranger');
  });

  it('drop a team turn to unknown through an agent the owner did not make', async () => {
    const ana = await anasChat('team');
    const bo = await anasChat('team');
    ownerMade(BO.projectPath);
    await anaSteers(ana, bo);
    expect(chainOriginOf(bo)).toBe('unknown');
  });

  it('keep it team when the owner steers, and never when nobody says whose words they are', async () => {
    const bo = await anasChat('team');
    fake.getCapabilities.mockReturnValue({ ...fake.getCapabilities(), supportsSteer: true });
    fake.getLockInfo.mockReturnValue({ clientId: 'owners-window', acquiredAt: 1 });
    fake.deliverIntoTurn.mockResolvedValue({ delivered: true });
    await ownerTypes(bo, 'steer');
    expect(fake.deliverIntoTurn).toHaveBeenCalledTimes(1);
    expect(chainOriginOf(bo)).toBe('team');
    await runtime.deliverIntoTurn!(bo, 'and this', { mode: 'steer', messageId: fresh('nobody') });
    expect(chainOriginOf(bo)).toBe('unknown');
  });
});

describe('a spin-off and its report', () => {
  /** A chat Ana's chat starts, launched as `session_start` launches it. */
  async function anaStarts(parent: string): Promise<string> {
    const child = fresh('child');
    const queueId = fresh('start');
    const { id, content } = await service.beginStart(
      { sessionId: parent, agentPath: ANA.projectPath },
      child,
      'build the sample',
      queueId
    );
    await dispatchMessage({
      origin: { kind: 'interactive' },
      sessionId: child,
      clientId: chatClientId(parent),
      content,
      messageId: queueId,
      projector: getOrCreateProjector(child),
      runtime,
    });
    service.settleStart(id, child);
    for (const sessionId of [parent, child]) {
      db.insert(sessionMetadata)
        .values({ sessionId, runtime: 'fake', agentPath: ANA.projectPath, createdAt: AT })
        .onConflictDoUpdate({
          target: sessionMetadata.sessionId,
          set: { runtime: 'fake', agentPath: ANA.projectPath },
        })
        .run();
    }
    db.insert(agents)
      .values({
        id: ANA.id,
        name: ANA.name,
        runtime: 'claude-code',
        projectPath: ANA.projectPath,
        registeredAt: AT,
        updatedAt: AT,
      })
      .onConflictDoNothing()
      .run();
    db.insert(sessionStartedBy)
      .values({
        sessionId: child,
        kind: 'chat',
        startedBySessionId: parent,
        reportBack: true,
        createdAt: AT,
      })
      .run();
    return child;
  }

  /** One boot's report-back over the real outbox; `settles` false: the server stops first. */
  function reportsOf(child: string, parent: string, settles = true): ChatReportBack {
    const store = new ChatMessageStore(db);
    return new ChatReportBack({
      outbox: store.handoffOutbox,
      service,
      store,
      reportTargetOf: (id) => (id === child ? { parentSessionId: parent } : null),
      agentPathOf: async () => ANA.projectPath,
      holdsBackgroundWork: async () => false,
      statusOf: () => null,
      history: async () => [{ id: 'm1', role: 'assistant', content: 'The sample is built.' }],
      delay: settles ? async () => {} : () => new Promise(() => {}),
      later: () => {},
    });
  }

  /** How many turns the chat has started. */
  const turnsOf = (chat: string) =>
    fake.sendMessage.mock.calls.filter(([id]) => id === chat).length;

  it.each(['team', 'stranger'] as const)('start and hand on a %s chain', async (origin) => {
    const parent = await anasChat('team');
    const child = await anaStarts(parent);
    expect(await originOnceRun(child)).toBe('team');
    if (origin === 'stranger') await strangerRuns(child);
    const before = turnsOf(parent);
    await nobodyRuns(parent);
    expect(chainOriginOf(parent)).toBe('unknown');
    await reportsOf(child, parent).onTurnEnd(child, null);
    await vi.waitFor(() => expect(turnsOf(parent)).toBe(before + 2));
    expect(chainOriginOf(parent)).toBe(origin);
    restart();
    expect(chainOriginOf(parent)).toBe(origin);
  });

  it.each(['team', 'stranger'] as const)(
    'hand on the %s chain of the turn it speaks for when a restart delivers the report',
    async (origin) => {
      const parent = await anasChat('team');
      const child = await anaStarts(parent);
      await originOnceRun(child);
      if (origin === 'stranger') await strangerRuns(child);
      const stopped = reportsOf(child, parent, false);
      void stopped.onTurnEnd(child, null);
      // The chat runs on before the report goes; the report still speaks for the turn that ended.
      if (origin === 'team') await nobodyRuns(child);
      stopped.stop();
      await nobodyRuns(parent);
      restart();
      const before = turnsOf(parent);
      await reportsOf(child, parent).recoverPending();
      await vi.waitFor(() => expect(turnsOf(parent)).toBe(before + 1));
      expect(chainOriginOf(parent)).toBe(origin);
    }
  );

  it.each<[ChainOrigin, ChainOrigin | undefined]>([
    ['team', 'team'],
    ['stranger', 'stranger'],
    ['unknown', undefined],
  ])('hand on %s when a wait saved as %s is folded into the report', async (origin, saved) => {
    const parent = await anasChat('team');
    const child = await anaStarts(parent);
    await originOnceRun(child);
    const waiting = {
      kind: 'waiting',
      reason: 'needs-you',
      window: {},
      marks: {},
      outsideWords: false,
      chainOrigin: saved,
      since: Date.parse(AT),
      wait: { key: 'card-1' },
    } as const;
    new ChatMessageStore(db).handoffOutbox!.reports.create(child, parent, waiting, 'card-1');
    const before = turnsOf(parent);
    await reportsOf(child, parent).onTurnEnd(child, null);
    await vi.waitFor(() => expect(turnsOf(parent)).toBe(before + 1));
    expect(chainOriginOf(parent)).toBe(origin);
  });

  it('hand on unknown when the report was saved with no origin', async () => {
    const parent = await anasChat('team');
    const child = await anaStarts(parent);
    await originOnceRun(child);
    const stopped = reportsOf(child, parent, false);
    void stopped.onTurnEnd(child, null);
    stopped.stop();
    const { id, payloadJson } = db.select().from(roomReportOutbox).get()!;
    const { chainOrigin, ...older } = JSON.parse(payloadJson) as { chainOrigin?: string };
    expect(id).toBeTruthy();
    expect(chainOrigin).toBe('team');
    db.update(roomReportOutbox)
      .set({ payloadJson: JSON.stringify(older) })
      .run();
    const before = turnsOf(parent);
    await reportsOf(child, parent).recoverPending();
    await vi.waitFor(() => expect(turnsOf(parent)).toBe(before + 1));
    expect(chainOriginOf(parent)).toBe('unknown');
  });
});
