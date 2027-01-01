/**
 * @vitest-environment node
 *
 * An agent's seats in its rooms after it moved to another computer (spec
 * `space-computer-contract` §9; step W20): the next turn in each room starts
 * one new chat where the agent is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { settleUntil } from '../../../../services/rooms/__tests__/room-test-harness.js';
import { ANA, hops, movedRoomsHome } from './room-seat-moves.fixture.js';

let home: ReturnType<typeof movedRoomsHome>;
let rooms: ReturnType<typeof home.boot>;
type Room = ReturnType<typeof rooms.channel>;
beforeEach(() => {
  home = movedRoomsHome();
  rooms = home.boot();
});
afterEach(() => {
  rooms.record.worker.stop();
  home.close();
});

/** How many turns have started, here and elsewhere. */
const started = () => home.sent.length + rooms.computer.requests.length;
/** One answered message in a room. */
async function turn(room: Room, text?: string) {
  const before = started();
  rooms.say(room, text);
  await settleUntil(() => started() === before + 1, 'the turn to start');
  await settleUntil(() => rooms.runOf(room).status === 'settled', 'the turn to end');
  return rooms.seat(room);
}

describe('the seat of an agent that moved', () => {
  it('gets one new chat on every move, away, on and home, and keeps it after', async () => {
    const room = rooms.channel();
    const chats: string[] = [];
    for (const host of [home.garage, home.rented, null]) {
      home.place(host);
      chats.push(await turn(room), await turn(room));
      if (host) expect(home.hostOf(chats.at(-1)!)).toBe(hostRefOf(host));
    }
    const order = [...new Set(chats)];
    expect(chats.map((chat) => order.indexOf(chat) + 1)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(home.sent.map(({ request }) => request.sessionId)).toEqual(chats.slice(0, 4));
    expect(rooms.computer.requests.map((request) => request.sessionId)).toEqual(chats.slice(4));
    expect(rooms.lines(room)).not.toContain('agent_unavailable');
  });

  it('leaves the old chat known as the seat’s, and the move on record', async () => {
    const room = rooms.channel();
    home.place(home.garage);
    const old = await turn(room);
    home.place(home.rented);
    const next = await turn(room);
    expect(rooms.store.sessionLedger.seatMovedFrom(old)).toMatchObject({
      roomId: room.id,
      authorId: rooms.ana,
    });
    expect(home.moves()).toHaveLength(1);
    expect(home.moves()[0]).toMatchObject({
      actorKind: 'system',
      targetId: ANA.id,
      containerId: room.id,
      sessionId: next,
    });
    expect(JSON.parse(home.moves()[0]!.change!)).toContainEqual({
      field: 'chat',
      before: old,
      after: next,
    });
  });

  it('goes from a chat that ran on this home', async () => {
    const room = rooms.channel();
    const old = await turn(room);
    home.ranHere(old);
    home.place(home.garage);
    const next = await turn(room);
    expect(next).not.toBe(old);
    expect(home.sent.at(-1)!.request.sessionId).toBe(next);
  });

  it('moves in each of its rooms by itself, once', async () => {
    const [one, two] = [rooms.channel('One'), rooms.channel('Two')];
    home.place(home.garage);
    const old = [await turn(one), await turn(two)];
    home.place(home.rented);
    rooms.say(one);
    rooms.say(two);
    await settleUntil(() => started() === 4, 'both rooms answered');
    const next = [rooms.seat(one), rooms.seat(two)];
    expect(new Set([...old, ...next]).size).toBe(4);
    expect(home.sent.slice(2).map(({ request }) => request.sessionId)).toEqual(next);
    expect(home.moves()).toHaveLength(2);
  });

  it('takes a second message that lands while it moves into the same turn', async () => {
    const room = rooms.channel();
    home.place(home.garage);
    await turn(room);
    home.place(home.rented);
    let second: string | undefined;
    home.dials.onRead = async () => {
      second ??= rooms.say(room, '@ana and the docs?').id;
      await hops(5);
    };
    await turn(room, '@ana is it green?');
    await hops();
    expect(started()).toBe(2);
    expect(rooms.record.line.holdOf(rooms.runOf(room).id)?.pick).toBe(second);
    expect(home.moves()).toHaveLength(1);
  });

  it('is asked again soon when the agent moves as the turn leaves', async () => {
    const room = rooms.channel();
    home.place(home.garage);
    const old = await turn(room);
    home.dials.onLeaving = () => void home.place(home.rented);
    rooms.say(room);
    await vi.waitFor(() => expect(started()).toBe(2), { timeout: 4_000 });
    expect(rooms.seat(room)).not.toBe(old);
    expect(home.hostOf(rooms.seat(room))).toBe(hostRefOf(home.rented));
  });
});

describe('a turn that waits for where its agent is', () => {
  it.each([
    {
      what: 'its agent is being moved',
      wait: 'moving',
      begin: () => void home.beginMove(home.garage, home.rented),
    },
    {
      what: 'the agents are not read yet after a restart',
      wait: 'computer_not_ready',
      begin: () => {
        home.place(home.rented);
        home.dials.loaded = false;
      },
    },
  ])('starts nothing, and says nothing, while $what', async ({ wait, begin }) => {
    const room = rooms.channel();
    home.place(home.garage);
    const old = await turn(room);
    begin();
    rooms.say(room);
    await settleUntil(() => rooms.runOf(room).waitReason === wait, 'the turn to wait');
    await hops();
    expect(started()).toBe(1);
    expect([rooms.seat(room), rooms.runOf(room).status]).toEqual([old, 'queued']);
    // Not begun either: a later message can still join it.
    expect(rooms.record.line.holdOf(rooms.runOf(room).id)?.pick).toBeUndefined();
    expect(rooms.lines(room)).not.toContain('agent_unavailable');
  });
});
