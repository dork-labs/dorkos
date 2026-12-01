/**
 * @vitest-environment node
 *
 * How a computer record is made from a code, found and closed (spec
 * `space-computer-contract` §8, W5), on the real store and the relay's real
 * file of linked computers: the record before the row, one step at a time,
 * the join rule, and the kind, the cloud computer and `linkedBy` from the
 * spent code only. The boot's repair is `repair.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { SPACE_COMPUTER_KINDS as DB_KINDS, spaceComputers, type Db } from '@dorkos/db';
import { ROLE_OF_LINK_CODE, SPACE_COMPUTER_KINDS, hostRefOf } from '@dorkos/shared/space-computers';
import { readLinkedComputers, storeLinkedComputer } from '../../core/hub-relay/computer-store.js';
import { SpaceComputerStore } from '../record-store.js';
import {
  ComputerLinkRefusedError,
  inRecordQueue,
  linkFromCode,
  linkedByOwner,
  recordForChannel,
  recordUnlinked,
} from '../records.js';
import { AGENT, PERSON, key, link as linkIn, redeemed, row } from './record-fixtures.js';

let db: Db;
let store: SpaceComputerStore;
let home: string;

beforeEach(() => {
  db = createTestDb();
  store = new SpaceComputerStore(db);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-space-computers-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const link = (
  ...args: [Parameters<typeof linkIn>[2], Parameters<typeof linkIn>[3], (() => void)?]
) => linkIn(store, home, ...args);

describe('the kinds and the code table', () => {
  it('names the same kinds in the store and the shared shapes, and derives every role', () => {
    expect([...SPACE_COMPUTER_KINDS]).toEqual([...DB_KINDS]);
    expect(ROLE_OF_LINK_CODE).toEqual({
      chats: 'computer',
      added: 'agent-computer',
      'local-sealed': 'agent-computer',
      cloud: 'agent-computer',
    });
  });
});

describe('linking from a code', () => {
  it('writes the record before the row, and the row names it exactly', async () => {
    let seen: number | undefined;
    const record = await link(redeemed({ kind: 'added' }, PERSON), row('box-1'), () => {
      seen ??= store.all().length;
    });
    expect(seen).toBe(1);
    expect(record).toMatchObject({
      kind: 'added',
      channelComputerId: 'box-1',
      name: 'Box box-1',
      linkedBy: 'acct_owner',
      unlinkedAt: null,
    });
    expect(record.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(record.events.map((event) => event.code)).toEqual(['linked']);
    const [stored] = readLinkedComputers(home);
    expect(stored?.hostId).toBe(`dork:host:${record.id}`);
    expect(recordForChannel(store, readLinkedComputers(home), 'box-1')?.id).toBe(record.id);
  });

  it('takes `linkedBy` only from a person minter, and a cloud id only from a cloud code', async () => {
    const byAgent = await link(redeemed({ kind: 'added' }, AGENT), row('box-a'));
    const byNobody = await link(redeemed({ kind: 'local-sealed' }), row('box-b'));
    const cloud = await link(
      redeemed({ kind: 'cloud', cloudComputerId: 'cc_made_up' }, PERSON),
      row('box-c')
    );
    expect(byAgent.linkedBy).toBeNull();
    expect(byNobody).toMatchObject({ linkedBy: null, kind: 'local-sealed', cloudComputerId: null });
    expect(cloud).toMatchObject({ kind: 'cloud', cloudComputerId: 'cc_made_up' });
  });

  it('keeps the record on a relink as the same kind, and refuses another kind', async () => {
    const fields = row('box-1');
    const first = await link(redeemed({ kind: 'added' }, PERSON), fields);
    const again = await link(redeemed({ kind: 'added' }, PERSON), { ...fields, secretHash: key() });
    expect(again.id).toBe(first.id);
    expect(store.get(first.id)?.events.map((event) => event.code)).toEqual(['relinked', 'linked']);
    const before = readLinkedComputers(home);
    await expect(link(redeemed({ kind: 'local-sealed' }), fields)).rejects.toEqual(
      new ComputerLinkRefusedError('kind_changed')
    );
    expect(readLinkedComputers(home)).toEqual(before);
    expect(store.all()).toHaveLength(1);
  });

  it('takes `linkedBy` on a relink from the new code, null when its minter is not a person', async () => {
    // A clock that moves on each read, so a rewritten `linkedAt` would show.
    let tick = 0;
    store = new SpaceComputerStore(db, () => new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)));
    const fields = row('box-1');
    const relink = (mintedBy?: typeof PERSON) =>
      link(redeemed({ kind: 'added' }, mintedBy), { ...fields, secretHash: key() });
    const first = await link(redeemed({ kind: 'added' }, PERSON), fields);
    const byOther = await relink({ ...PERSON, accountId: 'acct_other', name: 'Bo' });
    expect(byOther).toMatchObject({ id: first.id, linkedBy: 'acct_other' });
    expect(store.get(first.id)).toMatchObject({ linkedBy: 'acct_other', linkedAt: first.linkedAt });
    expect(linkedByOwner(store.get(first.id)!, 'acct_owner')).toBe(false);
    for (const notPerson of [AGENT, undefined]) {
      await relink(PERSON);
      expect((await relink(notPerson)).linkedBy).toBeNull();
      expect(store.get(first.id)?.linkedBy).toBeNull();
    }
  });

  it('takes a relink back when its row fails to write: the first minter and events stand', async () => {
    const fields = row('box-1');
    const first = await link(redeemed({ kind: 'added' }, PERSON), fields);
    const before = store.get(first.id);
    await expect(
      linkFromCode(store, redeemed({ kind: 'added' }, AGENT), {
        computerId: fields.computerId,
        computerKey: fields.computerKey,
        computerName: 'Box',
        rows: () => ({ ok: true, rows: readLinkedComputers(home) }),
        writeRow: async () => {
          throw new Error('the disk is full');
        },
      })
    ).rejects.toThrow('the disk is full');
    expect(store.get(first.id)).toEqual(before);
    expect(linkedByOwner(store.get(first.id)!, 'acct_owner')).toBe(true);
  });

  it('writes no row when a relink cannot write the record', async () => {
    const fields = row('box-1');
    await link(redeemed({ kind: 'added' }, PERSON), fields);
    const rows = readLinkedComputers(home);
    // The records still read; only a write to them fails.
    db.$client.exec(
      "CREATE TRIGGER refuse_writes BEFORE UPDATE ON space_computers BEGIN SELECT RAISE(ABORT, 'the disk is full'); END"
    );
    await expect(
      link(redeemed({ kind: 'added' }, AGENT), { ...fields, secretHash: key() })
    ).rejects.toThrow('the disk is full');
    expect(readLinkedComputers(home)).toEqual(rows);
  });

  it('refuses a cloud relink that names another cloud computer', async () => {
    const fields = row('box-1');
    const first = await link(redeemed({ kind: 'cloud', cloudComputerId: 'cc_a' }), fields);
    await expect(
      link(redeemed({ kind: 'cloud', cloudComputerId: 'cc_b' }), fields)
    ).rejects.toEqual(new ComputerLinkRefusedError('kind_changed'));
    expect(store.all()).toEqual([
      expect.objectContaining({ id: first.id, cloudComputerId: 'cc_a' }),
    ]);
  });

  it('refuses, writing nothing, an id held under another key or by a Mac for its chats', async () => {
    await link(redeemed({ kind: 'added' }), row('box-1'));
    await expect(link(redeemed({ kind: 'added' }), row('box-1'))).rejects.toEqual(
      new ComputerLinkRefusedError('already_linked')
    );
    await storeLinkedComputer({ ...row('mac-1'), role: 'computer' }, home);
    await expect(link(redeemed({ kind: 'added' }), row('mac-1'))).rejects.toEqual(
      new ComputerLinkRefusedError('already_linked')
    );
    expect(store.all()).toHaveLength(1);
  });

  it('takes back a new record when its row fails to write', async () => {
    await expect(
      linkFromCode(store, redeemed({ kind: 'added' }), {
        computerId: 'box-1',
        computerKey: key(),
        computerName: 'Box',
        rows: () => ({ ok: true, rows: [] }),
        writeRow: async () => {
          throw new Error('the hub serves at most 32 computers');
        },
      })
    ).rejects.toThrow('32');
    expect(store.all()).toEqual([]);
  });

  it('refuses, writing nothing, while the linked computers’ file does not parse', async () => {
    fs.mkdirSync(path.join(home, 'hub-relay'), { recursive: true });
    fs.writeFileSync(path.join(home, 'hub-relay', 'computers.json'), '{');
    await expect(link(redeemed({ kind: 'added' }), row('box-1'))).rejects.toEqual(
      new ComputerLinkRefusedError('unreadable')
    );
    expect(store.all()).toEqual([]);
  });

  it('never makes a record for a Mac’s code', async () => {
    await expect(link(redeemed({ kind: 'chats' }), row('mac-1'))).rejects.toThrow('no record');
    expect(store.all()).toEqual([]);
  });
});

describe('two links at once', () => {
  it('lets one of two kinds through and refuses the other with nothing written', async () => {
    const fields = row('box-1');
    const results = await Promise.allSettled([
      link(redeemed({ kind: 'added' }), fields),
      link(redeemed({ kind: 'local-sealed' }), fields),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toEqual(new ComputerLinkRefusedError('kind_changed'));
    const records = store.all();
    expect(records).toHaveLength(1);
    expect(records[0]?.unlinkedAt).toBeNull();
    expect(recordForChannel(store, readLinkedComputers(home), 'box-1')?.id).toBe(records[0]?.id);
  });

  it('makes one record for two of the same kind, and the row names it', async () => {
    const fields = row('box-1');
    const [first, second] = await Promise.all([
      link(redeemed({ kind: 'added' }), fields),
      link(redeemed({ kind: 'added' }), { ...fields, secretHash: key() }),
    ]);
    expect(second.id).toBe(first.id);
    expect(store.all()).toHaveLength(1);
    expect(readLinkedComputers(home)[0]?.hostId).toBe(hostRefOf(first.id));
  });
});

describe('the queue', () => {
  it('refuses a step that queues another inside itself, rather than wait on itself', async () => {
    await expect(inRecordQueue(() => inRecordQueue(async () => 'inner'))).rejects.toThrow(
      'cannot queue another inside itself'
    );
    // And it goes on after.
    await expect(inRecordQueue(async () => 'next')).resolves.toBe('next');
  });
});

describe('the join rule', () => {
  it('counts no record for a duplicate, foreign, unlinked or own `hostId`', async () => {
    const one = await link(redeemed({ kind: 'added' }), row('box-1'));
    const two = await link(redeemed({ kind: 'added' }), row('box-2'));
    const rows = readLinkedComputers(home);
    const shared = rows.map((r) => ({ ...r, hostId: hostRefOf(one.id) }));
    expect(recordForChannel(store, shared, 'box-1')).toBeNull();
    const swapped = rows.map((r) =>
      r.computerId === 'box-2' ? { ...r, hostId: hostRefOf(one.id) } : { ...r, hostId: undefined }
    );
    expect(recordForChannel(store, swapped, 'box-2')).toBeNull();
    const own = store.ensureOwn({ name: 'Home', installHostHash: null });
    expect(
      recordForChannel(store, [{ ...rows[0]!, hostId: hostRefOf(own.id) }], 'box-1')
    ).toBeNull();
    store.markUnlinked(two.id);
    expect(recordForChannel(store, rows, 'box-2')).toBeNull();
    expect(recordForChannel(store, rows, 'box-1')?.id).toBe(one.id);
  });

  it('reads `linkedBy` as the owner’s only when the owner minted it', async () => {
    const byOwner = await link(redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const byNobody = await link(redeemed({ kind: 'added' }), row('box-2'));
    expect(linkedByOwner(byOwner, 'acct_owner')).toBe(true);
    expect(linkedByOwner(byOwner, 'acct_other')).toBe(false);
    expect(linkedByOwner(byOwner, null)).toBe(false);
    expect(linkedByOwner(byNobody, 'acct_owner')).toBe(false);
  });
});

describe('the relay’s row', () => {
  it('holds a record id only on an agent computer, exactly as `dork:host:` and a ULID', async () => {
    const ref = hostRefOf('01JZZZZZZZZZZZZZZZZZZZZZZZ');
    await expect(
      storeLinkedComputer({ ...row('mac-1'), role: 'computer', hostId: ref }, home)
    ).rejects.toThrow();
    await expect(
      storeLinkedComputer({ ...row('box-1'), role: 'agent-computer', hostId: 'dork:host:x' }, home)
    ).rejects.toThrow();
    expect(readLinkedComputers(home)).toEqual([]);
  });
});

describe('unlinking', () => {
  it('marks the record its row named, and keeps it', async () => {
    const record = await link(redeemed({ kind: 'added' }), row('box-1'));
    expect(recordUnlinked(store, 'box-2', hostRefOf(record.id))).toBe(false);
    expect(recordUnlinked(store, 'box-1', hostRefOf(record.id))).toBe(true);
    expect(store.get(record.id)).toMatchObject({ unlinkedAt: expect.any(String) });
    expect(store.get(record.id)?.events[0]?.code).toBe('unlinked');
    expect(db.select().from(spaceComputers).all()).toHaveLength(1);
  });
});
