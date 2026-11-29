/**
 * G7's parity rows for the delivery receipts' owner scope (spec `member-checks` V11, V27;
 * `routes/relay-delivery-receipts.ts:125`, compared in the relay's receipt store). The old
 * and new arguments are different values (the owner's id today; the caller's own id, or
 * none, once the site asks `relay.see_all_receipts`), so the rows compare what the real
 * store lets each cell read: one receipt of the owner's, one of another account's and one
 * with no owner. For every cell, the set under today's argument is the one `g7-answers.ts`
 * writes down, and so is the set under the new one.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { RelayCore, noopLogger, type RelayReceiptReadContext } from '@dorkos/relay';
import { OTHER_ACCOUNT, OWNER_ACCOUNT, PARITY_CELLS } from './caller-matrix.js';
import {
  MEMBER_MAY_EXCEPTIONS,
  memberMayAnswer,
  RELAY_SEE_ALL_RECEIPTS,
  type ReceiptKind,
  type ReceiptsSeen,
} from './g7-answers.js';
import { receiptsMember, receiptsToday } from './g7-sites.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

/** The three receipts, by whose they are, with their made-up message ids. */
const RECEIPTS: Readonly<Record<ReceiptKind, { id: string; owner: string | null }>> = {
  owner: { id: '01ARZ3NDEKTSV4RRFFQ69G5FA1', owner: OWNER_ACCOUNT },
  other: { id: '01ARZ3NDEKTSV4RRFFQ69G5FA2', owner: OTHER_ACCOUNT },
  ownerless: { id: '01ARZ3NDEKTSV4RRFFQ69G5FA3', owner: null },
};
const KINDS = Object.keys(RECEIPTS) as ReceiptKind[];

let world: ParityWorld;
let relayDir: string;
let db: Db;
let core: RelayCore;

beforeAll(() => {
  world = openParityWorld();
  relayDir = mkdtempSync(join(tmpdir(), 'member-parity-relay-'));
  db = createTestDb();
  core = new RelayCore({ db, dataDir: join(relayDir, 'relay'), logger: noopLogger });
  // The store behind `getDeliveryReceipt`, as the route test reaches it to seed rows.
  const store = (
    core as unknown as {
      database: { receipts: { create(id: string, subject: string, owner: string | null): void } };
    }
  ).database.receipts;
  for (const kind of KINDS) {
    store.create(RECEIPTS[kind].id, 'relay.agent.parity-receipts', RECEIPTS[kind].owner);
  }
});

afterAll(async () => {
  await core.close();
  db.$client.close();
  rmSync(relayDir, { recursive: true, force: true });
  closeParityWorld(world);
});

/** The receipts the store lets one read context see. */
function seen(context: RelayReceiptReadContext): ReceiptsSeen {
  return {
    sees: KINDS.filter((kind) => core.getDeliveryReceipt(RECEIPTS[kind].id, context) !== null),
  };
}

describe('relay.see_all_receipts', () => {
  it('the store holds all three receipts, readable with login off', () => {
    // Purpose: fails if the seeded receipts are missing, so every row below would compare
    // empty sets and prove nothing.
    expect(seen({ loginEnabled: false })).toEqual({ sees: ['owner', 'other', 'ownerless'] });
  });

  it.each(MEMBER_MAY_EXCEPTIONS)('the named exception is today’s row: $cell', (exception) => {
    // Purpose: fails if a named exception records a "today" that is not the site's own
    // literal row, or names a memberMay answer that is not a real difference.
    expect(exception.site).toBe('relay.see_all_receipts');
    expect(exception.today).toEqual(RELAY_SEE_ALL_RECEIPTS[exception.cell]);
    expect(exception.memberMay).not.toEqual(exception.today);
  });

  it.each(PARITY_CELLS)('today: $id', (cell) => {
    // Purpose: fails if the receipts this cell can read under today's install-owner
    // argument differ from main's.
    enterPosture(world, cell);
    expect(receiptsToday(cell, seen)).toEqual(RELAY_SEE_ALL_RECEIPTS[cell.id]);
  });

  it.each(PARITY_CELLS)('memberMay: $id', (cell) => {
    // Purpose: fails if passing the caller's own id only where memberMay allows
    // relay.see_all_receipts lets this cell read a different set of receipts than today.
    enterPosture(world, cell);
    expect(receiptsMember(cell, seen)).toEqual(
      memberMayAnswer('relay.see_all_receipts', RELAY_SEE_ALL_RECEIPTS, cell.id)
    );
  });
});
