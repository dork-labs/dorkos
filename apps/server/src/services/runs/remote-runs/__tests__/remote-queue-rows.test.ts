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
import { bringRowHere, remoteRowTurn } from '../remote-queue-rows.js';
import { clearRemoteRows, removeRemoteRow } from '../remote-row-changes.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

let db: ReturnType<typeof createTestDb>;
let record: RunRecord;
let queue: RemoteChatQueue;
let remote: RemoteStartDeps;
/** Whether the agent is placed on the other computer. */
let placed: boolean;

beforeEach(() => {
  db = createTestDb();
  queue = new RemoteChatQueue(db);
  placed = true;
  // A new chat: no binding yet; its agent is placed on another computer.
  remote = {
    placementOf: () => (placed ? { computerId: 'c1', hostId: HOST, moving: false } : null),
    bindingOf: () => undefined,
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat: () => undefined,
    queue,
  } as unknown as RemoteStartDeps;
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true, remote });
});
afterEach(() => {
  setMessageQueueStore(undefined);
  db.$client.close();
});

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

  it('hands a run’s words over again once it is back in line before its turn started (W20)', () => {
    const run = record.store.get(say('one more time').runId)!;
    expect(record.effects.leaseNext('home-boot', 60_000)?.runId).toBe(run.id);
    record.store.move(record.store.move(run, 'starting'), 'queued');
    expect(record.effects.openStartOf(run.id)?.state).toBe('pending');
    expect(queue.list(CHAT)).toHaveLength(1);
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

describe('words that wait for an agent that moved (W18)', () => {
  it('cancels the run of a removed row in the same write, and leaves one already sent alone', () => {
    const waiting = say('first').runId;
    expect(removeRemoteRow(record, queue, CHAT, waiting)).toMatchObject({ content: 'first' });
    expect(record.store.get(waiting)).toMatchObject({
      status: 'cancelled',
      endingDetail: expect.objectContaining({ cancelledBecause: 'removed' }),
    });

    const sent = say('second').runId;
    record.store.move(record.store.get(sent)!, 'starting');
    expect(removeRemoteRow(record, queue, CHAT, sent)).toBe('launching');
    expect(record.store.get(sent)?.status).toBe('starting');
    expect(queue.get(sent)?.content).toBe('second');
  });

  it('cancels every waiting run when a person empties the line', () => {
    const runs = [say('one').runId, say('two').runId];
    const cleared = clearRemoteRows(record, queue, CHAT);
    expect([cleared.removed, cleared.own.map((row) => row.id)]).toEqual([2, runs]);
    expect(runs.map((id) => record.store.get(id)?.status)).toEqual(['cancelled', 'cancelled']);
    expect(removeRemoteRow(record, queue, CHAT, 'nope')).toBeUndefined();
  });

  it('empties another chat’s message with the rest, but hands back only the person’s own words', () => {
    const own = say('mine').runId;
    const theirs = record.port.start({
      sessionId: CHAT,
      agentId: AGENT,
      content: 'from another agent',
      origin: { kind: 'chat-message' },
      tier: 'owner',
    } as never).runId;
    const cleared = clearRemoteRows(record, queue, CHAT);
    expect([cleared.removed, cleared.own.map((row) => row.id)]).toEqual([2, [own]]);
    expect(record.store.get(theirs)?.status).toBe('cancelled');
    expect(queue.list(CHAT)).toEqual([]);
  });

  it('brings a new chat’s waiting run here, words and all, when its agent moved here first', () => {
    const run = record.store.get(say('Deploy the fix.').runId)!;
    placed = false;
    expect(remoteRowTurn(remote, run)).toBe('comes_here');
    const here = bringRowHere(remote, { runs: record.store, starts: record.starts }, run);
    expect(here).toMatchObject({ status: 'queued', queueMessageId: null });
    expect(queue.get(run.id)).toBeUndefined();
    expect(record.port.wordsOf(here)).toBe('Deploy the fix.');
    expect(remoteRowTurn(remote, here)).toBe('none');
  });
});

describe('the start_turn handler after an agent moved (W18)', () => {
  it('starts a run here that waited for another computer, never cancelling its words', async () => {
    const { runId } = say('Deploy the fix.');
    placed = false;
    await record.worker.runOnce();
    expect(record.store.get(runId)).toMatchObject({ status: 'queued', queueMessageId: null });
  });

  it('leaves words in this Mac’s queue to that queue once the agent is placed elsewhere', async () => {
    const run = record.store.create({
      chatKey: CHAT,
      agentId: AGENT,
      status: 'queued',
      openedBy: 'caller',
      origin: { kind: 'interactive' },
      queueMessageId: 'mac-row',
    });
    record.effects.insert({
      kind: 'start_turn',
      key: 'start',
      runId: run.id,
      payload: {},
      delivery: 'repeatable',
      notAfter: null,
    });
    const mac = new MessageQueueStore(db);
    setMessageQueueStore(mac);
    mac.enqueue({ id: 'mac-row', sessionId: CHAT, content: 'Tidy up.', clientId: 'window' });
    await record.worker.runOnce();
    expect(record.store.get(run.id)?.status).toBe('queued');
    expect(record.effects.listForRun(run.id)[0]).toMatchObject({ state: 'done' });
  });
});
