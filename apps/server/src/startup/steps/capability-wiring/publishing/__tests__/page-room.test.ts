/**
 * Which room a page counts for, over the real room store and the real record of
 * who started each chat (DOR-5777). Made-up names: Ana is an agent with a seat
 * in #launch, in the chat `seat`.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { SessionStartedByStore } from '../../../../../services/conversations/chat-origin/session-started-by-store.js';
import {
  agentLookupFor,
  createRoomHarness,
} from '../../../../../services/rooms/__tests__/room-test-harness.js';
import { DirectChats } from '../../../../../services/rooms/direct-chat/direct-chats.js';
import { pageRoomsFor, type PageRooms } from '../page-room.js';

const ANA = '/agents/ana';

let h: ReturnType<typeof createRoomHarness>;
let starts: SessionStartedByStore;
let rooms: PageRooms;
let launch: string;
let ana: string;

beforeEach(() => {
  h = createRoomHarness({ agents: agentLookupFor({ [ANA]: { name: 'Ana' } }) });
  starts = new SessionStartedByStore(h.db);
  rooms = pageRoomsFor({ rooms: h.store, starts: () => starts });
  launch = h.service.createRoom(
    { kind: 'channel', title: 'Launch', members: [], agentPaths: [ANA] },
    h.viewer
  ).id;
  ana = h.authors.resolveAgent(ANA, 'Ana').id;
  h.store.bindRoomSession(launch, ana, 'seat', new Date().toISOString());
});

/** Record that `parent` started `child`, or that `child` is its copy on another account. */
function start(child: string, parent: string, over: { carried?: boolean; at?: number } = {}) {
  starts.insert({
    sessionId: child,
    kind: 'chat',
    extensionId: null,
    startedBySessionId: parent,
    originExtensionId: null,
    reason: null,
    carried: over.carried ?? false,
    createdAt: new Date(over.at ?? Date.now()).toISOString(),
  });
}

/** Ana's direct message with the owner. */
function directMessage(): string {
  const chats = new DirectChats({
    store: h.store,
    authors: h.authors,
    rooms: h.service,
    operator: () => h.authors.getById(h.human)!,
    ownerViewer: () => h.viewer,
  });
  return chats.ensureForAgent(ANA, 'Ana').roomId;
}

/** Move Ana's seat to a fresh chat, and say when. */
function moveSeat(): number {
  expect(h.store.rebindRoomSession(launch, ana, 'fresh-seat')).toBe(true);
  h.store.sessionLedger.recordSeatMove('seat', launch, ana);
  return h.store.sessionLedger.seatMovedFrom('seat')!.movedAt;
}

describe('the chats above a page`s chat', () => {
  it('finds the room of the seat itself, of its side chat, and of that one`s side chat', () => {
    start('side', 'seat');
    start('side-of-side', 'side');
    for (const chat of ['seat', 'side', 'side-of-side']) {
      expect(rooms.pageRoomIdOf(chat)).toBe(launch);
    }
  });

  it('looks past a side chat`s move to another account', () => {
    start('side', 'seat');
    start('side-on-b', 'side', { carried: true });
    expect(rooms.pageRoomIdOf('side-on-b')).toBe(launch);
  });

  it('finds none when nobody, or a mini app, started the chain', () => {
    start('side', 'top');
    expect(rooms.pageRoomIdOf('side')).toBeUndefined();
    starts.insert({
      sessionId: 'top',
      kind: 'extension',
      extensionId: 'board',
      startedBySessionId: 'seat',
      originExtensionId: 'board',
      reason: null,
      createdAt: new Date().toISOString(),
    });
    expect(rooms.pageRoomIdOf('side')).toBeUndefined();
  });

  it('ends at a loop, one that runs through an account move included', () => {
    start('a', 'b');
    start('b', 'a');
    expect(rooms.pageRoomIdOf('a')).toBeUndefined();
    start('c', 'd', { carried: true });
    start('d', 'c');
    expect(rooms.pageRoomIdOf('c')).toBeUndefined();
  });

  it('steps up ten chats and no further, account moves counted', () => {
    start('n1', 'seat');
    for (let n = 2; n <= 11; n += 1) start(`n${n}`, `n${n - 1}`, { carried: n % 2 === 0 });
    expect(rooms.pageRoomIdOf('n10')).toBe(launch);
    expect(rooms.pageRoomIdOf('n11')).toBeUndefined();
  });
});

