/**
 * The saved "only this room's words" record (`session_own_room`, spec `fewer-asks` §8.2.1), as
 * Security reads it: it only ever narrows. `NULL` is final, nothing writes a room over `NULL` or
 * over another room, every other source joining the chat's ever-read set clears it, a moved seat
 * never starts with a fresh room, and a record that cannot be read lets nothing through.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionOwnRoom, type Db } from '@dorkos/db';
import {
  addEverSources,
  noteReadMark,
  noteTrustedRead,
  openEverSources,
  resetLiveOutsiderTurns,
} from '../../live-outsider-turns.js';
import { carrySessionMarks } from '../../seat-marks.js';
import { ownRoomSource, resetOwnRoomWords, savedOwnRoom, setOwnRoomDb } from '../own-room-words.js';

let db: Db;
let chats = 0;
let chat: string;

/** What the table holds for a chat: its room, `null`, or `'none'` with no row. */
function row(id: string): string | null | 'none' {
  const found = db
    .select({ roomId: sessionOwnRoom.roomId })
    .from(sessionOwnRoom)
    .where(eq(sessionOwnRoom.sessionId, id))
    .get();
  return found === undefined ? 'none' : found.roomId;
}

/** A restart: memory forgotten, the table kept. */
function restart(): void {
  resetLiveOutsiderTurns();
  resetOwnRoomWords();
}

beforeEach(() => {
  db = createTestDb();
  setOwnRoomDb(db);
  chats += 1;
  chat = `chat-made-up-${chats}`;
  openEverSources(chat, false);
});

afterEach(() => {
  setOwnRoomDb(undefined);
  restart();
});

describe('the saved only-this-room record', () => {
  it('names the room while its words are all the chat took', () => {
    addEverSources(chat, [ownRoomSource('room-one')]);
    expect(row(chat)).toBe('room-one');
  });

  it('clears for good once any other source joins, and never names a room again', () => {
    addEverSources(chat, [ownRoomSource('room-one')]);
    noteReadMark(chat, '/agents/made-up', { kind: 'web', host: 'example.test' });
    expect(row(chat)).toBeNull();
    // A fresh set after a restart, the same room again: still nothing.
    restart();
    openEverSources(chat, false);
    addEverSources(chat, [ownRoomSource('room-one')]);
    expect(row(chat)).toBeNull();
    expect(savedOwnRoom(chat)).toBeUndefined();
  });

  it('clears on a trusted read and on a carried source, not only a marking one', () => {
    addEverSources(chat, [ownRoomSource('room-one')]);
    noteTrustedRead(chat, { kind: 'web', host: 'trusted.example.test' });
    expect(row(chat)).toBeNull();

    const other = `${chat}-carried`;
    openEverSources(other, false);
    addEverSources(other, [ownRoomSource('room-one')]);
    addEverSources(other, [{ kind: 'connector', connectionId: 'conn-made-up' }]);
    expect(row(other)).toBeNull();
  });

  it('turns another room into NULL, never into the other room', () => {
    addEverSources(chat, [ownRoomSource('room-one')]);
    addEverSources(chat, [ownRoomSource('room-two')]);
    expect(row(chat)).toBeNull();
  });

  it('gives a moved seat no fresh room', () => {
    addEverSources(chat, [ownRoomSource('room-one')]);
    const moved = `${chat}-moved`;
    carrySessionMarks(chat, moved);
    expect(row(moved)).not.toBe('room-one');
    expect(savedOwnRoom(moved)).toBeUndefined();
  });

  it('lets nothing through, and writes nothing, when the record cannot be read', () => {
    db.$client.exec('DROP TABLE session_own_room');
    addEverSources(chat, [ownRoomSource('room-one')]);
    expect(savedOwnRoom(chat)).toBeUndefined();
  });
});
