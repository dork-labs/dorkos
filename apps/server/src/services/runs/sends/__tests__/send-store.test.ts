/**
 * The send store (spec `send-to-an-agent` §4.6, §6.1, D6): the seat rule's
 * insert-or-read (P35, A3), a kept chat that cannot be reused (P18, P19), the
 * words across a restart (P8's store half), the request hash a repeat is
 * recognised by (P9's store half), and the writes the store and its table
 * refuse. Real SQLite.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AGENT_SEND_CALLER_KINDS, agentSendSeats, agentSends, type Db } from '@dorkos/db';
import { DIRECT_SEND_CALLERS } from '@dorkos/shared/turn-port';
import { createTestDb } from '@dorkos/test-utils/db';
import { sendRequestHash, sendSourceRef, sendStartKey } from '../send-keys.js';
import {
  AgentSendStore,
  agentSendWords,
  type SeatClaim,
  type AgentSendSeat,
} from '../send-store.js';

const AGENT = '01JZAGENTDEMO000000000000A';
type SendCaller = AgentSendSeat['caller'];

const PROGRAM: SendCaller = { kind: 'program', key: 'program:key-demo-1' };
const OTHER: SendCaller = { kind: 'program', key: 'program:key-demo-2' };

let db: Db;
let store: AgentSendStore;
let chats: number;

beforeEach(() => {
  db = createTestDb();
  store = new AgentSendStore(db);
  chats = 0;
});

const claim = (over: Partial<SeatClaim> = {}): SeatClaim => ({
  agentId: AGENT,
  caller: PROGRAM,
  conversationKey: 'thread-1',
  mintChat: () => `chat-${++chats}`,
  usable: () => true,
  ...over,
});

/** The code a call refuses with, or `undefined` when it does not. */
function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof Error && err.name === 'SendStoreError')
      return (err as unknown as { code: string }).code;
    throw err;
  }
}

const HASH = sendRequestHash({ agentId: AGENT, words: 'Hello', conversationKey: 'thread-1' });

describe('the seat rule (§6.1)', () => {
  it('opens a new chat and a new row for every send with no key', () => {
    const first = store.claimSeat(claim({ conversationKey: null }));
    const second = store.claimSeat(claim({ conversationKey: null }));
    expect(first.opened && second.opened).toBe(true);
    expect(first.seat.sessionId).not.toBe(second.seat.sessionId);
    expect(db.select().from(agentSendSeats).all()).toHaveLength(2);
  });

  it('lands two sends with one key in one chat, in either order (P35)', () => {
    const other = new AgentSendStore(db);
    for (let i = 0; i < 10; i++) {
      const [a, b] = i % 2 === 0 ? [store, other] : [other, store];
      const key = `thread-${i}`;
      const first = a.claimSeat(claim({ conversationKey: key }));
      const second = b.claimSeat(claim({ conversationKey: key }));
      expect([first.opened, second.opened]).toEqual([true, false]);
      expect(second.seat.id).toBe(first.seat.id);
      expect(second.seat.sessionId).toBe(first.seat.sessionId);
    }
    expect(db.select().from(agentSendSeats).all()).toHaveLength(10);
  });

  it('keeps one caller’s key from reaching another’s chat (A3)', () => {
    const mine = store.claimSeat(claim());
    const theirs = store.claimSeat(claim({ caller: OTHER }));
    expect(theirs.opened).toBe(true);
    expect(theirs.seat.sessionId).not.toBe(mine.seat.sessionId);
  });

  it('replaces a kept chat that is gone or moved under the row that won (P18, P19, P35)', () => {
    const kept = store.claimSeat(claim()).seat;
    const usable = (sessionId: string) => sessionId !== kept.sessionId;
    const first = store.claimSeat(claim({ usable }));
    const second = store.claimSeat(claim({ usable }));
    expect(first).toMatchObject({ opened: true, seat: { id: kept.id } });
    expect(first.seat.sessionId).not.toBe(kept.sessionId);
    expect(second).toMatchObject({ opened: false, seat: { sessionId: first.seat.sessionId } });
    expect(store.seatOfChat(kept.sessionId)).toBeUndefined();
    expect(store.seatOfChat(first.seat.sessionId)?.caller).toEqual(PROGRAM);
  });

  it('refuses a caller key that does not begin with its kind, or an empty key', () => {
    expect(
      refusal(() => store.claimSeat(claim({ caller: { kind: 'peer', key: 'program:x' } })))
    ).toBe('invalid_seat');
    expect(
      refusal(() => store.claimSeat(claim({ caller: { kind: 'agent', key: 'agent:' } })))
    ).toBe('invalid_seat');
    expect(refusal(() => store.claimSeat(claim({ conversationKey: '' })))).toBe('invalid_seat');
    expect(db.select().from(agentSendSeats).all()).toHaveLength(0);
  });

  it('holds the same rules in the table', () => {
    const row: typeof agentSendSeats.$inferInsert = {
      id: 'seat-raw',
      agentId: AGENT,
      callerKind: 'program',
      callerKey: 'program:key-demo-1',
      conversationKey: 'thread-1',
      sessionId: 'chat-raw',
      createdAt: 'now',
      lastUsedAt: 'now',
    };
    db.insert(agentSendSeats).values(row).run();
    const insert = (over: Partial<typeof row>) => () =>
      db
        .insert(agentSendSeats)
        .values({ ...row, id: 'seat-2', sessionId: 'chat-2', ...over })
        .run();
    expect(insert({})).toThrow(/UNIQUE/);
    expect(insert({ sessionId: 'chat-raw', conversationKey: 'other' })).toThrow(/UNIQUE/);
    expect(insert({ callerKey: 'peer:local-token' })).toThrow(/CHECK/);
    expect(insert({ callerKind: 'app' as never, callerKey: 'app:x' })).toThrow(/CHECK/);
    expect(insert({ conversationKey: '' })).toThrow(/CHECK/);
    // No key: any number of rows for one caller and agent.
    expect(insert({ conversationKey: null })).not.toThrow();
  });
});

