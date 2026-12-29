/**
 * A message that finds every agent program on the computer busy waits in its
 * queue, before its turn is built. So a restart in that wait runs it once, a
 * level or a pause changed in it counts, a Stop ends it, and after a day its
 * sender is told once.
 *
 * Tier A: the restart harness, with the real chat-message service and the real
 * telling wired as startup wires them. The runtime's program line is a double:
 * {@link asks} is who waits, {@link free} hands the next one a program.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { SESSIONS } from '../../../config/constants.js';
import { AgentIdentityService } from '../../core/agent-identity/agent-identity-service.js';
import { runCallerRevoked } from '../../../startup/steps/permissions/run-sender.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import {
  installPauseService,
  resetAgentPause,
} from '../../mesh/pause/__tests__/pause-service.fixtures.js';
import { askWith } from '../../session/__tests__/launch-ask.fixture.js';
import { resumeChatQueue } from '../../extensions/agent-send/agent-send-defaults.js';
import { ceilingForCarryOn } from '../../core/turn-power/carry-on-ceiling.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import {
  dispatchMessage,
  listQueuedMessages,
  noteSessionOrphaned,
  setQueuedChatCeilingResolver,
  sweepOrphanedMessageQueues,
} from '../../session/message-dispatcher.js';
import { setGivenUpTeller, setQueuedChatJoiner } from '../../session/message-dispatcher/state.js';
import { holdPausesOnThisComputer } from '../../session/turn-port/pause/__tests__/pause-face.fixture.js';
import { rearmChatQueues } from '../../session/message-dispatcher/queue-upkeep.js';
import { clearQueuedMessages } from '../../session/queued-message-edits.js';
import { getOrCreateProjector } from '../../session/session-state-projector.js';
import { ChatMessageService } from '../../conversations/chat-messages/chat-message-service.js';
import { ChatMessageStore } from '../../conversations/chat-messages/chat-message-store.js';
import { yourMessagesTo } from '../../conversations/chat-messages/chat-queue-standing.js';
import { carriedScheduledOriginOf } from '../../conversations/chat-messages/chat-started-turns.js';
import { undeliveredMessageTeller } from '../../conversations/chat-messages/sending/undelivered-message.js';
import { handOverTurn, turnPort, wakeChat } from '../index.js';
import {
  AGENT,
  boot,
  h,
  kill,
  pass,
  settle,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

const SENDER = '6f0f3c1e-0000-4000-8000-00000000c4b1';
const HOUR = 60 * 60_000;
/** The level an owner set while a message waited. */
const LOWER = { asks: 'always', reach: 'read' } as const;
const PERSON = { accountId: 'install:demo', kind: 'person', name: 'Owner' } as const;

/** Who waits for a program, oldest first. */
let asks: TurnSlotAsk[];
/** False while every program is busy. */
let programFree: boolean;
let clock: number;
let undoPauses: (() => void) | undefined;
let store: ChatMessageStore;
let service: ChatMessageService;
let scheduled: 'run' | 'heartbeat' | null;

/** The next process, with the sender check startup wires. */
const start = () => boot({}, { callerRevoked: runCallerRevoked(h.db) });

/** The chat messaging of one boot: it dies with its process. */
function wireChats(): void {
  store = new ChatMessageStore(h.db);
  service = new ChatMessageService({
    store,
    meshCore: () => undefined,
    describeSession: async () => ({
      bound: true,
      agentPath: AGENT.home,
      launchOrigin: 'interactive',
      startedByExtension: null,
      roomBound: false,
    }),
    chatTitle: async () => 'Ledger chat',
    sessionCwd: async () => AGENT.home,
    isBusy: async () => false,
    turns: { handOver: handOverTurn, port: turnPort },
    interruptTurn: async () => false,
    steerInto: async () => false,
    canonicalId: async (id) => id,
    turnLevelOf: () => undefined,
    scheduledOriginOf: () => scheduled,
    emitActivity: () => undefined,
  });
  setGivenUpTeller(
    undeliveredMessageTeller({
      store,
      wake: (request) => void wakeChat(request),
      currentId: (id) => id,
      cwdOf: () => AGENT.home,
      ceilingOf: ceilingForCarryOn,
    })
  );
}

/** The process dies and the next one starts, its queues resumed as after-listen does. */
async function restart(): Promise<void> {
  service.stop();
  asks = [];
  kill();
  start();
  wireChats();
  await service.startTurns();
  await pass();
  await rearm();
}

/** The sweep that resumes chats' queues. */
async function rearm(): Promise<void> {
  await rearmChatQueues({
    resume: (id) =>
      resumeChatQueue(
        id,
        AGENT.home,
        askWith({
          resolveWithRoom: async (request) => ({
            cwd: request.cwd ?? AGENT.home,
            rung: 'explicit',
          }),
        }),
        { registeredAgentPaths: () => [AGENT.home] }
      ),
  });
  await settle();
}

