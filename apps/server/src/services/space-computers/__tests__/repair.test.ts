/**
 * @vitest-environment node
 *
 * The boot's repair of the computer records (spec `space-computer-contract`
 * §8, W5), on the real store and the relay's real file, older files included:
 * an agent computer's row with no valid record gets one through the link's own
 * write (`added`, the row's own role, no minter, a `repaired` event); any other
 * row is left as it is; a record no row names goes unlinked; one row that fails
 * stops nothing; and a file that does not parse changes nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ROLE_OF_LINK_CODE, hostIdOfRef, hostRefOf } from '@dorkos/shared/space-computers';
import {
  readLinkedComputers,
  setLinkedComputerHostId,
  storeLinkedComputer,
} from '../../core/hub-relay/computer-store.js';
import { SpaceComputerStore } from '../record-store.js';
import { recordForChannel } from '../records.js';
import { PERSON, key, link, redeemed, repair, row } from './record-fixtures.js';

let store: SpaceComputerStore;
let home: string;
const file = () => path.join(home, 'hub-relay', 'computers.json');

beforeEach(() => {
  store = new SpaceComputerStore(createTestDb());
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-space-computer-repair-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** Write the linked computers' file exactly as given. */
function writeFile(text: string): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), text);
}

/** A row as an older DorkOS wrote it, field by field. */
function literalRow(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    secretHash: 'h'.repeat(43),
    computerKey: key(),
    linkedAt: '2026-10-01T00:00:00.000Z',
    ...fields,
  };
}

describe('a row with no valid record', () => {
  it('gets a repaired record: `added`, the row’s own role, no minter', async () => {
    await storeLinkedComputer({ ...row('box-1'), role: 'agent-computer' }, home);
    expect(await repair(store, home)).toEqual({ made: 1, unlinked: 0, failed: 0, skipped: false });
    const [box] = readLinkedComputers(home);
    const record = store.get(hostIdOfRef(box!.hostId!)!)!;
    expect(record).toMatchObject({ kind: 'added', linkedBy: null, channelComputerId: 'box-1' });
    // Security's mapping row: `added` is an agent computer's kind, the row's own role. The
    // repair touches only agent-computer rows, so the guard that bites is the two lines below.
    expect(ROLE_OF_LINK_CODE[record.kind as 'added']).toBe(box!.role);
    expect(record.events.map((event) => event.code)).toEqual(['repaired']);
    expect(await repair(store, home)).toEqual({ made: 0, unlinked: 0, failed: 0, skipped: false });
  });

  it('never adopts a `hostId` that names no record or another computer’s', async () => {
    const theirs = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    await storeLinkedComputer(
      { ...row('box-2'), role: 'agent-computer', hostId: hostRefOf(theirs.id) },
      home
    );
    await storeLinkedComputer(
      { ...row('box-3'), role: 'agent-computer', hostId: hostRefOf('01JZZZZZZZZZZZZZZZZZZZZZZZ') },
      home
    );
    await repair(store, home);
    const rows = readLinkedComputers(home);
    expect(new Set(rows.map((r) => r.hostId)).size).toBe(3);
    for (const r of rows) expect(recordForChannel(store, rows, r.computerId)).not.toBeNull();
    expect(store.get(theirs.id)?.unlinkedAt).not.toBeNull();
    expect(rows.every((r) => store.get(hostIdOfRef(r.hostId!)!)?.linkedBy === null)).toBe(true);
  });
});

describe('files an older DorkOS wrote', () => {
  it('records only a W2 agent computer’s row, and leaves every other row as it was', async () => {
    const v1Mac = literalRow({ v: 1, computerId: 'mac-old', computerName: 'Old Mac' });
    const v2Mac = literalRow({
      v: 2,
      computerId: 'mac-new',
      role: 'computer',
      linkedVia: 'https',
    });
    const v2Box = literalRow({
      v: 2,
      computerId: 'box-w2',
      computerName: 'W2 box',
      role: 'agent-computer',
      linkedVia: 'https',
    });
    writeFile(JSON.stringify([v1Mac, v2Mac, v2Box]));
    expect(await repair(store, home)).toMatchObject({ made: 1, failed: 0, skipped: false });
    const rows = readLinkedComputers(home);
    expect(rows.map((r) => [r.computerId, r.role, r.hostId === undefined])).toEqual([
      ['mac-old', 'computer', true],
      ['mac-new', 'computer', true],
      ['box-w2', 'agent-computer', false],
    ]);
    expect(store.all()).toEqual([
      expect.objectContaining({ channelComputerId: 'box-w2', name: 'W2 box', kind: 'added' }),
    ]);
    // The file still parses, in the newest format.
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).every((r: { v: number }) => r.v === 2)).toBe(
      true
    );
  });
});

describe('a file that does not parse', () => {
  it.each([
    ['not JSON', () => '{'],
    [
      'a row with a field this build does not know',
      () =>
        JSON.stringify([
          literalRow({
            v: 2,
            computerId: 'box-1',
            role: 'agent-computer',
            linkedVia: 'https',
            hostId: hostRefOf('01JZZZZZZZZZZZZZZZZZZZZZZZ'),
            fromANewerBuild: true,
          }),
        ]),
    ],
  ])('changes no record when the file is %s', async (_label, text) => {
    store.ensureOwn({ name: 'Home', installHostHash: null });
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    writeFile(text());
    const before = store.all();
    expect(await repair(store, home)).toEqual({ made: 0, unlinked: 0, failed: 0, skipped: true });
    expect(store.all()).toEqual(before);
    expect(store.get(record.id)?.unlinkedAt).toBeNull();
  });
});

describe('closing and failing', () => {
  it('marks unlinked a record no row names, and never the home’s own', async () => {
    store.ensureOwn({ name: 'Home', installHostHash: null });
    const record = await link(store, home, redeemed({ kind: 'added' }), row('box-1'));
    writeFile('[]');
    expect(await repair(store, home)).toMatchObject({ made: 0, unlinked: 1 });
    expect(store.get(record.id)?.unlinkedAt).not.toBeNull();
    expect(store.all().find((r) => r.kind === 'own')?.unlinkedAt).toBeNull();
  });

  it('logs one row that fails and goes on, the unlinked pass included', async () => {
    const orphan = await link(store, home, redeemed({ kind: 'added' }), row('box-0'));
    writeFile('[]');
    await storeLinkedComputer({ ...row('box-1'), role: 'agent-computer' }, home);
    await storeLinkedComputer({ ...row('box-2'), role: 'agent-computer' }, home);
    const result = await repair(store, home, async (computerId, hostRef) => {
      if (computerId === 'box-1') throw new Error('the disk said no');
      return setLinkedComputerHostId(computerId, hostRef, home);
    });
    expect(result).toEqual({ made: 1, unlinked: 1, failed: 1, skipped: false });
    const rows = readLinkedComputers(home);
    expect(rows.find((r) => r.computerId === 'box-1')?.hostId).toBeUndefined();
    expect(recordForChannel(store, rows, 'box-2')).not.toBeNull();
    expect(store.get(orphan.id)?.unlinkedAt).not.toBeNull();
  });
});
