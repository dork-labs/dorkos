/**
 * @vitest-environment node
 *
 * R1 (spec `space-computer-contract` §15.4, W5), through the real link route
 * handler: an agent computer that links gets a record with a home-minted
 * `dork:host` id and the channel id as a field, and its row names it. The kind
 * and `linkedBy` come from the code alone, never the body (a body that names
 * them is refused 400 and the code still redeems as its own kind); a relink
 * keeps the record and takes `linkedBy` from the new code; a relink with
 * another kind's code is refused 409; a Mac linked for its chats gets no
 * record. Real codes, real Ed25519 signatures, the relay's real file and a real
 * SQLite store. An agent caller's write to the record is refused in
 * `services/space-computers/__tests__/space-computer-doors.test.ts`.
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import { hostIdOfRef } from '@dorkos/shared/space-computers';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { LinkCodeTarget } from '@dorkos/shared/space-computers';
import { formatRelayLinkCode, type RelayLinkRequest } from '@dorkos/shared/session-relay-link';
import type { RelayLinkRequestV2 } from '@dorkos/shared/wire/link';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  forgetLinkedComputer,
  LinkCodeBook,
  readLinkedComputers,
  type HubLinkSigner,
} from '../../services/core/hub-relay/index.js';
import { pinnableKey } from '../../services/core/session-relay/channel.js';
import { signRelayLinkRequest } from '../../services/core/session-relay/link-signature.js';
import { settleFolderHome } from '../../services/core/session-relay/link/folder-home.js';
import { linkToHub } from '../../services/core/session-relay/relay-link.js';
import { recordUnlinked, SpaceComputerStore } from '../../services/space-computers/index.js';
import { createHubLinkRoutes, linkWithRecord } from '../hub-link.js';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { readLinkedComputersChecked } from '../../services/core/hub-relay/index.js';

const ORIGIN = 'https://hub.made-up.example';
const OWNER: AuditActor = { accountId: 'acct_owner', kind: 'person', name: 'Ada' };
const hubKey = generateKeyPairSync('ed25519').privateKey;
const signer: HubLinkSigner = {
  sign: (data) => sign(null, data, hubKey),
  publicKey: pinnableKey(hubKey),
};

let home: string;
let store: SpaceComputerStore;
let db: ReturnType<typeof createTestDb>;
let codes: LinkCodeBook;
let app: Hono<ApiEnv>;
let audited: AuditEvent[];
/** Pass the route's check before the code, to reach the file only once the code is spent. */
let skipReadableCheck: boolean;