/** A program comes free: whoever waits gets it. */
async function free(): Promise<void> {
  programFree = true;
  for (const ask of asks.splice(0)) if (ask.isWanted()) ask.onAnswer(() => undefined);
  await settle();
}

/** Time passes with every program busy; the waits that ran out are answered so. */
async function wait(ms: number): Promise<void> {
  clock += ms;
  h.now += ms;
  const over = asks.filter((ask) => ask.until <= clock);
  asks = asks.filter((ask) => !over.includes(ask));
  for (const ask of over) ask.onAnswer(undefined);
  await settle();
}

const send = (message = 'please check the ledger') =>
  service.send({ sessionId: SENDER, agentPath: AGENT.home }, { to: h.sessionId, message });

/** A person's own words, typed into the chat's window. */
async function type(content: string): Promise<void> {
  await dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: h.sessionId,
    clientId: 'person-window',
    content,
    projector: getOrCreateProjector(h.sessionId, AGENT.home),
    runtime: h.inner,
    cwd: AGENT.home,
  });
  await settle();
}

/** Fold messages that wait together into one turn, as startup wires it. */
function joinWaiting(): void {
  setQueuedChatJoiner((from, to) => {
    for (const row of store.listByQueueMessage(from)) store.update(row.id, { queueMessageId: to });
  });
}

/** The notices the sending chat's agent read. */
const told = () => h.answered.filter((words) => words.startsWith('From DorkOS:'));

beforeEach(async () => {
  await setUpHarness();
  clock = h.now;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  asks = [];
  programFree = false;
  scheduled = null;
  h.db
    .insert(sessionMetadata)
    .values({
      sessionId: SENDER,
      runtime: h.inner.type,
      agentPath: AGENT.home,
      createdAt: new Date(clock).toISOString(),
    })
    .run();
  (h.inner as AgentRuntime).claimTurnSlot = vi.fn((_chat: string, ask: TurnSlotAsk) => {
    if (programFree) return { ready: true as const, release: () => undefined };
    asks.push(ask);
    return { ready: false as const, cancel: () => void (asks = asks.filter((a) => a !== ask)) };
  });
  start();
  wireChats();
});

afterEach(async () => {
  service.stop();
  setGivenUpTeller(undefined);
  setQueuedChatJoiner(undefined);
  resetAgentPause();
  undoPauses?.();
  undoPauses = undefined;
  await tearDownHarness();
});

