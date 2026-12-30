/**
 * An outside mark the home did not write (spec `space-computer-contract` §5.7,
 * step W20): it marks what it may be about, and is taken, on the real run store
 * and receipts. The whole path is `startup/computers/__tests__/marks-reach-computer.test.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { wireReceipts } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRecordWriters } from '../../records/index.js';
import { remoteFactsOver } from '../../remote-runs/__tests__/remote-fact-fakes.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { MarkNotKeptError } from '../../turn-levels/run-marks.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { createWireReceiver, type WireReceiver, type WireReport } from '../wire-receiver.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1_000;

const put = (record: unknown, over: Partial<WireReport> = {}): WireReport =>
  ({ op: 'records.put', id: ulid(NOW), bootId: BOOT, record, ...over }) as WireReport;

describe('an outside mark the home did not write', () => {
  const kept: string[] = [];
  let broken = false;
  let receiver: WireReceiver;
  let receipts: () => unknown[];
  beforeEach(() => {
    kept.length = 0;
    const db = createTestDb();
    const store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
    receipts = () => db.select().from(wireReceipts).all();
    receiver = createWireReceiver({
      db,
      store,
      writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
      facts: remoteFactsOver(store),
      usage: createTurnUsageStore(db, store),
      now: () => NOW,
      marks: {
        chatsOn: () => ['chat-a', 'chat-b'],
        keep: (sessionId) => {
          if (broken) throw new MarkNotKeptError();
          kept.push(sessionId);
        },
      },
    });
  });
  const madeUp = { kind: 'mark_raised', raised: { mark: 'made_up' } };

  it.each([
    { what: 'that names one chat of its computer', over: { chatId: 'chat-b' }, chats: ['chat-b'] },
    { what: 'that names no chat of its', over: { chatId: 'chat-z' }, chats: ['chat-a', 'chat-b'] },
    {
      what: 'past the week receipts are kept',
      id: ulid(NOW - 8 * DAY),
      chats: ['chat-a', 'chat-b'],
    },
    { what: 'ahead of the home’s clock', id: ulid(NOW + DAY), chats: ['chat-a', 'chat-b'] },
  ])('$what marks what it may be about', ({ over, id, chats }) => {
    receiver.receive(put({ ...madeUp, ...over }, id ? { id } : {}), { hostId: HOST });
    expect(kept).toEqual(chats);
  });

  it('is not answered as taken while a chat cannot keep it, and is settled when sent again', () => {
    const report = put(madeUp);
    broken = true;
    expect(() => receiver.receive(report, { hostId: HOST })).toThrow(MarkNotKeptError);
    expect(receipts()).toEqual([]);
    broken = false;
    receiver.receive(report, { hostId: HOST });
    receiver.receive(report, { hostId: HOST });
    expect(kept).toEqual(['chat-a', 'chat-b']);
  });
});
