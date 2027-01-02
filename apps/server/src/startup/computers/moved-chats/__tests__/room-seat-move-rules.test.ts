/**
 * @vitest-environment node
 *
 * What a room seat's new chat keeps when its agent moved to another computer
 * (spec `space-computer-contract` §9; step W20), and when the seat does not
 * move at all: one write, or none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNoLooserThan, levelOfMode } from '@dorkos/shared/permission-semantics';
import { settleUntil, viewerOf } from '../../../../services/rooms/__tests__/room-test-harness.js';
import { setContinuationHoldDb } from '../../../../services/core/turn-power/continuation-hold.js';
import { chatHoldsOutsideText } from '../../../../services/core/turn-power/chat-outside-words.js';
import { noteRoomTurnWords } from '../../../../services/core/turn-power/outside-words.js';
import { markRunningTurnOutsider } from '../../../../services/core/turn-power/turn-levels.js';
import { runCarriesOutsiderMark } from '../../../../services/runs/turn-levels/run-marks.js';
import { onSeatFollowed } from '../../../../services/rooms/reseat/seat-followers.js';
import { withChatMark } from '../../remote-chat-marks.js';
import { boundAtHome, remoteRunInputsOf } from '../../remote-run-inputs.js';
import { ANA, RUNTIMES, hops, modeAt, movedRoomsHome } from './room-seat-moves.fixture.js';

let home: ReturnType<typeof movedRoomsHome>;
let rooms: ReturnType<typeof home.boot>;
type Room = ReturnType<typeof rooms.channel>;
beforeEach(() => {
  home = movedRoomsHome();
  rooms = home.boot();
});
afterEach(() => {
  vi.restoreAllMocks();
  rooms.record.worker.stop();
  home.close();
});

/** A room whose seat's chat ran on the garage computer, after the agent moved on. */
async function leftBehind(set?: Parameters<typeof home.change>[1], runtime = 'claude-code') {
  home.dials.runtime = runtime;
  const room = rooms.channel();
  home.place(home.garage);
  rooms.say(room);
  await settleUntil(() => rooms.runOf(room)?.status === 'settled', 'the first turn to end');
  const old = rooms.seat(room);
  if (set) home.change(old, set);
  home.place(home.rented);
  return { room, old };
}
/** The next turn in the room, and its new chat's row. */
async function nextTurn(room: Room) {
  rooms.say(room);
  await settleUntil(() => home.sent.length === 2, 'the turn to start');
  return home.row(rooms.seat(room))!;
}
const modes = (runtime: string) => RUNTIMES[runtime]!.permissionModes;

describe('the level of a seat’s new chat', () => {
  it.each(Object.keys(RUNTIMES))('stays where a person set it, on %s', async (runtime) => {
    const ask = modeAt(runtime, 'ask');
    const { room } = await leftBehind(
      { permissionMode: ask, permissionModeByPerson: true },
      runtime
    );
    expect(await nextTurn(room)).toMatchObject({
      permissionMode: ask,
      permissionModeByPerson: true,
    });
  });

  it('follows an agent that is stricter now, and keeps the rest of the chat’s choices', async () => {
    const { room } = await leftBehind({
      permissionMode: modeAt('claude-code', 'autonomy'),
      model: 'a-model',
      effort: 'high',
      fastMode: true,
    });
    home.dials.stop = () => 'ask';
    expect(await nextTurn(room)).toMatchObject({
      permissionMode: modeAt('claude-code', 'ask'),
      permissionModeByPerson: null,
      model: 'a-model',
      effort: 'high',
      fastMode: true,
      agentPath: ANA.home,
    });
  });

  it('is the agent’s own when nobody set one', async () => {
    const { room } = await leftBehind();
    expect((await nextTurn(room)).permissionMode).toBe(modeAt('claude-code', 'autonomy'));
  });

  it('is one the agent’s new runtime has, no looser than the old chat’s', async () => {
    const ask = modeAt('claude-code', 'ask');
    const { room } = await leftBehind({
      permissionMode: ask,
      permissionModeByPerson: true,
      model: 'a-model',
    });
    home.dials.runtime = 'codex';
    const next = await nextTurn(room);
    const level = levelOfMode(modes('codex'), next.permissionMode);
    expect(level && isNoLooserThan(levelOfMode(modes('claude-code'), ask)!, level)).toBe(true);
    expect(next).toMatchObject({ permissionModeByPerson: true, model: null });
  });

  it.each([
    { what: 'the old chat’s mode', set: { permissionMode: 'a-mode-nobody-declares' } },
    { what: 'the old chat’s row', gone: true },
    { what: 'the agent’s level', level: true },
  ])('is the strictest, and nothing raises it, when $what can’t be read', async (broken) => {
    const { room, old } = await leftBehind(broken.set);
    if (broken.gone) {
      home.db.$client.prepare('delete from session_metadata where session_id = ?').run(old);
    }
    if (broken.level) {
      home.dials.stop = () => {
        throw new Error('The level could not be read.');
      };
    }
    expect(await nextTurn(room)).toMatchObject({
      permissionMode: modeAt('claude-code', 'ask'),
      permissionModeByPerson: true,
    });
  });

  it('is the one a person sets while the seat is moving', async () => {
    const { room, old } = await leftBehind();
    const ask = modeAt('claude-code', 'ask');
    home.dials.onRead = async () => {
      home.change(old, { permissionMode: ask, permissionModeByPerson: true });
    };
    expect(await nextTurn(room)).toMatchObject({
      permissionMode: ask,
      permissionModeByPerson: true,
    });
  });
});

