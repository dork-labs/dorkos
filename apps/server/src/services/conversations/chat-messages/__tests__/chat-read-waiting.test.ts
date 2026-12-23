/**
 * A chat whose turn ended with queued messages still waiting is not `done`.
 *
 * The incident (Dec 23): a builder chat's turn ended while two helpers ran on.
 * Eight messages queued to it were held behind that work for over two hours,
 * and `chat_read` said `done` the whole time. Its lead read `done`, stopped the
 * chat, and the stop dropped all eight before any reached the agent.
 *
 * Over a real queue store and a real projector, read the way the wiring reads.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
  listProjectorStatuses,
  peekProjector,
} from '../../../session/session-state-projector.js';
import { waitingMessagesOf } from '../../../session/message-dispatcher.js';
import { OWNER_READER } from '../../../record/audit/visibility.js';
import { ChatMessageStore } from '../chat-message-store.js';
import { chatStateOf, readChat, type LiveChatStatus } from '../chat-read.js';
import { listRunningChats } from '../screen/running-chats.js';

const CHAT = 'builder-chat';
const CALLER = { sessionId: 'lead-chat', agentPath: '/agents/lead' };

let queue: MessageQueueStore;

/** A message another chat queued to the builder while its turn was busy. */
function queueFromLead(content: string) {
  return queue.enqueue({
    sessionId: CHAT,
    content,
    clientId: chatClientId(CALLER.sessionId),
    disposition: 'queue',
    context: null,
  });
}

/** The builder's live status, read the way the `chat_read` wiring reads it. */
function liveChatStatus(sessionId: string): LiveChatStatus | null {
  const projector = peekProjector(sessionId);
  if (!projector) return null;
  const needsYou = projector.hasPendingInteractions();
  return { status: projector.getStatus(), needsYou, waiting: waitingMessagesOf(sessionId) };
}

/** What `chat_read` says the builder's state is. */
async function stateRead(): Promise<string> {
  const result = await readChat(
    {
      store: new ChatMessageStore(createTestDb()),
      mayRead: async () => true,
      maySeeTitle: async () => true,
      history: async () => [],
      status: liveChatStatus,
      describe: async () => ({ title: 'Builder', agent: 'Bo' }),
      search: async () => [],
    },
    CALLER,
    { chat: CHAT, include: 'status' }
  );
  return result.chat.state;
}

/** What `running_chats` lists the builder as, or null when it is not listed. */
async function runningListed(helpersRunning = false): Promise<string | null> {
  const read = await listRunningChats(undefined, OWNER_READER, {
    statuses: listProjectorStatuses,
    needsYou: () => false,
    agentPathOf: async () => null,
    titleOf: async () => 'Builder',
    starterOf: () => null,
    backgroundWork: () => (helpersRunning ? true : undefined),
    waitingMessages: waitingMessagesOf,
  });
  const chats = [...read.agents.flatMap((agent) => agent.chats), ...read.unassigned.chats];
  return chats.find((chat) => chat.id === CHAT)?.state ?? null;
}

beforeEach(() => {
  queue = new MessageQueueStore(createTestDb());
  setMessageQueueStore(queue);
  // The builder's turn has ended: its projector is live and idle.
  getOrCreateProjector(CHAT);
});

afterEach(() => {
  disposeProjector(CHAT);
  setMessageQueueStore(undefined);
});

describe('a chat with queued messages still waiting', () => {
  it('reads `done` once its turn ended and nothing waits', async () => {
    expect(await stateRead()).toBe('done');
    expect(await runningListed()).toBeNull();
  });

  it('reads `running`, not `done`, while a queued message has not started', async () => {
    queueFromLead('Please rebase on main.');
    queueFromLead('And re-run the browser smoke.');

    expect(await stateRead()).toBe('running');
    expect(await runningListed()).toBe('running');
  });

  it('reads `done` again once the waiting messages are gone', async () => {
    const row = queueFromLead('Please rebase on main.');
    expect(await stateRead()).toBe('running');

    queue.remove(row.id);

    expect(await stateRead()).toBe('done');
  });

  it('lists as `background` in `running_chats` while its helpers still run', async () => {
    queueFromLead('Please rebase on main.');

    expect(await stateRead()).toBe('running');
    expect(await runningListed(true)).toBe('background');
  });

  it.each([
    ['error', 'failed'],
    ['interrupted', 'stopped'],
  ] as const)('keeps saying a %s turn is %s, whatever waits', (lifecycle, expected) => {
    const status = { lifecycle, limit: null } as unknown as SessionStatus;
    expect(chatStateOf({ status, needsYou: false, waiting: 2 })).toBe(expected);
  });
});
