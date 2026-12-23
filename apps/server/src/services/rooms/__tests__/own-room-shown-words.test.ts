/**
 * What the room runner decides before a room turn starts, for the same-room reply rule (spec
 * `fewer-asks` §8.2.1): whether every outside word the turn was shown is its room's own. The
 * agent's own earlier reply carries the seat chat's mark, so without an exception every reply after
 * the first (and the first after a restart) asked. The exception is narrow: only a reply the rule
 * let through from this same seat chat into this room, on record when it posted. A post that names
 * the seat but came from another chat of the agent, which may have read anything, still counts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import { noteEntryMarks } from '../../core/turn-power/turn-levels.js';
import { carryRoomPostWords } from '../../core/turn-power/outside-words.js';
import {
  isOwnRoomPost,
  resetOwnRoomWords,
  setOwnRoomDb,
} from '../../core/turn-power/mark-record/own-room-words.js';
import { shownWordsAllFromRoom } from '../limits/context-entries.js';
import {
  armOwnRoomReply,
  landedPostOf,
  ownRoomReplyAllowed,
  setOwnRoomReplyCheck,
} from '../limits/own-room-reply.js';

const ROOM = 'room-community';
const BO = 'author-bo';
const SEAT = 'bo-seat';
const SELF = { authorId: BO, sessionId: SEAT };

let db: Db;

/** A post in the room, by its author and the chat it names as its own. */
function post(id: string, authorId: string, sessionId: string | null): RoomEntry {
  return { id, authorId, sessionId } as RoomEntry;
}

/**
 * Land a marked post as the writer does: `caller` made the call, the post names `named`, and with
 * `letThrough` the rule gave `caller`'s call a yes for `ROOM`.
 */
function land(id: string, caller: string, named: string, letThrough: boolean, roomId = ROOM): void {
  noteEntryMarks(id, { outsider: true }, roomId);
  const yes = { sessionId: caller, agentPath: '/agents/made-up-bo', roomId: ROOM };
  const post = { roomId, sessionId: named, ...(letThrough ? { letThrough: yes } : {}) };
  carryRoomPostWords(id, [caller, named], () => true, post);
}

/** Ask the runner's question about a turn shown these posts as the agent's own recent ones. */
function verdict(entries: RoomEntry[], self: { authorId: string; sessionId?: string }): boolean {
  const store = {
    listEntriesByIds: (_roomId: string, ids: string[]) => entries.filter((e) => ids.includes(e.id)),
  };
  const context = { pending: [], ownRecent: entries.map((e) => ({ id: e.id })) };
  return shownWordsAllFromRoom({ store }, ROOM, [], context as unknown as RoomContextData, self);
}

beforeEach(() => {
  db = createTestDb();
  setOwnRoomDb(db);
  setOwnRoomReplyCheck({ allow: () => false, isOwnPost: isOwnRoomPost });
});

afterEach(() => {
  setOwnRoomReplyCheck(undefined);
  setOwnRoomDb(undefined);
  resetOwnRoomWords();
});

