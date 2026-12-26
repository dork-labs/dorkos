/**
 * A saved spin-off report follows a chat's automatic account moves to the room seat they lead to,
 * when nothing recorded the seat's own move (DOR-5677).
 *
 * The seat is found only when it is the one this chat held: its row is as old as the first link,
 * and the spin-off started by then. Everybody else asking whose seat a chat held is told nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chatLinks,
  eq,
  roomMembers,
  roomReportOutbox,
  roomSeatMoves,
  roomSessions,
  type Db,
} from '@dorkos/db';
import { RoomSessionLedger } from '../../session-bindings/room-session-ledger.js';
import { HandoffOutboxStore } from '../outbox/handoff-outbox-store.js';
import { reportSeatScope } from '../outbox/report-seat-scope.js';
import {
  FIRST_MOVE,
  NOW,
  SEAT,
  SECOND_MOVE,
  iso,
  seedMovedSeat,
  startChild,
} from './moved-seat-fixture.js';

let db: Db;

/** An automatic move from one chat to the next. */
function link(from: string, to: string, at: number, why: 'account_out' | 'person' = 'account_out') {
  db.insert(chatLinks)
    .values({
      toSessionId: to,
      fromSessionId: from,
      why,
      fromRuntime: 'claude-code',
      toRuntime: 'claude-code',
      createdAt: iso(at),
    })
    .run();
}

/** Save a report of `child`'s, as this build would. */
function save() {
  return new HandoffOutboxStore(db).reports.create(
    'child',
    'old-seat',
    {
      kind: 'turn',
      reason: 'finished',
      window: { to: NOW },
      marks: {},
      outsideWords: false,
      since: NOW,
    },
    'turn-1'
  );
}

const savedSeat = (id: string) => {
  const { reports } = new HandoffOutboxStore(db);
  return reports.decode(reports.get(id)!).seat;
};

beforeEach(() => {
  db = seedMovedSeat();
  db.delete(roomSeatMoves).run();
});

describe('reportSeatScope over account links', () => {
  it('finds the seat only for a spin-off started by the first link', () => {
    link('old-seat', 'middle-seat', FIRST_MOVE);
    link('middle-seat', 'seat-now', SECOND_MOVE);

    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE)).toEqual(SEAT);
    // Between the two links: the old chat no longer held the seat.
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE + 1)).toBeNull();
    expect(reportSeatScope(db, 'middle-seat', FIRST_MOVE + 1)).toEqual(SEAT);
    expect(reportSeatScope(db, 'old-seat', null)).toBeNull();
  });

  it('goes on through a move that was recorded and left no link', () => {
    link('old-seat', 'middle-seat', FIRST_MOVE);
    db.insert(roomSeatMoves)
      .values({
        fromSessionId: 'middle-seat',
        roomId: SEAT.roomId,
        authorId: SEAT.authorId,
        movedAt: SECOND_MOVE,
      })
      .run();

    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE)).toEqual(SEAT);
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE + 1)).toBeNull();
  });

  it('never follows a move a person made', () => {
    link('old-seat', 'seat-now', FIRST_MOVE, 'person');
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();
  });

  it('takes no seat made after the first link, even when the join time looks older', () => {
    // An unregistered agent that comes back keeps its join time, and a private chat a bridge
    // adopts brings its older links: the seat row alone says when this seat began.
    link('old-seat', 'seat-now', FIRST_MOVE);
    db.update(roomSessions)
      .set({ createdAt: iso(FIRST_MOVE + 1) })
      .run();
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();
  });

  it('takes no seat of a later membership, and none once the agent left', () => {
    link('old-seat', 'seat-now', FIRST_MOVE);
    db.update(roomMembers)
      .set({ joinedAt: iso(FIRST_MOVE + 1) })
      .run();
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();
    db.delete(roomMembers).run();
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();
  });

  it('gives no seat for links that loop, and follows five links but not six', () => {
    link('old-seat', 'middle-seat', FIRST_MOVE);
    link('middle-seat', 'old-seat', FIRST_MOVE);
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();

    db.delete(chatLinks).run();
    ['c1', 'c2', 'c3', 'c4', 'c5', 'seat-now'].reduce((from, to) => {
      link(from, to, FIRST_MOVE);
      return to;
    }, 'old-seat');
    expect(reportSeatScope(db, 'old-seat', FIRST_MOVE - 1)).toBeNull();
    expect(reportSeatScope(db, 'c1', FIRST_MOVE - 1)).toEqual(SEAT);
  });

  it('leaves what every other reader is told unchanged', () => {
    link('old-seat', 'seat-now', FIRST_MOVE);
    const ledger = new RoomSessionLedger(db);
    expect(ledger.seatMovedFrom('old-seat')).toBeUndefined();
    expect(ledger.bindingForSession('old-seat')).toBeUndefined();
  });
});

describe('a report saved for the chat before its links were followed', () => {
  beforeEach(() => startChild(db, 'old-seat', FIRST_MOVE - 60_000));

  it('is moved to the seat at recovery', () => {
    const { id } = save();
    expect(savedSeat(id)).toBeNull();
    link('old-seat', 'seat-now', FIRST_MOVE);

    const recovered = new HandoffOutboxStore(db).reports.recover(NOW);

    expect(recovered.map((row) => row.id)).toEqual([id]);
    expect(savedSeat(id)).toEqual(SEAT);
  });

  it('never goes to a room that took the chat on after it was saved, wherever the chat went', () => {
    const { id } = save();
    db.update(roomSessions)
      .set({ createdAt: iso(NOW + 1) })
      .run();
    link('old-seat', 'seat-now', NOW + 2);

    new HandoffOutboxStore(db).reports.recover(NOW + 3);

    expect(savedSeat(id)).toBeNull();
  });

  it('never goes to the room when that chat has itself become the room’s seat', () => {
    const { id } = save();
    db.update(roomSessions).set({ sessionId: 'old-seat' }).run();

    expect(new HandoffOutboxStore(db).reports.recover(NOW)).toEqual([]);

    expect(savedSeat(id)).toBeNull();
    const row = db.select().from(roomReportOutbox).where(eq(roomReportOutbox.id, id)).get();
    expect(row!.state).toBe('quarantined');
  });
});