beforeEach(() => {
  skipReadableCheck = false;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-link-record-'));
  db = createTestDb();
  store = new SpaceComputerStore(db);
  const log = new AuditLog(db);
  audited = [];
  log.observe((event) => audited.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  codes = new LinkCodeBook();
  app = new Hono<ApiEnv>();
  // The chain's body parser, as `http/request-body.ts` sets it.
  app.use(async (c, next) => {
    c.set('body', await c.req.json());
    await next();
  });
  app.route(
    '/',
    createHubLinkRoutes({
      isHub: () => true,
      servingOrigin: () => ORIGIN,
      signer: () => signer,
      owner: () => null,
      consume: (code) => codes.consume(code),
      link: linkWithRecord({ dorkHome: home, store: () => store }),
      readable: () => skipReadableCheck || readLinkedComputersChecked(home).ok,
    })
  );
});
afterEach(() => {
  resetAuditTrail();
  fs.rmSync(home, { recursive: true, force: true });
});

/** A computer's v2 link request, signed with its own key. */
function request(
  code: string,
  computerKey = generateKeyPairSync('ed25519').privateKey,
  computerId = 'box-1'
): RelayLinkRequestV2 {
  const fields: Omit<RelayLinkRequest, 'computerKey' | 'signature'> = {
    v: 1,
    code,
    computerId,
    secretHash: randomBytes(32).toString('base64url'),
    computerName: 'Garage box',
  };
  return signRelayLinkRequest<RelayLinkRequestV2>({ ...fields, v: 2 }, ORIGIN, computerKey);
}

const post = (body: unknown) =>
  app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const mint = (target: LinkCodeTarget, by: AuditActor | undefined = OWNER) =>
  codes.mint(target, by).code;

describe('R1: linking an agent computer makes its record', () => {
  it('gives it a home-minted dork:host id, the channel id as a field, and a row naming it', async () => {
    const res = await post(request(mint({ kind: 'added' })));
    expect(res.status).toBe(200);
    const [row] = readLinkedComputers(home);
    const id = hostIdOfRef(row!.hostId!)!;
    const ref = parseDorkReference(row!.hostId!, 'host');
    expect(ref).toMatchObject({ ok: true, value: { kind: 'host', id } });
    expect(store.get(id)).toMatchObject({
      id,
      kind: 'added',
      channelComputerId: 'box-1',
      name: 'Garage box',
      linkedBy: 'acct_owner',
      unlinkedAt: null,
    });
  });

  it('takes the kind and `linkedBy` from the code: an agent’s code names no minter', async () => {
    const res = await post(
      request(mint({ kind: 'local-sealed' }, { ...OWNER, kind: 'agent' }), undefined, 'box-2')
    );
    expect(res.status).toBe(200);
    const [record] = store.all();
    expect(record).toMatchObject({ kind: 'local-sealed', linkedBy: null });
  });

  it('keeps the record on a relink, and refuses a code of another kind with 409', async () => {
    const key = generateKeyPairSync('ed25519').privateKey;
    expect((await post(request(mint({ kind: 'added' }), key))).status).toBe(200);
    const first = store.all();
    expect((await post(request(mint({ kind: 'added' }), key))).status).toBe(200);
    expect(store.all().map((r) => r.id)).toEqual(first.map((r) => r.id));
    const rows = readLinkedComputers(home);
    const res = await post(request(mint({ kind: 'cloud', cloudComputerId: 'cc_1' }), key));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('already_linked');
    expect(readLinkedComputers(home)).toEqual(rows);
    expect(store.all()).toHaveLength(1);
  });

  it('takes `linkedBy` on a relink from the new code’s minter, null when not a person', async () => {
    const key = generateKeyPairSync('ed25519').privateKey;
    const relinkBy = async (by: AuditActor) => {
      expect((await post(request(mint({ kind: 'added' }, by), key))).status).toBe(200);
      return store.all();
    };
    const [first] = await relinkBy(OWNER);
    expect(first).toMatchObject({ linkedBy: 'acct_owner' });
    const byOther = await relinkBy({ accountId: 'acct_other', kind: 'person', name: 'Bo' });
    expect(byOther).toEqual([expect.objectContaining({ id: first!.id, linkedBy: 'acct_other' })]);
    const byAgent = await relinkBy({ ...OWNER, kind: 'agent' });
    expect(byAgent).toEqual([expect.objectContaining({ id: first!.id, linkedBy: null })]);
  });

  it.each([
    ['kind', 'cloud'],
    ['linkedBy', 'acct_intruder'],
    ['hostId', 'dork:host:01JZZZZZZZZZZZZZZZZZZZZZZZ'],
    ['role', 'computer'],
  ])(
    'refuses a body that also names `%s` with 400, and the code then redeems as its own kind',
    async (field, value) => {
      const body = request(mint({ kind: 'local-sealed' }, { ...OWNER, kind: 'agent' }));
      const res = await post({ ...body, [field]: value });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('invalid_request');
      expect(readLinkedComputers(home)).toEqual([]);
      expect(store.all()).toEqual([]);
      expect((await post(body)).status).toBe(200);
      expect(store.all()).toEqual([
        expect.objectContaining({ kind: 'local-sealed', linkedBy: null, cloudComputerId: null }),
      ]);
      expect(readLinkedComputers(home)[0]).toMatchObject({
        role: 'agent-computer',
        hostId: `dork:host:${store.all()[0]!.id}`,
      });
    }
  );

  it('answers 500, writing no row, when the records cannot be written', async () => {
    db.$client.close();
    const res = await post(request(mint({ kind: 'added' })));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { code: string }).code).toBe('internal_error');
    expect(readLinkedComputers(home)).toEqual([]);
  });

  it('gives a Mac linked for its chats no record, and its row no hostId', async () => {
    expect((await post(request(mint({ kind: 'chats' })))).status).toBe(200);
    expect(readLinkedComputers(home)[0]).toMatchObject({ role: 'computer' });
    expect(readLinkedComputers(home)[0]?.hostId).toBeUndefined();
    expect(store.all()).toEqual([]);
  });
});

