/**
 * @vitest-environment node
 *
 * The side turns of an agent that moved to another computer (spec
 * `space-computer-contract` §9; step W20): a hand-off, a welcome back and a
 * private message each run in the seat's new chat, where the agent is, through
 * the server's own runner and run record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { ChatMessageStore } from '../../../../services/conversations/chat-messages/chat-message-store.js';
import { recordFixturePublicSource } from '../../../../services/rooms/__tests__/durable-handoff-fixture.js';
import {
  settleUntil,
  type RoomHarness,
} from '../../../../services/rooms/__tests__/room-test-harness.js';
import { ANA, hops, movedRoomsHome } from './room-seat-moves.fixture.js';

let home: ReturnType<typeof movedRoomsHome>;
let rooms: ReturnType<typeof home.boot>;
type Room = ReturnType<typeof rooms.channel>;
/** Boot the rooms on the same database, hand-offs on. */
const boot = () => {
  rooms = home.boot({ real: true });
  rooms.service.handoffs.initializeDurable(() => undefined);
};
beforeEach(() => {
  home = movedRoomsHome();
  boot();
});
afterEach(async () => {
  vi.restoreAllMocks();
  rooms.service.handoffs.stop();
  rooms.record.worker.stop();
  await hops(5);
  home.close();
});

/** A room whose seat's chat ran on the garage computer, after the agent moved on. */
async function leftBehind() {
  const room = rooms.channel();
  home.place(home.garage);
  rooms.say(room);
  await settleUntil(() => rooms.runOf(room)?.status === 'settled', 'the first turn to end');
  await rooms.service.triggersIdle();
  home.place(home.rented);
  return { room, old: rooms.seat(room) };
}
/** The agent hands a post for the room from another of its chats. */
async function handOff(room: Room) {
  const { store, authors } = rooms;
  const harness = { db: home.db, store, authors } as RoomHarness;
  await recordFixturePublicSource(harness, 'drafting-chat', ANA.home, room.id);
  const receipt = await rooms.service.handoffs.handOff({
    roomId: room.id,
    author: rooms.authors.getById(rooms.ana)!,
    text: 'The build is green.',
    verbatim: false,
    callerSessionId: 'drafting-chat',
  });
  return receipt.handoffId as string;
}
const statusOf = (id: string) => rooms.service.handoffs.status(id, rooms.ana);
/** A welcome back in the room. */
const welcomeBack = (room: Room) =>
  rooms.service.askAside({
    roomId: room.id,
    authorId: rooms.ana,
    aboutEntryId: rooms.store.listEntries(room.id, { limit: 1 })[0]!.id,
    prompt: 'Is there a next step?',
  });
/** That the second turn ran once, in one new chat, where the agent is. */
function ranThere(room: Room, old: string) {
  const next = rooms.seat(room);
  expect(next).not.toBe(old);
  expect(home.sent).toHaveLength(2);
  expect(home.sent[1]!.request).toMatchObject({ sessionId: next, agentId: ANA.id });
  expect(home.hostOf(next)).toBe(hostRefOf(home.rented));
  expect(rooms.computer.requests).toHaveLength(0);
  expect(home.moves()).toHaveLength(1);
}

describe('a side turn of an agent that moved', () => {
  it('runs a hand-off in the seat’s new chat, to its end', async () => {
    const { room, old } = await leftBehind();
    const id = await handOff(room);
    await rooms.service.handoffs.idle();
    ranThere(room, old);
    // The turn ended and posted nothing: not refused, and not a turn that broke.
    expect(statusOf(id)).toMatchObject({
      status: 'declined',
      reason: "it didn't say why. Ask in the room.",
    });
  });

  it('says a hand-off’s turn broke when it failed on the other computer', async () => {
    const { room } = await leftBehind();
    home.dials.ending = 'failed';
    const id = await handOff(room);
    await rooms.service.handoffs.idle();
    expect(statusOf(id)).toMatchObject({ reason: 'the chat stopped. Open it to continue.' });
  });

  it('runs a welcome back in the seat’s new chat, and lets the seat go', async () => {
    const { room, old } = await leftBehind();
    await welcomeBack(room);
    ranThere(room, old);
    rooms.say(room);
    await settleUntil(() => home.sent.length === 3, 'the next turn to start');
    expect(home.sent[2]!.request.sessionId).toBe(rooms.seat(room));
  });

  it('runs a private message in the seat’s new chat', async () => {
    const { room, old } = await leftBehind();
    const receipts = new ChatMessageStore(home.db);
    const inbox = rooms.service.createSeatMessages(receipts, () => undefined);
    const { messageId } = inbox.admit({
      target: inbox.resolveSeatTarget(old)!,
      row: {
        id: 'message-1',
        fromSessionId: 'peer-chat',
        fromAgentId: ANA.id,
        fromAgentPath: ANA.home,
        fromAgentName: 'Ana',
        fromChatTitle: null,
        toSessionId: old,
        kind: 'message',
        text: 'The ferns are dry.',
        summary: null,
        nonce: null,
        delivery: 'queue',
        status: 'queued',
        queueMessageId: null,
        ceilingJson: '{}',
        replyToId: null,
      },
      rendered: 'The ferns are dry.',
      carried: { externalAuthor: false },
    });
    await inbox.idle();
    ranThere(room, old);
    expect(receipts.get(messageId)).toMatchObject({
      status: 'delivered',
      toSessionId: rooms.seat(room),
    });
    inbox.stop();
  });

  it('keeps a hand-off that waits on the seat while another turn moves it', async () => {
    const { room, old } = await leftBehind();
    let id: string | undefined;
    home.dials.onSent = async () => void (id ??= await handOff(room));
    rooms.say(room);
    await settleUntil(() => id !== undefined, 'the hand-off to wait');
    await rooms.service.handoffs.idle();
    expect(home.sent).toHaveLength(3);
    expect(home.sent[2]!.request.sessionId).toBe(rooms.seat(room));
    expect(rooms.seat(room)).not.toBe(old);
    expect(statusOf(id!)).toMatchObject({ reason: "it didn't say why. Ask in the room." });
  });
});

