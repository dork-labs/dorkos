/**
 * A `chat_stop` drops other chats' queued messages only while a turn runs.
 *
 * The incident (Dec 23): a lead stopped a builder whose turn had ended. The
 * stop reported `failed` (nothing was running) and still dropped the eight
 * messages other chats had queued there, held behind the builder's background
 * work. None of them ever reached the agent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ChatMessageStore } from '../../chat-message-store.js';
import {
  dropQueuedChatMessages,
  type DropQueuedChatMessagesDeps,
} from '../drop-queued-chat-messages.js';

const CHAT = 'builder-chat';
const WHY = 'Stopped by Ana · Planning before it ran.';

let store: ChatMessageStore;
let queue: { id: string; enqueuedBy: string }[];
let deps: DropQueuedChatMessagesDeps;

/** A message the lead's chat queued to the builder, with the lead's record of it. */
function queuedFromLead(rowId: string): string {
  queue.push({ id: rowId, enqueuedBy: 'chat:lead-chat' });
  const recordId = `sent-${rowId}`;
  store.insert({
    id: recordId,
    toSessionId: CHAT,
    fromSessionId: 'lead-chat',
    fromAgentPath: '/agents/lead',
    fromAgentId: null,
    fromAgentName: 'Lead',
    fromChatTitle: null,
    kind: 'message',
    text: 'Please rebase on main.',
    summary: null,
    nonce: 'aaaaaaaa',
    delivery: 'queue',
    status: 'queued',
    queueMessageId: rowId,
    ceilingJson: '"runtime-default"',
    replyToId: null,
  });
  return recordId;
}

beforeEach(() => {
  store = new ChatMessageStore(createTestDb());
  queue = [];
  deps = {
    isBusy: vi.fn(async () => false),
    waitsForProgram: vi.fn(() => false),
    endWaits: vi.fn(() => 0),
    queued: () => queue,
    cancel: (_chat, rowId) => {
      const before = queue.length;
      queue = queue.filter((row) => row.id !== rowId);
      return queue.length < before;
    },
    store,
    emitActivity: vi.fn(),
  };
});

describe('dropQueuedChatMessages', () => {
  it('drops nothing from a chat with no turn running, and its senders still wait', async () => {
    const record = queuedFromLead('row-1');
    queuedFromLead('row-2');

    expect(await dropQueuedChatMessages(deps, CHAT, WHY)).toEqual({ dropped: 0, waited: false });

    expect(queue.map((row) => row.id)).toEqual(['row-1', 'row-2']);
    expect(store.get(record)).toMatchObject({ status: 'queued' });
    expect(deps.emitActivity).not.toHaveBeenCalled();
  });

  it('drops only other chats’ messages while a turn runs, and tells each sender why', async () => {
    vi.mocked(deps.isBusy).mockResolvedValue(true);
    const record = queuedFromLead('row-1');
    queue.push({ id: 'row-person', enqueuedBy: 'person-window' });

    expect(await dropQueuedChatMessages(deps, CHAT, WHY)).toEqual({ dropped: 1, waited: false });

    expect(queue.map((row) => row.id)).toEqual(['row-person']);
    expect(store.get(record)).toMatchObject({ status: 'failed', failureReason: WHY });
    expect(deps.emitActivity).toHaveBeenCalledWith('lead-chat');
  });

  it('drops what waits for a free agent, with no turn running', async () => {
    vi.mocked(deps.waitsForProgram).mockReturnValue(true);
    vi.mocked(deps.endWaits).mockReturnValue(1);
    const record = queuedFromLead('row-1');

    expect(await dropQueuedChatMessages(deps, CHAT, WHY)).toEqual({ dropped: 2, waited: true });

    expect(queue).toEqual([]);
    expect(store.get(record)).toMatchObject({ status: 'failed', failureReason: WHY });
  });

  it('drops nothing when it cannot tell whether a turn runs', async () => {
    vi.mocked(deps.isBusy).mockRejectedValue(new Error('runtime gone'));
    queuedFromLead('row-1');

    expect(await dropQueuedChatMessages(deps, CHAT, WHY)).toEqual({ dropped: 0, waited: false });
    expect(queue).toHaveLength(1);
  });
});
