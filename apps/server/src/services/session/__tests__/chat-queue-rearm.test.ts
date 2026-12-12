/**
 * DOR-3287, DOR-3348: a message another chat queued is never left on a row
 * nothing will run. Two ways that used to happen: a restart (the row survives,
 * the entry that runs it does not, and only a later message re-armed it), and a
 * send that joined such a row because the chat looked busy. Real dispatcher,
 * projector and SQLite queue; only the runtime is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';

import {
  adoptQueuedMessages,
  dispatchMessage,
  listQueuedMessages,
  resetMessageDispatcher,
  setQueuedChatCeilingResolver,
} from '../message-dispatcher.js';
import { isQueuedMessageArmed } from '../message-dispatcher/state.js';
import { rearmChatQueues } from '../message-dispatcher/queue-upkeep.js';
import { RECOVERED_START_TRIES } from '../message-dispatcher/launch.js';
import { ChatMessageService } from '../../conversations/chat-messages/chat-message-service.js';
import { ChatMessageStore } from '../../conversations/chat-messages/chat-message-store.js';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { passedOnLevelOf } from '../../core/turn-power/turn-levels.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import { SESSIONS } from '../../../config/constants.js';
import { disposeProjector, getOrCreateProjector } from '../session-state-projector.js';
import { logger } from '../../../lib/logger.js';
import { turnsOver } from '../../conversations/chat-messages/__tests__/chat-turns.fixture.js';

let session: string;
let runtime: FakeAgentRuntime;
let queue: MessageQueueStore;
let chats: ChatMessageStore;
let service: ChatMessageService;
let busy: boolean;

/** A made-up room member whose message started the sending turn. */
const TEAMMATE = { roomId: 'room-demo', authorId: 'member-demo' };

const quick = async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'reply' } };
  yield { type: 'done', data: {} };
};