describe('a send’s words (§4.6)', () => {
  it('reads them back byte for byte after a restart, as the word source (P8)', () => {
    const { seat } = store.claimSeat(claim());
    const words = 'Line one\n  «fenced» \u{1F600}\r\nend ';
    const id = store.newId();
    store.record({ id, runId: 'run-1', seat, requestHash: HASH, content: words });
    const source = agentSendWords(new AgentSendStore(db));
    expect(sendSourceRef(id)).toBe(`agent-send:${id}`);
    expect(source.read(id, { sessionId: seat.sessionId })).toBe(words);
    expect(new AgentSendStore(db).ofRun('run-1')).toMatchObject({
      seatId: seat.id,
      caller: PROGRAM,
      conversationKey: 'thread-1',
      sessionId: seat.sessionId,
      requestHash: HASH,
    });
  });

  it('refuses a malformed send, a second send for one run, and a seat that moved', () => {
    const { seat } = store.claimSeat(claim());
    const send = { runId: 'run-1', seat, requestHash: HASH, content: 'Hi' };
    expect(refusal(() => store.record({ ...send, requestHash: 'abc' }))).toBe('invalid_send');
    expect(refusal(() => store.record({ ...send, content: '' }))).toBe('invalid_send');
    store.record(send);
    expect(() => store.record(send)).toThrow(/UNIQUE/);
    store.claimSeat(claim({ usable: () => false }));
    expect(refusal(() => store.record({ ...send, runId: 'run-2' }))).toBe('seat_moved');
    expect(db.select().from(agentSends).all()).toHaveLength(1);
  });
});

describe('the keys a send is saved under', () => {
  it('recognises a repeat by what was sent, never by the rendered words (P9)', () => {
    const asSent = { agentId: AGENT, words: 'Hello', conversationKey: 'thread-1' };
    expect(sendRequestHash({ ...asSent })).toBe(HASH);
    expect(sendRequestHash({ ...asSent, words: 'Hello!' })).not.toBe(HASH);
    expect(sendRequestHash({ ...asSent, conversationKey: 'thread-2' })).not.toBe(HASH);
    expect(sendRequestHash({ agentId: AGENT, words: 'Hello' })).not.toBe(HASH);
    expect(HASH).toMatch(/^[0-9a-f]{64}$/);
  });

  it('puts the caller key first in the start key, so two callers’ keys never meet', () => {
    expect(sendStartKey(PROGRAM.key, 'k1')).toBe('send:program:key-demo-1:k1');
    expect(sendStartKey(OTHER.key, 'k1')).not.toBe(sendStartKey(PROGRAM.key, 'k1'));
  });

  it('names the same caller kinds as the origin', () => {
    expect([...AGENT_SEND_CALLER_KINDS]).toEqual([...DIRECT_SEND_CALLERS]);
  });
});
