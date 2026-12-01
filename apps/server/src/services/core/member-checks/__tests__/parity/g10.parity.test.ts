/**
 * G10's parity rows on a Mac (spec `member-checks` V14, V18, V19, V27): for each of the local
 * browser's thirteen owner checks and every cell of the caller matrix with G10's extra cells, the
 * real route gives the answer `g10-answers.ts` writes down, over the real stores (config, auth
 * with real sign-ins, rooms) and the member directory boot wires. G10's move keeps every row.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { G10_EXTRA_CELLS, PARITY_CELLS } from './caller-matrix.js';
import { g10AnswerOf, G10_SITE_NAMES } from './g10-answers.js';
import { askG10, g10Routes, type G10Routes } from './g10-sites.js';
import { closeParityWorld, openParityWorld, type ParityWorld } from './posture.js';
import '../../../../../startup/__tests__/wire-person-gate.js';

let world: ParityWorld;
let routes: G10Routes;

beforeAll(() => {
  world = openParityWorld();
  routes = g10Routes();
});

afterAll(() => closeParityWorld(world));

const ROWS = [...PARITY_CELLS, ...G10_EXTRA_CELLS].map((cell) => ({ cell, id: cell.id }));

describe.each(G10_SITE_NAMES)('%s', (site) => {
  it.each(ROWS)('$id', async ({ cell }) => {
    // Purpose: fails if the route answers this cell differently from main's literal, in
    // allowing or in status, code or words, including where a check of the stack before it
    // answers first.
    expect(await askG10(site, cell, world, routes)).toEqual(g10AnswerOf(site, cell.id));
  });
});