describe('the words a room turn was shown (fewer asks §8.2.1)', () => {
  it('counts the seat’s own reply the rule let through as the room’s own', () => {
    land('reply-1', SEAT, SEAT, true);
    expect(verdict([post('reply-1', BO, SEAT)], SELF)).toBe(true);
  });

  it('keeps counting it after a restart, from the saved record', () => {
    land('reply-2', SEAT, SEAT, true);
    resetOwnRoomWords();
    setOwnRoomDb(db);
    expect(verdict([post('reply-2', BO, SEAT)], SELF)).toBe(true);
  });

  it('counts a post under the seat’s name that another chat of the agent made', () => {
    // The other chat read a page; its post landed in the seat's live turn, so it names the seat.
    land('laundered-1', 'bo-other-chat', SEAT, false);
    expect(verdict([post('laundered-1', BO, SEAT)], SELF)).toBe(false);
  });

  it('counts it even when the rule let that other chat’s post through', () => {
    land('laundered-2', 'bo-other-chat', SEAT, true);
    expect(verdict([post('laundered-2', BO, SEAT)], SELF)).toBe(false);
  });

  it('counts the seat’s marked post the rule did not let through (a card someone approved)', () => {
    land('carded-1', SEAT, SEAT, false);
    expect(verdict([post('carded-1', BO, SEAT)], SELF)).toBe(false);
  });

  it('writes no record from a yes given for another room', () => {
    noteEntryMarks('reply-3', { outsider: true }, ROOM);
    const yes = { sessionId: SEAT, agentPath: '/agents/made-up-bo', roomId: 'room-elsewhere' };
    carryRoomPostWords('reply-3', [SEAT, SEAT], () => true, {
      roomId: ROOM,
      sessionId: SEAT,
      letThrough: yes,
    });
    expect(verdict([post('reply-3', BO, SEAT)], SELF)).toBe(false);
  });

  it('counts the agent’s marked post from another chat, and another author’s', () => {
    noteEntryMarks('reply-4', { outsider: true }, ROOM);
    expect(verdict([post('reply-4', BO, 'bo-other-chat')], SELF)).toBe(false);
    noteEntryMarks('relay-1', { outsider: true }, ROOM);
    expect(verdict([post('relay-1', 'author-ana', SEAT)], SELF)).toBe(false);
  });

  it('counts everything when the record cannot be read, or the rule is not wired', () => {
    land('reply-5', SEAT, SEAT, true);
    resetOwnRoomWords();
    setOwnRoomDb(db);
    db.$client.exec('DROP TABLE room_own_reply');
    expect(verdict([post('reply-5', BO, SEAT)], SELF)).toBe(false);

    setOwnRoomDb(createTestDb());
    land('reply-6', SEAT, SEAT, true);
    setOwnRoomReplyCheck(undefined);
    expect(verdict([post('reply-6', BO, SEAT)], SELF)).toBe(false);
  });
});

describe('the yes the rule gives one post call', () => {
  const landed = { roomId: ROOM, sessionId: SEAT };

  beforeEach(() => {
    setOwnRoomReplyCheck({ allow: (sessionId) => sessionId === SEAT, isOwnPost: () => false });
  });

  it('goes to the post that call writes, once', () => {
    const call = { roomId: ROOM };
    expect(ownRoomReplyAllowed(SEAT, '/agents/made-up-bo', ROOM, call)).toBe(true);
    armOwnRoomReply(call);
    expect(landedPostOf(landed).letThrough).toMatchObject({ sessionId: SEAT, roomId: ROOM });
    expect(landedPostOf(landed).letThrough).toBeUndefined();
    armOwnRoomReply(call);
    expect(landedPostOf(landed).letThrough).toBeUndefined();
  });

  it('never reaches another call from the same chat, such as one that waits on a card', () => {
    const plain = { roomId: ROOM };
    const carded = { roomId: ROOM };
    expect(ownRoomReplyAllowed(SEAT, '/agents/made-up-bo', ROOM, plain)).toBe(true);
    // The carded call's gate said no, so it kept nothing; a person then lets it through.
    armOwnRoomReply(carded);
    expect(landedPostOf(landed).letThrough).toBeUndefined();
  });

  it('keeps nothing when the gate said no, or decided without a call', () => {
    const call = { roomId: ROOM };
    expect(ownRoomReplyAllowed('bo-other-chat', '/agents/made-up-bo', ROOM, call)).toBe(false);
    expect(ownRoomReplyAllowed(SEAT, '/agents/made-up-bo', ROOM)).toBe(true);
    armOwnRoomReply(call);
    expect(landedPostOf(landed).letThrough).toBeUndefined();
  });

  it('is gone by the next task when the write threw before taking it', async () => {
    const call = { roomId: ROOM };
    ownRoomReplyAllowed(SEAT, '/agents/made-up-bo', ROOM, call);
    armOwnRoomReply(call);
    await Promise.resolve();
    expect(landedPostOf(landed).letThrough).toBeUndefined();
  });
});