describe('a chat message waiting for a free agent', () => {
  it('survives a restart in its wait, runs once, and is not replayed by the next', async () => {
    const receipt = await send();
    await settle();
    expect(h.answered).toEqual([]);
    expect(store.get(receipt.messageId)).toMatchObject({ status: 'queued' });

    await restart();
    expect(h.answered).toEqual([]);
    expect(asks).toHaveLength(1);
    await free();
    expect(h.answered).toHaveLength(1);
    expect(h.answered[0]).toContain('please check the ledger');
    expect(store.get(receipt.messageId)).toMatchObject({ status: 'delivered' });

    await restart();
    expect(h.answered).toHaveLength(1);
  });

  it('keeps its place by when it was sent, across a restart', async () => {
    const sentAt = clock;
    await send();
    await wait(3 * HOUR);
    await restart();
    expect(asks[0]!.since).toBeLessThanOrEqual(sentAt);
    expect(asks[0]!.until).toBe(asks[0]!.since + SESSIONS.MESSAGE_SLOT_WAIT_MS);
  });

  it('tells its sender after a minute, in chat_read, with how long', async () => {
    await send();
    await settle();
    expect(yourMessagesTo(store, SENDER, h.sessionId)[0]).not.toHaveProperty('stillWaiting');
    clock += 5 * 60_000;
    expect(yourMessagesTo(store, SENDER, h.sessionId)[0]?.stillWaiting).toContain('5 min');
    // Only its own messages: another chat sees nothing of them.
    expect(yourMessagesTo(store, 'another-chat', h.sessionId)).toEqual([]);
  });

  it('starts nothing once the agent that sent it was removed, and reads as not delivered', async () => {
    const identity = new AgentIdentityService(h.db);
    await identity.mint({ agentPath: AGENT.home, displayName: 'Porter' });
    const receipt = await send();
    await settle();
    await identity.revoke(AGENT.home);
    await free();
    expect(h.answered).toEqual([]);
    expect(store.get(receipt.messageId)).toMatchObject({
      status: 'failed',
      failureReason: 'Not delivered: whoever sent this no longer has access.',
    });
  });

  it('does not carry a removed agent’s words in another agent’s turn', async () => {
    joinWaiting();
    const identity = new AgentIdentityService(h.db);
    const fox = '/agents/fox';
    await identity.mint({ agentPath: fox, displayName: 'Fox' });
    await send('please check the ledger');
    const other = crypto.randomUUID();
    const gone = await service.send(
      { sessionId: other, agentPath: fox },
      { to: h.sessionId, message: 'please file the receipts' }
    );
    await settle();
    await identity.revoke(fox);
    await free();
    expect(h.answered).toHaveLength(1);
    expect(h.answered[0]).toContain('please check the ledger');
    expect(h.answered[0]).not.toContain('receipts');
    expect(store.get(gone.messageId)).toMatchObject({ status: 'failed' });
  });

  it('reads as not delivered when its sender was removed before the chat’s queue had it', async () => {
    const identity = new AgentIdentityService(h.db);
    await identity.mint({ agentPath: AGENT.home, displayName: 'Porter' });
    h.computerWired = false;
    const receipt = await send();
    await settle();
    await identity.revoke(AGENT.home);
    h.computerWired = true;
    h.now += HOUR;
    await pass();
    await free();
    expect(h.answered).toEqual([]);
    expect(store.get(receipt.messageId)).toMatchObject({
      status: 'failed',
      failureReason: 'Not delivered: whoever sent this no longer has access.',
    });
  });

  it('checks everyone whose words joined a turn that went back to waiting', async () => {
    joinWaiting();
    const identity = new AgentIdentityService(h.db);
    await identity.mint({ agentPath: '/agents/fox', displayName: 'Fox' });
    const kept = await send('please check the ledger');
    await service.send(
      { sessionId: crypto.randomUUID(), agentPath: '/agents/fox' },
      { to: h.sessionId, message: 'please file the receipts' }
    );
    await settle();
    // They were folded into one turn, whose launch then went back in line.
    const [head, joined] = [store.get(kept.messageId)!, h.record!.store.listForChat(h.sessionId)];
    for (const row of store.listByQueueMessage(joined.at(-1)!.queueMessageId!)) {
      store.update(row.id, { queueMessageId: head.queueMessageId! });
    }
    await identity.revoke('/agents/fox');
    await free();
    expect(h.answered.join()).not.toContain('ledger');
    expect(store.get(kept.messageId)).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('Send it again'),
    });
  });

  it('carries another agent’s waiting words in the same turn while both may send', async () => {
    joinWaiting();
    await send('please check the ledger');
    await service.send(
      { sessionId: crypto.randomUUID(), agentPath: '/agents/fox' },
      { to: h.sessionId, message: 'please file the receipts' }
    );
    await settle();
    await free();
    expect(h.answered).toHaveLength(1);
    expect(h.answered[0]).toContain('receipts');
  });

  it('is ended by another chat’s stop, and a restart does not bring it back', async () => {
    const receipt = await send();
    await settle();
    const stop = await service.stopChat(
      { sessionId: SENDER, agentPath: AGENT.home },
      { chat: h.sessionId }
    );
    expect(stop).toMatchObject({ stopped: false, droppedMessages: 1 });
    expect(stop.note).toContain('won’t start');
    expect(store.get(receipt.messageId)).toMatchObject({ status: 'failed' });
    await restart();
    await free();
    expect(h.answered).toEqual([]);
  });

  it('is ended by the Stop button, and a restart does not bring it back', async () => {
    await send();
    await settle();
    clearQueuedMessages(h.sessionId);
    await restart();
    await free();
    expect(h.answered).toEqual([]);
  });
});

describe('what changed while a message waited counts', () => {
  it('runs at the limit in force once an agent is free', async () => {
    await send();
    await settle();
    setQueuedChatCeilingResolver(() => LOWER);
    await free();
    expect(h.answered).toHaveLength(1);
    expect(h.inner.sendMessage.mock.calls.at(-1)?.[2]).toMatchObject({
      permissionCeiling: LOWER,
    });
  });

  it('holds for an agent paused in the wait, and runs once after the resume', async () => {
    undoPauses = holdPausesOnThisComputer();
    const pauses = installPauseService({
      db: h.db,
      runtimes: () => runtimeRegistry.listRuntimes(),
    });
    await send();
    await settle();
    await pauses.pause(AGENT.id, PERSON, 'demo pause');
    await free();
    expect(h.answered).toEqual([]);

    pauses.resume(AGENT.id, PERSON);
    await rearm();
    await free();
    expect(h.answered).toHaveLength(1);
    await rearm();
    expect(h.answered).toHaveLength(1);
  });

  it('waits a whole new wait after a pause longer than the day', async () => {
    undoPauses = holdPausesOnThisComputer();
    const pauses = installPauseService({
      db: h.db,
      runtimes: () => runtimeRegistry.listRuntimes(),
    });
    const receipt = await send();
    await settle();
    await pauses.pause(AGENT.id, PERSON, 'demo pause');
    await free();
    programFree = false;
    await wait(30 * HOUR);
    pauses.resume(AGENT.id, PERSON);
    await rearm();
    expect(store.get(receipt.messageId)).toMatchObject({ status: 'queued' });
    expect(asks.at(-1)!.until).toBe(clock + SESSIONS.WARM_SLOT_WAIT_MS);
    await free();
    expect(h.answered).toHaveLength(1);
  });

  it('runs nothing in a chat deleted in the wait', async () => {
    await send();
    await settle();
    noteSessionOrphaned(h.sessionId);
    sweepOrphanedMessageQueues({ isLive: () => false });
    await free();
    expect(h.answered).toEqual([]);
    expect(asks).toEqual([]);
  });
});