describe('what a seat’s new chat is marked with', () => {
  it.each([
    { what: 'read outside words', mark: (old: string) => markRunningTurnOutsider(old, ANA.home) },
    { what: 'answered outside words', mark: (old: string) => noteRoomTurnWords(old, true) },
    {
      what: 'has marks that can’t be read',
      mark: (old: string) => home.change(old, { lastTurnTeammates: 'not a list' }),
    },
  ])('is an outside mark when the old one $what', async ({ mark }) => {
    const { room, old } = await leftBehind();
    mark(old);
    let atStart: unknown;
    home.dials.onLeaving = () => (atStart = chatHoldsOutsideText(rooms.seat(room)));
    await nextTurn(room);
    expect(atStart).toBe(true);
  });

  it('is nothing when the old one had none', async () => {
    const { room } = await leftBehind();
    expect(await nextTurn(room)).toMatchObject({ lastTurnHeld: null });
    expect(chatHoldsOutsideText(rooms.seat(room))).toBe(false);
  });

  it('leaves the old chat’s sender record behind, and is held for it', async () => {
    const { room } = await leftBehind({ bridgedSender: 'carried' });
    expect(await nextTurn(room)).toMatchObject({ lastTurnHeld: true, bridgedSender: null });
  });

  it('is an outside author’s mark for a guest’s message', async () => {
    const { room } = await leftBehind();
    const guest = rooms.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'tg-made-up',
      platformUserId: '1',
      displayName: 'Guest',
    });
    rooms.store.addMember({
      roomId: room.id,
      authorId: guest.id,
      responseMode: 'always',
      joinedAt: new Date().toISOString(),
    });
    rooms.service.post(room.id, viewerOf(rooms.service, guest.id), {
      authorId: guest.id,
      text: '@ana is the build green?',
    });
    await settleUntil(() => home.sent.length === 2, 'the turn to start');
    const { request, run } = home.sent[1]!;
    expect(request).toMatchObject({
      sessionId: rooms.seat(room),
      origin: { kind: 'room', externalAuthor: true },
    });
    expect(runCarriesOutsiderMark(rooms.record.store, run.id)).toBe(true);
    // What the other computer's rules for the turn are signed from.
    const sent = withChatMark(request, remoteRunInputsOf(boundAtHome(request), 'box-rented'));
    expect(sent.marks).toMatchObject({ outsider: true });
  });
});

it('a seat that moved takes its turn when something waiting on it can’t follow', async () => {
  const { room, old } = await leftBehind();
  const followed = vi.fn();
  onSeatFollowed(rooms.store, () => {
    throw new Error('The database could not be read.');
  });
  onSeatFollowed(rooms.store, followed);
  await nextTurn(room);
  expect(home.sent[1]!.request.sessionId).toBe(rooms.seat(room));
  expect(followed).toHaveBeenCalledWith(expect.objectContaining({ fromSessionId: old }));
  expect(rooms.lines(room)).not.toContain('agent_unavailable');
});

