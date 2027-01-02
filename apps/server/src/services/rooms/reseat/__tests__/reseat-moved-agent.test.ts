/**
 * A seat whose agent moved to another computer changes no account where it was
 * (spec `space-computer-contract` §9; step W20), by hand or on its own. Driven
 * through the real {@link RoomService}; only where the chat stands is scripted.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { postAs } from '../../__tests__/room-viewers.js';
import { setRoomSeatPlaces, type SeatPlace } from '../seat-places.js';
import { open } from './reseat-in-room.fixtures.js';
import { mover, OPTS, SEAT } from './seat-mover.fixture.js';

const ACCOUNTS = [{ id: 'claude4' }, { id: 'claude3' }];
const LINE = "ana can't switch accounts right now. Try again after its next answer.";

/** Where the seat's chat stands, read each time it is asked. */
function standing(read: () => SeatPlace) {
  setRoomSeatPlaces({
    placeOf: read,
    prepareMove: async () => {
      throw new Error('No seat follows its agent here.');
    },
  });
}
const room = (more: Partial<Parameters<typeof open>[0]> = {}) =>
  open({ accounts: ACCOUNTS, bound: true, turn: () => 'answer', ...more });
const byHand = (w: ReturnType<typeof open>) =>
  w.harness.service.reseatAgent(w.room.id, w.ana, w.harness.viewer, { accountId: 'claude3' });
const unmoved = (w: ReturnType<typeof open>) => {
  expect(w.harness.store.getRoomSession(w.room.id, w.ana)).toBe('old-seat');
  expect(w.activity).toEqual([]);
  expect(w.notices()).toEqual([]);
};

afterEach(() => setRoomSeatPlaces(null));

describe('a person’s move of a seat whose agent moved', () => {
  it.each<[string, () => SeatPlace]>([
    ['its chat stayed behind', () => 'left'],
    ['its agent is still moving', () => ({ wait: 'moving' })],
    [
      'that can’t be read',
      () => {
        throw new Error('The placement could not be read.');
      },
    ],
  ])('is refused with one plain line when %s', async (_what, read) => {
    const w = room();
    standing(read);
    await expect(byHand(w)).rejects.toMatchObject({ code: 'NOTHING_TO_MOVE', message: LINE });
    unmoved(w);
    const offered = await w.harness.service.reseatOptions(w.room.id, w.ana, w.harness.viewer);
    expect(offered.accounts).toEqual([]);
  });

  it('is refused when the agent moves while the move is being prepared', async () => {
    let release!: () => void;
    const w = room({ summaryGate: new Promise((resolve) => (release = resolve)) });
    let place: SeatPlace = 'takes_turns';
    standing(() => place);
    const moving = byHand(w);
    // The move now waits for the old chat's summary.
    await new Promise((resolve) => setTimeout(resolve, 0));
    place = 'left';
    release();
    await expect(moving).rejects.toMatchObject({ code: 'NOTHING_TO_MOVE', message: LINE });
    unmoved(w);
  });

  it('goes on as ever while the agent is where its chat is', async () => {
    const w = room();
    standing(() => 'takes_turns');
    expect(await byHand(w)).toEqual({ sessionId: 'moved-1' });
  });
});

describe('a move a seat makes on its own', () => {
  it('starts no new chat for an expired one once its agent moved', async () => {
    const w = room({ stranded: true });
    // The turn's own check passes; the agent leaves right after it.
    let asked = 0;
    standing(() => ((asked += 1) === 1 ? 'takes_turns' : 'left'));
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(asked).toBeGreaterThan(1);
    unmoved(w);
  });

  it.each([1, 2])('is not made when the agent moved by check %i', async (from) => {
    let asked = 0;
    const seat = { ...SEAT, agentMoved: () => (asked += 1) >= from };
    const { m, bound } = mover({ transcriptState: async () => 'missing' });
    expect(await m.beforeTurn(seat, 'entry-1', { hideAccounts: false })).toBeNull();
    asked = 0;
    expect(await m.afterLimit(seat, 'entry-2', OPTS)).toEqual({ kind: 'cannot-move' });
    expect(bound.size).toBe(0);
  });
});
