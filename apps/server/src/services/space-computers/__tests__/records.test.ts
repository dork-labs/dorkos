/**
 * @vitest-environment node
 *
 * How a computer record is made, found and closed (spec `space-computer-contract`
 * §8, W5), on the real store and the relay's real file of linked computers:
 * the record before the row, the join rule, the kind and `linkedBy` from the
 * spent code only, and the boot's repair through the same write.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { SPACE_COMPUTER_KINDS as DB_KINDS, spaceComputers, type Db } from '@dorkos/db';
import {
  ROLE_OF_LINK_CODE,
  SPACE_COMPUTER_KINDS,
  hostIdOfRef,
  hostRefOf,
  type LinkCodeTarget,
} from '@dorkos/shared/space-computers';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { LinkCodeBook, type RedeemedLinkCode } from '../../core/hub-relay/link-codes.js';
import {
  readLinkedComputers,
  relaySecretHash,
  setLinkedComputerHostId,
  storeLinkedComputer,
  type LinkComputerInput,
} from '../../core/hub-relay/computer-store.js';
import { SpaceComputerStore } from '../record-store.js';
import {
  ComputerLinkRefusedError,
  linkFromCode,
  linkedByOwner,
  recordForChannel,
  recordUnlinked,
  repairLinkedComputers,
} from '../records.js';

const PERSON: AuditActor = { accountId: 'acct_owner', kind: 'person', name: 'Ada' };
const AGENT: AuditActor = { accountId: 'acct_owner', kind: 'agent', name: 'Scout' };

let db: Db;
let store: SpaceComputerStore;
let home: string;

beforeEach(() => {
  db = createTestDb();
  store = new SpaceComputerStore(db);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-space-computers-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** A spent code, exactly as the code book makes one. */
function redeemed(target: LinkCodeTarget, mintedBy?: AuditActor): RedeemedLinkCode {
  const codes = new LinkCodeBook();
  const result = codes.consume(codes.mint(target, mintedBy).code);
  if (!result.ok) throw new Error('the code did not redeem');
  return result;
}

const key = () => randomBytes(32).toString('base64url');

/** A computer's row fields, as its signed request names them. */
function row(computerId: string, computerKey = key()): Omit<LinkComputerInput, 'role'> {
  return {
    computerId,
    secretHash: relaySecretHash(randomBytes(32).toString('base64url')),
    computerKey,
    computerName: `Box ${computerId}`,
    linkedVia: 'https',
  };
}

/** Link an agent computer as the link route does: the record, then its row. */
async function link(
  code: RedeemedLinkCode,
  fields: Omit<LinkComputerInput, 'role'>,
  onWrite?: () => void
) {
  return linkFromCode(store, code, {
    computerId: fields.computerId,
    computerKey: fields.computerKey,
    computerName: fields.computerName ?? fields.computerId,
    rows: readLinkedComputers(home),
    writeRow: async (hostId) => {
      onWrite?.();
      await storeLinkedComputer({ ...fields, role: 'agent-computer', hostId }, home);
    },
  });
}

/** The boot's repair over the real file. */
const repair = () =>
  repairLinkedComputers(store, {
    read: () => readLinkedComputers(home),
    writeHostId: (computerId, hostRef) => setLinkedComputerHostId(computerId, hostRef, home),
  });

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
        rows: [],
        writeRow: async () => {
          throw new Error('the hub serves at most 32 computers');
        },
      })
    ).rejects.toThrow('32');
    expect(store.all()).toEqual([]);
  });

  it('never makes a record for a Mac’s code', async () => {
    await expect(link(redeemed({ kind: 'chats' }), row('mac-1'))).rejects.toThrow('no record');
    expect(store.all()).toEqual([]);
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

describe('the boot’s repair', () => {
  it('gives an agent computer’s bare row a record, as `added` with no minter, and leaves a Mac', async () => {
    await storeLinkedComputer({ ...row('box-1'), role: 'agent-computer' }, home);
    await storeLinkedComputer({ ...row('mac-1'), role: 'computer' }, home);
    expect(await repair()).toEqual({ made: 1, unlinked: 0 });
    const [box, mac] = readLinkedComputers(home);
    const record = store.get(hostIdOfRef(box!.hostId!)!);
    expect(record).toMatchObject({ kind: 'added', linkedBy: null, channelComputerId: 'box-1' });
    expect(mac?.hostId).toBeUndefined();
    expect(await repair()).toEqual({ made: 0, unlinked: 0 });
  });

  it('never adopts a `hostId` that names no record or another computer’s', async () => {
    const theirs = await link(redeemed({ kind: 'added' }, PERSON), row('box-1'));
    await storeLinkedComputer(
      { ...row('box-2'), role: 'agent-computer', hostId: hostRefOf(theirs.id) },
      home
    );
    await storeLinkedComputer(
      { ...row('box-3'), role: 'agent-computer', hostId: hostRefOf('01JZZZZZZZZZZZZZZZZZZZZZZZ') },
      home
    );
    await repair();
    const rows = readLinkedComputers(home);
    const ids = rows.map((r) => hostIdOfRef(r.hostId!));
    expect(new Set(ids).size).toBe(3);
    for (const r of rows) expect(recordForChannel(store, rows, r.computerId)).not.toBeNull();
    // The two rows that shared an id each got their own; box-1's old record went unlinked.
    expect(store.get(theirs.id)?.unlinkedAt).not.toBeNull();
    expect(rows.every((r) => store.get(hostIdOfRef(r.hostId!)!)?.linkedBy === null)).toBe(true);
  });

  it('marks unlinked a record no row names, and never the home’s own', async () => {
    store.ensureOwn({ name: 'Home', installHostHash: null });
    const record = await link(redeemed({ kind: 'added' }), row('box-1'));
    fs.writeFileSync(path.join(home, 'hub-relay', 'computers.json'), '[]');
    expect(await repair()).toEqual({ made: 0, unlinked: 1 });
    expect(store.get(record.id)?.unlinkedAt).not.toBeNull();
    expect(store.all().find((r) => r.kind === 'own')?.unlinkedAt).toBeNull();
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