beforeEach(() => {
  session = crypto.randomUUID();
  busy = false;
  runtime = new FakeAgentRuntime();
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.withScenarios([quick, quick, quick]);
  const db = createTestDb();
  queue = new MessageQueueStore(db);
  setMessageQueueStore(queue);
  chats = new ChatMessageStore(db);
  service = new ChatMessageService({
    store: chats,
    meshCore: () => undefined,
    describeSession: async () => ({
      bound: true,
      agentPath: '/demo/agent',
      launchOrigin: 'interactive',
      startedByExtension: null,
      roomBound: false,
    }),
    chatTitle: async () => 'Demo chat',
    sessionCwd: async () => undefined,
    isBusy: async () => busy,
    turns: turnsOver(async (opts) =>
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
    interruptTurn: async () => false,
    steerInto: async () => false,
    canonicalId: async (id) => id,
    turnLevelOf: passedOnLevelOf,
    emitActivity: () => undefined,
  });
  // As the server wires it: a chat-sent row launches under its senders' ceiling.
  setQueuedChatCeilingResolver((id) => service.ceilingForQueuedMessage(id));
});

afterEach(async () => {
  await vi.waitFor(() => expect(runtime.isTurnOpen(session)).toBe(false));
  setQueuedChatCeilingResolver(undefined);
  service.stop();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(session);
});

/** Resume one chat's queue the way the server does: adopt its rows onto the real runtime. */
function resume(sessionId: string): void {
  adoptQueuedMessages({ sessionId, projector: getOrCreateProjector(sessionId), runtime });
}

/**
 * A row a previous server process accepted from another chat, with the chat
 * message riding on it. Written straight to the stores, then the dispatcher's
 * memory is dropped, which is what a restart leaves.
 */
function leftoverChatRow(
  text: string,
  fromChat = crypto.randomUUID(),
  ceilingJson = JSON.stringify('runtime-default')
) {
  const row = queue.enqueue({
    sessionId: session,
    content: text,
    clientId: chatClientId(fromChat),
    disposition: 'queue',
    context: null,
  });
  const sent = chats.insert({
    id: crypto.randomUUID(),
    toSessionId: session,
    fromSessionId: fromChat,
    fromAgentPath: '/demo/sender',
    fromAgentId: null,
    fromAgentName: 'Sender',
    fromChatTitle: null,
    kind: 'message',
    text,
    summary: null,
    nonce: null,
    delivery: 'queue',
    status: 'queued',
    queueMessageId: row.id,
    ceilingJson,
    replyToId: null,
  });
  resetMessageDispatcher();
  return { row, sent };
}

/** Let microtasks and short timers run. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('a restart leaves another chat’s message queued for an idle chat', () => {
  it('delivers an older peer message before the done chat’s own timer turn', async () => {
    const { sent } = leftoverChatRow('the answer its next check needs');
    const timer = () =>
      dispatchMessage({
        origin: { kind: 'interactive' },
        sessionId: session,
        projector: getOrCreateProjector(session),
        runtime,
        clientId: 'own-timer',
        content: 'check the work again',
        turnStarter: 'agent',
        whenBusy: 'refuse',
      });

    await timer();
    await vi.waitFor(() => expect(chats.get(sent.id)?.status).toBe('delivered'));
    expect(runtime.sendMessage.mock.calls[0]![1]).toBe('the answer its next check needs');
    expect(queue.list(session)).toEqual([]);

    await timer();
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledTimes(2));
    expect(runtime.sendMessage.mock.calls[1]![1]).toBe('check the work again');
  });

  it('lets a person act immediately while an older peer message waits', async () => {
    leftoverChatRow('peer message');
    const result = await dispatchMessage({
      origin: { kind: 'interactive' },
      sessionId: session,
      projector: getOrCreateProjector(session),
      runtime,
      clientId: 'widget-action',
      content: 'person action',
      turnStarter: 'person',
      whenBusy: 'refuse',
    });
    expect(result.accepted).toBe(true);
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalled());
    expect(runtime.sendMessage.mock.calls[0]![1]).toBe('person action');
    await vi.waitFor(() => expect(queue.list(session)).toEqual([]));
  });

  it('starts it from the queue sweep, without waiting for a newer message', async () => {
    // Sent from a turn a teammate's room message started: the one power a chat
    // message carries, which must survive the restart with it.
    const chain = { asks: 'never', reach: 'everything', teammate: [TEAMMATE] };
    const { row, sent } = leftoverChatRow(
      'census, due tonight',
      crypto.randomUUID(),
      JSON.stringify(chain)
    );
    await settle();
    // The row alone starts nothing: this is the gap.
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(isQueuedMessageArmed(row.id)).toBe(false);

    await expect(rearmChatQueues({ resume })).resolves.toBe(1);

    await vi.waitFor(
      () => {
        // Recovered, it still runs under its sender's teammate chain.
        expect(runtime.sendMessage).toHaveBeenCalledWith(
          session,
          'census, due tonight',
          expect.objectContaining({
            permissionCeiling: expect.objectContaining({ teammate: [TEAMMATE] }),
          })
        );
        expect(listQueuedMessages(session)).toEqual([]);
        expect(chats.get(sent.id)?.status).toBe('delivered');
      },
      { timeout: 2000 }
    );
  });

  it('runs a row once, however often the sweep comes round', async () => {
    leftoverChatRow('only once');
    await rearmChatQueues({ resume });
    await rearmChatQueues({ resume });
    await vi.waitFor(() => expect(listQueuedMessages(session)).toEqual([]), { timeout: 2000 });
    await settle();
    expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('leaves a queue nothing another chat sent alone', async () => {
    queue.enqueue({
      sessionId: session,
      content: 'a person’s own words',
      clientId: 'client-window',
      disposition: 'queue',
      context: null,
    });
    resetMessageDispatcher();
    const seen: string[] = [];
    await expect(rearmChatQueues({ resume: (id) => void seen.push(id) })).resolves.toBe(0);
    expect(seen).toEqual([]);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps sweeping the other chats when one cannot be resumed', async () => {
    leftoverChatRow('this one runs');
    const broken = crypto.randomUUID();
    queue.enqueue({
      sessionId: broken,
      content: 'its runtime is gone',
      clientId: chatClientId(crypto.randomUUID()),
      disposition: 'queue',
      context: null,
    });
    const info = vi.spyOn(logger, 'info');
    try {
      await expect(
        rearmChatQueues({
          resume: (id) => {
            if (id === broken) throw new Error('no runtime');
            resume(id);
          },
        })
      ).resolves.toBe(1);
      // The log names only the chat that resumed (DOR-4329).
      expect(info).toHaveBeenCalledWith(expect.stringContaining('resumed chats'), {
        sessions: 1,
        chats: [session.slice(0, 8)],
      });
    } finally {
      info.mockRestore();
    }
    await vi.waitFor(() => expect(listQueuedMessages(session)).toEqual([]), { timeout: 2000 });
  });
});

describe('a leftover message whose chat is gone', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`is given up after ${RECOVERED_START_TRIES} failed starts, not retried forever`, async () => {
    // The chat was deleted while the server was down: every start fails.
    runtime.sendMessage.mockImplementation(() => {
      throw new Error('No conversation found with that id');
    });
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    const { sent } = leftoverChatRow('to a chat nobody can open');

    // Health ticks, each long enough for a re-parked attempt's wait to run out.
    for (let tick = 0; tick < RECOVERED_START_TRIES + 3; tick += 1) {
      await rearmChatQueues({ resume });
      await vi.advanceTimersByTimeAsync(SESSIONS.LOCK_TTL_MS + 1000);
    }

    expect(runtime.sendMessage).toHaveBeenCalledTimes(RECOVERED_START_TRIES);
    expect(listQueuedMessages(session)).toEqual([]);
    expect(chats.get(sent.id)).toMatchObject({
      status: 'failed',
      failureReason: 'The chat it was waiting in no longer exists.',
    });
    expect(isQueuedMessageArmed(sent.queueMessageId!)).toBe(false);
  });
});

describe('a send to a chat that only looks busy', () => {
  it('never joins a row nothing will run', async () => {
    leftoverChatRow('first, left behind');
    // The receiver reads as busy (a lock or turn the server still holds after a
    // stop), so the send would batch into the tail row.
    busy = true;
    const receipt = await service.send(
      { sessionId: crypto.randomUUID(), agentPath: '/demo/sender' },
      { to: session, message: 'second, sent now', delivery: 'queue' }
    );
    expect(receipt.note ?? '').not.toContain('joins the other agent messages');

    await vi.waitFor(
      () => {
        const sent = runtime.sendMessage.mock.calls.map((call) => String(call[1]));
        expect(sent.some((text) => text.includes('second, sent now'))).toBe(true);
        expect(sent.some((text) => text.includes('first, left behind'))).toBe(true);
        expect(listQueuedMessages(session)).toEqual([]);
      },
      { timeout: 2000 }
    );
  });
});

describe('the line a sweep logs (DOR-4329)', () => {
  it('names each chat it resumed, by short id', async () => {
    leftoverChatRow('named in the log');
    const info = vi.spyOn(logger, 'info');
    try {
      await rearmChatQueues({ resume });
      expect(info).toHaveBeenCalledWith(
        '[MessageDispatcher] resumed chats whose queued messages nothing was running',
        { sessions: 1, chats: [session.slice(0, 8)] }
      );
    } finally {
      info.mockRestore();
    }
    await vi.waitFor(() => expect(listQueuedMessages(session)).toEqual([]), { timeout: 2000 });
  });
});
