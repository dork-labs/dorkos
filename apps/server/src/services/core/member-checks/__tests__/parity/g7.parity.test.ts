/**
 * G7's parity rows on a Mac (spec `member-checks` V11, V27): for each of G7's seven decisions
 * and every cell of the caller matrix, today's check and `memberMay` each give the answer
 * `g7-answers.ts` writes down, over the real stores (config, auth, rooms, the relay's receipt
 * store) and the member directory boot wires. The receipts' two arguments are different values
 * (the owner's id today; the caller's own id or none after), so their rows compare what the
 * real store lets each cell read of three receipts: the owner's, another account's, ownerless.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { RelayCore, noopLogger, type RelayReceiptReadContext } from '@dorkos/relay';
import {
  capabilityContextOf,
  OTHER_ACCOUNT,
  OWNER_ACCOUNT,
  PARITY_CELLS,
  type ParityCell,
} from './caller-matrix.js';
import { answerOf, G7_SITE_NAMES, type ReceiptKind } from './g7-answers.js';
import { askSite, g7Registry, promiseSource, type SiteWorld } from './g7-sites.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

/** The three receipts, by whose they are, with made-up message ids. */
const RECEIPTS: Readonly<Record<ReceiptKind, readonly [string, string | null]>> = {
  owner: ['01ARZ3NDEKTSV4RRFFQ69G5FA1', OWNER_ACCOUNT],
  other: ['01ARZ3NDEKTSV4RRFFQ69G5FA2', OTHER_ACCOUNT],
  ownerless: ['01ARZ3NDEKTSV4RRFFQ69G5FA3', null],
};
const KINDS = Object.keys(RECEIPTS) as ReceiptKind[];

let world: ParityWorld;
let sites: SiteWorld;
let relayDir: string;
let db: Db;
let core: RelayCore;

beforeAll(() => {
  world = openParityWorld();
  relayDir = mkdtempSync(join(tmpdir(), 'member-parity-relay-'));
  db = createTestDb();
  core = new RelayCore({ db, dataDir: join(relayDir, 'relay'), logger: noopLogger });
  // The store behind `getDeliveryReceipt`, reached as the route test reaches it to seed rows.
  const store = (
    core as unknown as {
      database: { receipts: { create(id: string, subject: string, owner: string | null): void } };
    }
  ).database.receipts;
  for (const [id, owner] of Object.values(RECEIPTS)) store.create(id, 'relay.agent.parity', owner);
  const read = (context: RelayReceiptReadContext) => ({
    sees: KINDS.filter((kind) => core.getDeliveryReceipt(RECEIPTS[kind][0], context) !== null),
  });
  sites = { registry: g7Registry(), read };
});

afterAll(async () => {
  await core.close();
  db.$client.close();
  rmSync(relayDir, { recursive: true, force: true });
  closeParityWorld(world);
});

const ROWS = PARITY_CELLS.flatMap((cell) =>
  (['today', 'member'] as const).map((ask) => ({ ask, cell, id: cell.id }))
);

describe.each(G7_SITE_NAMES)('%s', (site) => {
  it.each(ROWS)('$ask: $id', async ({ ask, cell }) => {
    // Purpose: fails if today's check, or memberMay with the member the gate hands the site,
    // answers this cell differently from main's literal, in decision, code or words.
    enterPosture(world, cell);
    expect(await askSite(site, cell, ask, sites)).toEqual(answerOf(site, cell.id));
  });
});

describe('the in-person rule', () => {
  it('an unverified agent token is refused the source chat even where the request says owner', () => {
    // Purpose: fails if memberMay showed the source chat to a presented, unresolved agent
    // token whose request facts claim the owner in person (the architect's Q2 cell): the
    // directory makes the caller no member, as callerIsOwner refuses on the token.
    const cell = PARITY_CELLS.find((c) => c.id === 'agent-unresolved') as ParityCell;
    enterPosture(world, cell);
    const { request, ...context } = capabilityContextOf(cell, 'GET');
    const claimed = { ...context, request: { ...request, accountOwner: true } } as never;
    expect(promiseSource('today', sites.registry, claimed)).toBe('no-source');
    expect(promiseSource('member', sites.registry, claimed)).toBe('no-source');
  });
});