describe('a seat that can’t be moved', () => {
  const abortOn = (what: string) =>
    home.db.$client.exec(
      `create trigger no_write before ${what} begin select raise(abort, 'no'); end`
    );
  it.each([
    {
      what: 'where its chat is can’t be read',
      break: () =>
        void vi.spyOn(rooms.places, 'placeOf').mockImplementation(() => {
          throw new Error('The placement could not be read.');
        }),
    },
    {
      what: 'the old chat’s records can’t be read',
      break: () => setContinuationHoldDb(new Proxy({}, {}) as never),
    },
    {
      what: 'the audit row can’t be saved',
      break: () => abortOn('insert on audit_events'),
    },
    {
      what: 'the seat can’t be saved',
      break: () => abortOn('update on room_sessions'),
    },
    {
      what: 'the waiting run does not move with it',
      break: () => void vi.spyOn(rooms.record.line, 'moveToChat').mockReturnValue(false),
    },
  ])('starts nothing and says so once when $what', async ({ break: breakIt }) => {
    const { room, old } = await leftBehind();
    const rows = () =>
      home.db.$client.prepare('select count(*) as n from session_metadata').get() as { n: number };
    const before = rows().n;
    breakIt();
    rooms.say(room);
    await settleUntil(() => rooms.runOf(room).status === 'cancelled', 'the run to end');
    rooms.record.line.wake();
    await hops();
    expect(home.sent).toHaveLength(1);
    expect(rooms.computer.requests).toHaveLength(0);
    expect(rooms.lines(room).filter((line) => line !== 'agent_declined')).toEqual([
      'agent_unavailable',
    ]);
    expect([rooms.seat(room), rows().n, home.moves().length]).toEqual([old, before, 0]);
    expect(rooms.store.sessionLedger.seatMovedFrom(old)).toBeUndefined();
    expect(rooms.runOf(room).sessionId).toBe(old);
  });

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
      // Saved by another part of the server, which has not ended the run yet.
      what: 'the room closing',
      end: async (room: Room) =>
        void home.db.$client.prepare('update rooms set archived = 1 where id = ?').run(room.id),
    },
  ])('stays where it is after $what while it was moving', async ({ end }) => {
    const { room } = await leftBehind();
    home.dials.onRead = async () => void (await end(room));
    rooms.say(room);
    await settleUntil(() => rooms.runOf(room).status === 'cancelled', 'the run to end');
    await hops();
    expect(home.sent).toHaveLength(1);
    expect(home.moves()).toHaveLength(0);
    expect(rooms.lines(room)).not.toContain('agent_unavailable');
  });

  it('keeps the chat it was given by someone else while it was moving', async () => {
    const { room } = await leftBehind();
    home.dials.onRead = async () =>
      void rooms.store.rebindRoomSession(room.id, rooms.ana, 'chat-given-by-hand');
    rooms.say(room);
    await settleUntil(() => rooms.runOf(room).waitReason === 'moving', 'the turn to wait');
    rooms.record.line.wake();
    await settleUntil(() => home.sent.length === 2, 'the turn to start');
    expect(home.sent[1]!.request.sessionId).toBe('chat-given-by-hand');
    expect(home.moves()).toHaveLength(0);
  });
});

describe('a restart around a seat’s move', () => {
  it.each(['before', 'after'])(
    '%s the write, the turn starts once in one new chat',
    async (side) => {
      const { room, old } = await leftBehind();
      rooms.record.worker.stop();
      rooms.say(room);
      if (side === 'after') {
        const { line } = rooms.record;
        const seat = { roomId: room.id, authorId: rooms.ana, sessionId: old, agentId: ANA.id };
        const move = await rooms.places.prepareMove(seat);
        move((chat) => void line.moveToChat(rooms.runOf(room).id, chat));
      }
      const saved = rooms.seat(room);
      rooms = home.boot();
      // The collector's own timer went with the last boot, so the worker's next look starts it.
      await vi.waitFor(() => expect(home.sent).toHaveLength(2), { timeout: 5_000 });
      await hops();
      expect(home.sent).toHaveLength(2);
      expect(home.moves()).toHaveLength(1);
      expect(home.sent[1]!.request.sessionId).toBe(rooms.seat(room));
      expect(rooms.seat(room) === saved).toBe(side === 'after');
      expect(rooms.seat(room)).not.toBe(old);
    }
  );
});
