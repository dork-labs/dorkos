/**
 * The two sites that ask the session again before they answer (spec `member-checks` §9.2; Security
 * t2d, R2): `routes/browser-viewers.ts` `stillPerson` and `routes/local-browser.ts`'s fresh viewer
 * read test the account the second read proved, never the first's. A check that knows only the
 * first read's account stands for a re-read account that differs: the site must refuse.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setComputerOwner } from '../../../computer-owner/computer-owner.js';
import { wireComputerOwner } from '../../../../../startup/steps/computer-owner.js';
import { PARITY_CELLS } from './caller-matrix.js';
import { askG10, g10Routes, type G10Routes } from './g10-sites.js';
import { closeParityWorld, openParityWorld, type ParityWorld } from './posture.js';
import '../../../../../startup/__tests__/wire-person-gate.js';

const OWNER_AT_THE_DESK = PARITY_CELLS[0];
let world: ParityWorld;
let routes: G10Routes;

beforeAll(() => {
  world = openParityWorld();
  routes = g10Routes();
});
afterEach(() => wireComputerOwner());
afterAll(() => closeParityWorld(world));

/** A check whose owner is the first account object it is asked about, and nobody else. */
function ownerIsTheFirstRead() {
  let first: object | undefined;
  setComputerOwner({
    is: (user) => user !== undefined && (first ??= user) === user,
    accountId: () => null,
  });
}

describe('a site that reads the session again', () => {
  it.each([
    [
      'viewers.still_person',
      { code: 'owner_only', words: 'The browser view changed. Open it again.' },
    ],
    ['local_browser.viewer_fresh', { code: 'forbidden', words: 'Open the browser view again.' }],
  ] as const)('%s refuses when the second read is not the owner', async (site, refusal) => {
    // Purpose: fails if the site tests the first read's account after the session was read again.
    expect(await askG10(site, OWNER_AT_THE_DESK, world, routes)).toBe('allow');
    ownerIsTheFirstRead();
    expect(await askG10(site, OWNER_AT_THE_DESK, world, routes)).toEqual({
      status: 403,
      ...refusal,
    });
  });
});