describe('a message no agent came free for in a day', () => {
  it('fails, and its sender is told once, across restarts', async () => {
    const receipt = await send();
    await settle();
    await wait(24 * HOUR + 1000);
    expect(store.get(receipt.messageId)).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('every agent on that computer was busy'),
    });
    expect(listQueuedMessages(h.sessionId)).toEqual([]);

    // The telling itself waits for a program, and a restart keeps it.
    await restart();
    expect(told()).toEqual([]);
    await free();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain(receipt.messageId);
    expect(told()[0]).toContain('please check the ledger');
    expect(h.inner.sendMessage.mock.calls.at(-1)?.[0]).toBe(SENDER);
    await restart();
    await free();
    expect(h.answered).toEqual(told());
    expect(told()).toHaveLength(1);
  });

  it('is told of once after a shutdown longer than the day, after one real try', async () => {
    await send();
    await settle();
    clock += 30 * HOUR;
    h.now += 30 * HOUR;
    await restart();
    expect(asks).toHaveLength(1);
    expect(told()).toEqual([]);
    await wait(SESSIONS.WARM_SLOT_WAIT_MS + 1000);
    await pass();
    await free();
    expect(told()).toHaveLength(1);
  });

  it('starts no chain: a telling given up in turn tells nobody', async () => {
    await send();
    await settle();
    await wait(24 * HOUR + 1000);
    await pass();
    expect(asks).toHaveLength(1);
    await wait(24 * HOUR + 1000);
    await pass();
    await restart();
    await free();
    expect(h.answered).toEqual([]);
  });

  it('carries the message’s hold and scheduled run into the telling', async () => {
    scheduled = 'run';
    const receipt = await service.send(
      { sessionId: SENDER, agentPath: AGENT.home, carriesUnknown: true },
      { to: h.sessionId, message: 'nightly totals' }
    );
    await settle();
    scheduled = null;
    await wait(24 * HOUR + 1000);
    await restart();
    await free();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain(receipt.messageId);
    expect(h.inner.sendMessage.mock.calls.at(-1)?.[2]).toMatchObject({
      carriedMarks: { outsider: true },
    });
    expect(carriedScheduledOriginOf(SENDER)).toBe('run');
  });
});

describe('a person’s words waiting for a free agent', () => {
  it('go ahead of the line and run once', async () => {
    await type('what is the total?');
    expect(asks[0]).toMatchObject({ goesFirst: true });
    await free();
    expect(h.answered).toEqual(['what is the total?']);
  });

  it('come back as a draft after a day, and wake nobody', async () => {
    await type('what is the total?');
    await wait(24 * HOUR + 1000);
    await pass();
    await free();
    expect(h.answered).toEqual([]);
    expect(getMessageQueueStore()!.listShown(h.sessionId)).toEqual([
      expect.objectContaining({ content: 'what is the total?', unsent: true }),
    ]);
  });
});

describe('what does not wait here', () => {
  it.each([
    ['a relay delivery', { kind: 'relay-binding' }, 'relay-window'],
    ['a mini app', { kind: 'extension-message' }, 'ext:demo'],
  ] as const)('%s keeps the shorter wait inside its turn', async (_name, origin, clientId) => {
    await dispatchMessage({
      origin: origin as never,
      sessionId: h.sessionId,
      clientId,
      content: 'from outside',
      projector: getOrCreateProjector(h.sessionId, AGENT.home),
      runtime: h.inner,
      cwd: AGENT.home,
    });
    await settle();
    expect((h.inner as AgentRuntime).claimTurnSlot).not.toHaveBeenCalled();
    expect(h.answered).toEqual(['from outside']);
  });

  it('an agent’s message never goes first', async () => {
    await dispatchMessage({
      origin: { kind: 'chat-message' },
      sessionId: h.sessionId,
      clientId: chatClientId(SENDER),
      content: 'from an agent',
      projector: getOrCreateProjector(h.sessionId, AGENT.home),
      runtime: h.inner,
      cwd: AGENT.home,
    });
    await settle();
    expect(asks[0]).toMatchObject({ goesFirst: false });
  });
});
