/**
 * The queue API's second store (spec `space-computer-contract` §6.4, O3; W15):
 * a chat bound to another computer lists, edits, moves, removes and clears its
 * waiting words on the home's `remote_chat_queue`, through the same calls the
 * queue routes make, and never touches this Mac's queue. A real database.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { RemoteChatQueue } from '../../runs/remote-runs/remote-chat-queue.js';
import { clearRemoteRows } from '../../runs/remote-runs/remote-row-changes.js';
import { listQueuedMessages } from '../message-dispatcher/queue-upkeep.js';
import {
  cancelQueuedMessage,
  clearQueuedMessages,
  editQueuedMessage,
} from '../queued-message-edits.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import { setRemoteQueueSeat } from '../remote-queue/remote-queue-seat.js';

const REMOTE = 'chat-on-another-computer';
const HERE = 'chat-on-this-mac';

let db: ReturnType<typeof createTestDb>;
let queue: RemoteChatQueue;
let mac: MessageQueueStore;

beforeEach(() => {
  db = createTestDb();
  queue = new RemoteChatQueue(db, () => 1_000);
  mac = new MessageQueueStore(db);
  setMessageQueueStore(mac);
  setRemoteQueueSeat({
    owns: (sessionId) => sessionId === REMOTE,
    list: (sessionId) => queue.list(sessionId),
    edit: (sessionId, messageId, edit) => queue.edit(sessionId, messageId, edit),
    remove: (sessionId, messageId) => queue.remove(sessionId, messageId),
    clear: (sessionId) => clearRemoteRows(undefined, queue, sessionId),
  });
});
afterEach(() => {
  setRemoteQueueSeat(undefined);
  setMessageQueueStore(undefined);
  db.$client.close();
});

const ids = (sessionId: string) => listQueuedMessages(sessionId).map((m) => m.id);

describe('the queue API for a chat bound to another computer (O3)', () => {
  it('lists, rewords, moves and removes the words waiting on the home', () => {
    for (const id of ['m1', 'm2', 'm3']) queue.enqueue({ id, sessionId: REMOTE, content: id });
    expect(ids(REMOTE)).toEqual(['m1', 'm2', 'm3']);
    expect(editQueuedMessage(REMOTE, 'm2', { content: 'reworded' })).toMatchObject({
      id: 'm2',
      content: 'reworded',
    });
    editQueuedMessage(REMOTE, 'm3', { move: { before: 'm1' } });
    expect(ids(REMOTE)).toEqual(['m3', 'm1', 'm2']);
    expect(cancelQueuedMessage(REMOTE, 'm1')).toMatchObject({ id: 'm1' });
    expect(ids(REMOTE)).toEqual(['m3', 'm2']);
    expect(editQueuedMessage(REMOTE, 'nope', { content: 'x' })).toBeUndefined();
  });

  it('hides a row whose run started, shows a restored draft, and a Stop empties the line', () => {
    queue.enqueue({ id: 'a', sessionId: REMOTE, content: 'first' });
    queue.enqueue({ id: 'b', sessionId: REMOTE, content: 'second' });
    queue.markInTurn('a');
    expect(ids(REMOTE)).toEqual(['b']);
    queue.markRestored('a');
    expect(listQueuedMessages(REMOTE)[0]).toMatchObject({ id: 'a', restored: true });
    expect(clearQueuedMessages(REMOTE).map((m) => m.id)).toEqual(['a', 'b']);
    expect(ids(REMOTE)).toEqual([]);
  });

  it('leaves a chat on this Mac to this Mac’s queue', () => {
    queue.enqueue({ id: 'r1', sessionId: REMOTE, content: 'remote' });
    expect(ids(HERE)).toEqual([]);
    expect(cancelQueuedMessage(HERE, 'r1')).toBeUndefined();
    expect(ids(REMOTE)).toEqual(['r1']);
  });
});
