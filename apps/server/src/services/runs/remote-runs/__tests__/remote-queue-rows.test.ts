/**
 * A remote chat's queue row and its run (spec `space-computer-contract` §6.4,
 * O3; W15), on a real run record and remote queue: `start()` writes the row
 * for composer words of a new chat before it is bound, the oldest row goes
 * first, and the row follows its run to in-turn, delivered and restored.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { remoteRowTurn } from '../remote-queue-rows.js';
import { MessageQueueStore } from '../../../session/message-queue-store.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

let db: ReturnType<typeof createTestDb>;
let record: RunRecord;
let queue: RemoteChatQueue;
let remote: RemoteStartDeps;

beforeEach(() => {
  db = createTestDb();
  queue = new RemoteChatQueue(db);
  // A new chat: no binding yet; its agent is placed on another computer.
  remote = {
    placementOf: () => ({ computerId: 'c1', hostId: HOST }),
    bindingOf: () => undefined,
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat: () => undefined,
    queue,
  } as unknown as RemoteStartDeps;
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true, remote });
});
afterEach(() => db.$client.close());

/** A person's message in the chat. */
const say = (content: string) =>
  record.port.start({
    sessionId: CHAT,
    agentId: AGENT,
    content,
    origin: { kind: 'interactive' },
    tier: 'owner',
  });

describe('a remote chat’s words on the home (O3)', () => {
  it('writes a new chat’s first message to the remote queue, never this Mac’s, and points the run at it', () => {
    const { runId } = say('Deploy the fix.');
    expect(queue.list(CHAT).map((m) => [m.id, m.content])).toEqual([[runId, 'Deploy the fix.']]);
    expect(record.store.get(runId)?.queueMessageId).toBe(runId);
    expect(new MessageQueueStore(db).list(CHAT)).toEqual([]);
  });

  it('hands the oldest row over first, and the rest wait behind it', () => {
    const first = record.store.get(say('one').runId)!;
    const second = record.store.get(say('two').runId)!;
    expect(remoteRowTurn(remote, first)).toBe('next');
    expect(remoteRowTurn(remote, second)).toBe('behind');
    queue.remove(CHAT, first.id);
    expect(remoteRowTurn(remote, first)).toBe('gone');
    expect(remoteRowTurn(remote, second)).toBe('next');
  });

  it('moves the row in-turn at started and deletes it at delivered', () => {
    const run = record.store.get(say('hello').runId)!;
    const started = record.store.move(record.store.move(run, 'starting'), 'started', {
      startedAt: 'x',
    });
    expect(queue.get(run.id)?.state).toBe('in_turn');
    expect(queue.list(CHAT)).toEqual([]);
    record.store.move(started, 'running', { deliveredAt: 'x' });
    expect(queue.get(run.id)).toBeUndefined();
  });

  it('brings the words back as a restored draft when the run ends before delivery', () => {
    const run = record.store.get(say('are you there?').runId)!;
    const started = record.store.move(record.store.move(run, 'starting'), 'started', {
      startedAt: 'x',
    });
    record.store.endTurn(started, 'lost_contact', { delivery: 'unknown' });
    expect(queue.list(CHAT)).toEqual([
      expect.objectContaining({ id: run.id, content: 'are you there?', restored: true }),
    ]);
  });
});
