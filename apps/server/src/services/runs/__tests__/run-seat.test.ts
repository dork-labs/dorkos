/**
 * The room seat a run's chat held when it was created (C11-3, `seat/run-seat.ts`):
 * written by the record's one insert on every door, from the space's own seat
 * row, never changed after, and never NULL for a read that could not tell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomSessions, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunFactsSink, createRunRecord, type RunRecord } from '../index.js';

const ROOM = 'room-made-up-seat';
const ANA = 'ana';
const SEAT_CHAT = 'chat-made-up-seat';
const SEAT = { roomId: ROOM, authorId: ANA };

let db: Db;
let record: RunRecord;
const clock = Date.parse('2026-12-12T10:00:00.000Z');

/** Seat Ana in the room on a chat. */
function seat(sessionId: string, roomId = ROOM): void {
  db.insert(roomSessions)
    .values({ roomId, authorId: ANA, sessionId, createdAt: new Date(clock).toISOString() })
    .run();
}

/** A run the dispatcher accepts for the chat: a person typing, or a delivered message. */
function accepted(chatKey: string, origin: { kind: 'interactive' } | { kind: 'chat-message' }) {
  const runId = createRunFactsSink(record.store).dispatcher.accept({ chatKey, origin });
  return record.store.get(runId)!;
}

beforeEach(() => {
  db = createTestDb();
  record = createRunRecord(db, { epoch: '01BXXR00MRUN0000000000SEAT', now: () => clock });
});

afterEach(() => vi.restoreAllMocks());

describe('every door records the seat the chat holds', () => {
  it('a room turn', () => {
    seat(SEAT_CHAT);
    const run = record.line.save({
      sessionId: SEAT_CHAT,
      hold: {
        roomId: ROOM,
        authorId: ANA,
        agentPath: '/agents/ana',
        displayName: 'Ana',
        firstEntryId: 'e1',
        firstAt: clock,
        triggers: [
          {
            entryId: 'e1',
            reason: 'mention',
            depth: 0,
            engaged: null,
            duringTurn: false,
            at: clock,
          },
        ],
        parked: false,
      },
      availableAt: clock,
    });
    expect(run.seat).toEqual(SEAT);
  });

  it('a person typing in the seat chat', () => {
    seat(SEAT_CHAT);
    expect(accepted(SEAT_CHAT, { kind: 'interactive' }).seat).toEqual(SEAT);
  });

  it('a hand-off delivered to the seat', () => {
    seat(SEAT_CHAT);
    expect(accepted(SEAT_CHAT, { kind: 'chat-message' }).seat).toEqual(SEAT);
  });

  it('after a reseat: the new chat holds the seat, the old one is a direct chat', () => {
    seat('chat-made-up-new');
    expect(accepted('chat-made-up-new', { kind: 'interactive' }).seat).toEqual(SEAT);
    expect(accepted(SEAT_CHAT, { kind: 'interactive' }).seat).toBeNull();
  });
});

describe('the seat is never guessed', () => {
  it('two seats for one chat is the unknown mark, not either room', () => {
    seat(SEAT_CHAT);
    seat(SEAT_CHAT, 'room-made-up-other');
    expect(accepted(SEAT_CHAT, { kind: 'interactive' }).seat).toBe('unknown');
  });

  it('a seat read that fails is the unknown mark, never NULL', () => {
    seat(SEAT_CHAT);
    const select = db.select.bind(db);
    vi.spyOn(db, 'select').mockImplementation(((fields?: Record<string, unknown>) => {
      if (fields && 'authorId' in fields && 'roomId' in fields) throw new Error('disk gone');
      return select(fields as never);
    }) as typeof db.select);
    expect(accepted(SEAT_CHAT, { kind: 'interactive' }).seat).toBe('unknown');
  });
});

describe('the seat is written once', () => {
  it('no patch, move or re-key changes it', () => {
    seat(SEAT_CHAT);
    const run = accepted(SEAT_CHAT, { kind: 'interactive' });
    const forged = { seatRoomId: 'room-made-up-forged', seatAuthorId: 'bob' };
    record.store.annotate(run.id, { waitingOnPerson: true, ...forged } as never);
    record.store.move(record.store.get(run.id)!, 'cancelled', forged as never);
    record.store.rekeyChat(SEAT_CHAT, 'chat-made-up-rekeyed');
    expect(record.store.get(run.id)!.seat).toEqual(SEAT);
  });
});