describe('a side turn that can’t run where the agent is', () => {
  it.each([
    {
      what: 'a Stop',
      end: (room: Room) => rooms.service.haltRoom(room.id, rooms.viewer),
    },
    {
      what: 'the agent leaving',
      end: async (room: Room) => rooms.service.removeMember(room.id, rooms.viewer, rooms.ana),
    },
    {
      what: 'the room closing',
      end: async (room: Room) =>
        void home.db.$client.prepare('update rooms set archived = 1 where id = ?').run(room.id),
    },
    {
      what: 'the seat getting another chat',
      end: async (room: Room) =>
        void rooms.store.rebindRoomSession(room.id, rooms.ana, 'chat-given-by-hand'),
    },
    { what: 'the agent going back', end: async () => void home.place(home.garage) },
  ])('runs nothing and moves nothing after $what while the seat was moving', async ({ end }) => {
    const { room } = await leftBehind();
    home.dials.onRead = async () => void (await end(room));
    await welcomeBack(room);
    await hops();
    expect(home.sent).toHaveLength(1);
    expect(home.moves()).toHaveLength(0);
  });

  it('tells a hand-off it was stopped after a Stop while the seat was moving', async () => {
    const { room } = await leftBehind();
    home.dials.onRead = () => rooms.service.haltRoom(room.id, rooms.viewer).then(() => undefined);
    const id = await handOff(room);
    await rooms.service.handoffs.idle();
    expect(home.sent).toHaveLength(1);
    expect(home.moves()).toHaveLength(0);
    expect(statusOf(id)).toMatchObject({ reason: 'somebody stopped it.' });
  });

  it('starts no run while the agent is still moving', async () => {
    const { room, old } = await leftBehind();
    home.beginMove(home.rented, home.garage);
    await welcomeBack(room);
    expect(home.db.$client.prepare('select status from turn_runs').all()).toHaveLength(1);
    expect(rooms.seat(room)).toBe(old);
  });

  it('ends a hand-off with no turn when the seat can’t be moved', async () => {
    const { room, old } = await leftBehind();
    vi.spyOn(rooms.places, 'prepareMove').mockRejectedValue(new Error('Not read.'));
    const id = await handOff(room);
    await rooms.service.handoffs.idle();
    expect(home.sent).toHaveLength(1);
    expect(rooms.seat(room)).toBe(old);
    expect(statusOf(id)).toMatchObject({ reason: "it couldn't take a turn there." });
  });

  it('ends a welcome back, with no run left waiting, while the computer is away', async () => {
    const { room } = await leftBehind();
    home.dials.present = false;
    await welcomeBack(room);
    home.dials.present = true;
    rooms.record.line.wake();
    await hops();
    expect(home.sent).toHaveLength(1);
    const runs = home.db.$client.prepare('select status from turn_runs order by rowid').all();
    expect(runs).toEqual([{ status: 'settled' }, { status: 'cancelled' }]);
  });

  it('tries a hand-off again once the agent has arrived', async () => {
    const { room } = await leftBehind();
    home.dials.present = false;
    const id = await handOff(room);
    await settleUntil(() => home.moves().length === 1, 'the seat to move');
    await hops();
    home.dials.present = true;
    await vi.waitFor(() => expect(home.sent).toHaveLength(2), { timeout: 5_000 });
    await rooms.service.handoffs.idle();
    expect(home.moves()).toHaveLength(1);
    expect(statusOf(id)).toMatchObject({ reason: "it didn't say why. Ask in the room." });
  });
});