describe('a computer that refuses the hub’s answer', () => {
  it('leaves one row the owner can remove, and links from a new data folder', async () => {
    const link = (dorkHome: string) =>
      linkToHub(
        {
          linkCode: formatRelayLinkCode(mint({ kind: 'added' }), ORIGIN),
          computerName: 'Garage box',
          role: 'agent-computer',
        },
        {
          dorkHome,
          fetch: async (_url, init) => app.request('/', init),
          cloudIdentity: async () => ({ linked: false }),
          lookup: async () => [{ address: '203.0.113.10' }],
        }
      );
    const used = path.join(home, 'used');
    settleFolderHome(used, pinnableKey(generateKeyPairSync('ed25519').privateKey));
    expect(await link(used)).toEqual({ ok: false, reason: 'folder-has-home-code-spent' });
    const [left] = readLinkedComputers(home);
    expect(left).toMatchObject({ computerName: 'Garage box' });

    expect(await link(path.join(home, 'new'))).toMatchObject({ ok: true });
    expect(readLinkedComputers(home)).toHaveLength(2);
    expect(await forgetLinkedComputer(left!.computerId, home)).toBe(true);
    recordUnlinked(store, left!.computerId, left!.hostId);
    expect(readLinkedComputers(home)).toEqual([
      expect.not.objectContaining({ computerId: left!.computerId }),
    ]);
    expect(store.all().filter((record) => record.unlinkedAt === null)).toHaveLength(1);
  });
});

describe('a linked computers’ file that does not parse', () => {
  const file = () => path.join(home, 'hub-relay', 'computers.json');
  const breakFile = () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), '{');
  };
  const detail = async (res: Response) => ((await res.json()) as { detail: string }).detail;

  it.each([
    ['a Mac', { kind: 'chats' }],
    ['an agent computer', { kind: 'added' }],
  ] as const)('refuses %s before its code is spent, writing nothing', async (_label, target) => {
    breakFile();
    const body = request(mint(target));
    const res = await post(body);
    expect(res.status).toBe(503);
    expect(await detail(res)).toBe(
      'This hub can’t read its linked computers right now. Your code still works.'
    );
    expect(fs.readFileSync(file(), 'utf8')).toBe('{');
    expect(store.all()).toEqual([]);
    // The code still works once the file reads again.
    fs.writeFileSync(file(), '[]');
    expect((await post(body)).status).toBe(200);
  });

  it.each([
    ['a Mac', { kind: 'chats' }],
    ['an agent computer', { kind: 'added' }],
  ] as const)(
    'refuses %s found only after the code is spent, saying so, and never writes over it',
    async (_label, target) => {
      breakFile();
      skipReadableCheck = true;
      const res = await post(request(mint(target)));
      expect(res.status).toBe(503);
      expect(await detail(res)).toBe(
        'This hub can’t read its linked computers. That code is used; make a new one.'
      );
      expect(fs.readFileSync(file(), 'utf8')).toBe('{');
      expect(store.all()).toEqual([]);
      expect(audited.filter((event) => event.action === 'hub.relay.computer.link')).toEqual([
        expect.objectContaining({ outcome: 'refused', error: 'unreadable' }),
      ]);
    }
  );
});
