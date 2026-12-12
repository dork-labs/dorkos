/**
 * G8b's parity rows on a Mac (spec `member-checks` V12, V27): per cell and door, today's eight
 * owner decisions give `g8b-answers.ts`, and `memberMay` for each of G8b's named actions gives the
 * same yes or no as today's owner answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { G10_EXTRA_CELLS, PARITY_CELLS } from './caller-matrix.js';
import { G8B_ANSWERS } from './g8b-answers.js';
import { G8B_ACTIONS, memberG8b, todayG8b } from './g8b-sites.js';
import { closeParityWorld, openParityWorld, type ParityWorld } from './posture.js';

let world: ParityWorld;
beforeAll(() => (world = openParityWorld()));
afterAll(() => closeParityWorld(world));

const ROWS = [...PARITY_CELLS, ...G10_EXTRA_CELLS].flatMap((cell) =>
  (['route', 'capability'] as const).map((door, at) => ({ cell, door, id: cell.id, at }))
);

describe('G8b, at each door', () => {
  it.each(ROWS)('today: $id, $door', async ({ cell, door, at }) => {
    // Purpose: fails if any G8b site, or the ladder before them, answers this cell off the literal.
    expect(await todayG8b(world, cell, door)).toEqual(G8B_ANSWERS[cell.id][at]);
  });

  it.each(ROWS)('memberMay: $id, $door', ({ cell, door, at }) => {
    // Purpose: fails if memberMay, for any of G8b's names, differs from today's answer: an act
    // name as `setLead` (the bare owner check, behind the write door), the rest as
    // `viewerIsOperator` (behind the read door).
    const want = G8B_ANSWERS[cell.id][at]!;
    const owner =
      'refuse' in want
        ? want
        : G8B_ACTIONS.map((name, i) => (i < 4 ? want.setLead === 'allow' : want.viewerIsOperator));
    expect(G8B_ACTIONS.slice(0, 4)).toEqual([
      'rooms.rename_system_room',
      'rooms.rename_direct_message',
      'rooms.seat_agents',
      'rooms.write_roster',
    ]);
    expect(memberG8b(world, cell, door)).toEqual(owner);
  });
});