describe('only a channel counts', () => {
  it('finds none for a direct message, nor for a side chat started from one', () => {
    const dm = directMessage();
    // A direct chat has its seat from the start; give it a name the test can use.
    expect(h.store.rebindRoomSession(dm, ana, 'dm-seat')).toBe(true);
    start('dm-side', 'dm-seat');
    expect(rooms.pageRoomIdOf('dm-seat')).toBeUndefined();
    expect(rooms.pageRoomIdOf('dm-side')).toBeUndefined();
    expect(rooms.channelNamed(dm)).toBeUndefined();
  });

  it('finds none for a kind of room it does not know', () => {
    start('side', 'seat');
    const odd = { ...h.store.getRoom(launch)!, kind: 'stage' as 'channel' };
    const oddRooms = pageRoomsFor({
      rooms: { sessionLedger: h.store.sessionLedger, getRoom: () => odd },
      starts: () => starts,
    });
    expect(oddRooms.pageRoomIdOf('side')).toBeUndefined();
    expect(oddRooms.channelNamed(launch)).toBeUndefined();
  });

  it('names a channel by its slug, and a room that is gone not at all', () => {
    expect(rooms.channelNamed(launch)).toEqual({ roomId: launch, name: '#launch' });
    expect(rooms.channelNamed('gone')).toBeUndefined();
  });
});

describe('a version saved earlier, by the chat a seat has since moved off', () => {
  const iso = (ms: number) => new Date(ms).toISOString();

  it('counts for the room when it was saved by the move, and not after', () => {
    const movedAt = moveSeat();
    expect(rooms.pageRoomIdOf('seat', iso(movedAt))).toBe(launch);
    expect(rooms.pageRoomIdOf('seat', iso(movedAt + 1))).toBeUndefined();
  });

  it('has no room when its time cannot be read, nor for a version being saved now', () => {
    moveSeat();
    for (const unreadable of ['', 'not a time']) {
      expect(rooms.pageRoomIdOf('seat', unreadable)).toBeUndefined();
    }
    expect(rooms.pageRoomIdOf('seat')).toBeUndefined();
  });

  it('counts for the seat the chat still holds when a recorded move was undone', () => {
    h.store.sessionLedger.recordSeatMove('seat', launch, ana);
    const { movedAt } = h.store.sessionLedger.seatMovedFrom('seat')!;
    for (const at of [movedAt - 60_000, movedAt + 60_000]) {
      expect(rooms.pageRoomIdOf('seat', iso(at))).toBe(launch);
    }
  });

  it('has no room when the seat was in a direct message', () => {
    const dm = directMessage();
    expect(h.store.rebindRoomSession(dm, ana, 'dm-seat')).toBe(true);
    expect(h.store.rebindRoomSession(dm, ana, 'dm-fresh')).toBe(true);
    h.store.sessionLedger.recordSeatMove('dm-seat', dm, ana);
    const { movedAt } = h.store.sessionLedger.seatMovedFrom('dm-seat')!;
    expect(rooms.pageRoomIdOf('dm-seat', iso(movedAt - 60_000))).toBeUndefined();
  });
});

describe('after the seat moved to a fresh chat', () => {
  it('counts a side chat started by the move, and not one started after', () => {
    const movedAt = moveSeat();
    start('at-the-move', 'seat', { at: movedAt });
    start('after', 'seat', { at: movedAt + 1 });
    expect(rooms.pageRoomIdOf('at-the-move')).toBe(launch);
    expect(rooms.pageRoomIdOf('after')).toBeUndefined();
  });

  it('goes by the side chat`s first start, not by its later copy on another account', () => {
    const movedAt = moveSeat();
    start('before', 'seat', { at: movedAt - 60_000 });
    start('before-on-b', 'before', { carried: true, at: movedAt + 60_000 });
    expect(rooms.pageRoomIdOf('before-on-b')).toBe(launch);
  });

  it('finds none when the first start is unknown', () => {
    const movedAt = moveSeat();
    // A copy of the old seat's own chat: its row has a time, but no first start stands behind it.
    start('copy', 'seat', { carried: true, at: movedAt - 60_000 });
    expect(rooms.pageRoomIdOf('copy')).toBeUndefined();
  });
});
