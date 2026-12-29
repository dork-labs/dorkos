/**
 * The `person-at-this-computer` bar (DOR-4978, Security's conditions 1-4): `requirePersonAtThisComputer`
 * on the real inbound request, answered in the capability's own two whole sentences. Settings →
 * Backups' list and Remove answer every caller on their REST paths and on
 * `POST /api/capabilities/{id}/invoke` with the same status, code and sentence, and each answer
 * equals the Move hand route's, which still runs the same function. Below the mount a call with no genuine pass is refused, and so is
 * a look-alike, a JSON copy or another bar's pass.
 *
 * Real auth over a test database, no mocks: an owner is a row in it. The `/api` chain is not in
 * front here, so the bar is what answers; another site's page is refused by that chain
 * (`config-backups.test.ts`).
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import {
  accountOwnerPassed,
  personAtThisComputerPassed,
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  listBackupsCapability,
  moveBackupCapability,
  removeBackupCapability,
} from '../../services/core/config/backups/backup-capabilities.js';
import { env } from '../../env.js';
import { installBackupActions } from '../config-backups.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const OWNER_ID = 'user-owner';
const ID = 'config.list_backups';
const PERSON_ONLY = {
  status: 403,
  code: 'person_only',
  detail: 'Only you can do this, from DorkOS.',
};
const NOT_HERE = {
  status: 403,
  code: 'operator_only',
  detail: 'Do this on the computer DorkOS runs on.',
};

const capabilities = [listBackupsCapability, removeBackupCapability, moveBackupCapability];
const registry = composeRegistry([{ name: 'config', capabilities }], { logger: noopLogger });

let home: string;
let db: ReturnType<typeof createTestDb>;
let user: RequestUser | undefined;
const mutable = env as { DORKOS_SERVER_ROLE?: string; DORKOS_ALLOW_INSECURE_BIND?: boolean };
const roleBefore = mutable.DORKOS_SERVER_ROLE;
const bindBefore = mutable.DORKOS_ALLOW_INSECURE_BIND;

/** Make an owner exist, or not: a row in the auth database. */
function ownerExists(exists: boolean): void {
  db.delete(userTable).run();
  if (!exists) return;
  const now = new Date();
  db.insert(userTable)
    .values({
      id: OWNER_ID,
      name: 'Owner',
      email: 'owner@made-up.test',
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-person-here-bar-')));
  fs.mkdirSync(path.join(home, 'backups'));
  initConfigManager(home);
  db = createTestDb();
  initAuth(db, home);
  installBackupActions();
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv('DORK_HOME', home);
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
});
afterEach(() => {
  vi.unstubAllEnvs();
  mutable.DORKOS_SERVER_ROLE = roleBefore;
  mutable.DORKOS_ALLOW_INSECURE_BIND = bindBefore;
});

/** The mount and `/invoke`, with no chain in front. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route('/', createCapabilityHttpRoutes({ registry: () => registry, capabilities }));
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return router;
}

/** How a request reaches the server: its headers, its TCP peer and the listener it came through. */
interface Caller {
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly ingress?: 'managed' | 'own-tunnel';
}

/** One request, as the app's listener hands it over. */
async function send(method: string, url: string, caller: Caller, body: unknown = {}) {
  const lower = Object.fromEntries(
    Object.entries(caller.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const incoming = {
    headers: { host: 'localhost', 'content-type': 'application/json', ...lower },
    socket: { remoteAddress: caller.peer ?? '127.0.0.1' },
    method,
  };
  if (caller.ingress) markIngress(incoming as unknown as IncomingMessage, caller.ingress);
  const res = await app().request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json', ...(caller.headers ?? {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    },
    { incoming }
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, code: parsed.code, detail: parsed.detail };
}

/** A copy that isn't there. */
const GONE = 'dork-20260101-daily.db';

/**
 * The list's two doors, then Remove's two and Move's two for a copy that isn't there
 * ({@link GONE}).
 */
async function everyDoor(caller: Caller) {
  return [
    await send('GET', '/api/config/backups', caller),
    await send('POST', `/api/capabilities/${ID}/invoke`, caller),
    await send('DELETE', `/api/config/backups/${GONE}`, caller),
    await send('POST', '/api/capabilities/config.remove_backup/invoke', caller, { name: GONE }),
    await send('PATCH', `/api/config/backups/${GONE}`, caller, { destination: home }),
    await send('POST', '/api/capabilities/config.move_backup/invoke', caller, {
      name: GONE,
      move: { destination: home },
    }),
  ];
}

/** Every door of {@link everyDoor} giving one refusal. */
const onEveryDoor = (refusal: typeof NOT_HERE) => Array.from({ length: 6 }, () => refusal);

const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

/** `[name, login on, owner exists, user, caller, the refusal]`. */
type Row = readonly [string, boolean, boolean, RequestUser | undefined, Caller, typeof NOT_HERE];

describe('who it refuses: the same on the REST paths and on /invoke', () => {
  const ROWS: readonly Row[] = [
    [
      'an agent header',
      false,
      false,
      undefined,
      { headers: { 'X-DorkOS-Agent': 'x' } },
      PERSON_ONLY,
    ],
    [
      'an approval token',
      false,
      false,
      undefined,
      { headers: { 'X-DorkOS-Approval': 'a' } },
      PERSON_ONLY,
    ],
    [
      'an agent header beside the owner’s cookie',
      true,
      true,
      OWNER,
      { headers: { 'X-DorkOS-Agent': 'x' } },
      PERSON_ONLY,
    ],
    [
      'a key, login off',
      false,
      true,
      KEY,
      { headers: { Authorization: 'Bearer made-up' } },
      PERSON_ONLY,
    ],
    [
      'a key, login on',
      true,
      true,
      KEY,
      { headers: { Authorization: 'Bearer made-up' } },
      PERSON_ONLY,
    ],
    ['login on, no session', true, true, undefined, {}, PERSON_ONLY],
    ['a member’s cookie, not the owner', true, true, MEMBER, {}, PERSON_ONLY],
    [
      'the LAN over plain http, the owner’s cookie',
      true,
      true,
      OWNER,
      { peer: '192.168.1.20' },
      NOT_HERE,
    ],
    [
      'a forwarding header, the owner’s cookie',
      true,
      true,
      OWNER,
      { headers: { 'X-Forwarded-For': '203.0.113.9' } },
      NOT_HERE,
    ],
    [
      'the owner’s tunnel, no session',
      true,
      true,
      undefined,
      { ingress: 'own-tunnel' },
      PERSON_ONLY,
    ],
    ['remote access, a member’s cookie', true, true, MEMBER, { ingress: 'managed' }, PERSON_ONLY],
  ];

  it.each(ROWS)('%s', async (_name, login, owner, who, caller, refusal) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    expect(await everyDoor(caller)).toEqual(onEveryDoor(refusal));
  });

  // Another site's page, or a null Origin, is not at this computer: the shared decision says so
  // on every door (Security condition 3), as the hand route always did.
  it.each([
    ['another site', 'https://elsewhere.example'],
    ['a null origin', 'null'],
  ])('an Origin from %s, the owner’s cookie', async (_n, origin) => {
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = OWNER;
    expect(await everyDoor({ headers: { Origin: origin } })).toEqual(onEveryDoor(NOT_HERE));
  });

  it('a hub, the owner’s cookie', async () => {
    mutable.DORKOS_SERVER_ROLE = 'hub';
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = OWNER;
    expect(await everyDoor({})).toEqual(onEveryDoor(NOT_HERE));
  });

  it.each([
    ['an agent', { headers: { 'X-DorkOS-Agent': 'x' } }],
    ['a caller with no agent identity', {}],
  ])('%s on an agent computer', async (_name, caller) => {
    mutable.DORKOS_SERVER_ROLE = 'agent-computer';
    expect(await everyDoor(caller)).toEqual(onEveryDoor(NOT_HERE));
  });
});

describe('who it lets through, on every door', () => {
  const ALLOWED: readonly (readonly [string, boolean, boolean, RequestUser | undefined, Caller])[] =
    [
      ['the app at this computer, login off', false, false, undefined, {}],
      ['the owner’s cookie, login on', true, true, OWNER, {}],
      // DorkOS's encrypted ways in count as here for the owner (DOR-3172), as on the hand route.
      ['the owner’s cookie over their own tunnel', true, true, OWNER, { ingress: 'own-tunnel' }],
      ['the owner’s cookie over remote access', true, true, OWNER, { ingress: 'managed' }],
    ];

  it.each(ALLOWED)('%s', async (_name, login, owner, who, caller) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    const [rest, invoke, remove, removeInvoke] = await everyDoor(caller);
    expect([rest!.status, invoke!.status]).toEqual([200, 200]);
    // Past the bar, Remove finds no such copy.
    const gone = { status: 404, code: 'not_found', detail: 'That backup is no longer there.' };
    expect([remove, removeInvoke]).toEqual([gone, gone]);
  });

  it('a container port with the owner’s cookie, as the hand route lets it (not the this-computer bar)', async () => {
    mutable.DORKOS_ALLOW_INSECURE_BIND = true;
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = OWNER;
    const doors = await everyDoor({ peer: '172.17.0.1' });
    expect(doors.slice(0, 4).map((door) => door.status)).toEqual([200, 200, 404, 404]);
  });

  it('answers the list on the REST path', async () => {
    const res = await app().request(
      '/api/config/backups',
      { method: 'GET' },
      { incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } } }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      folder: path.join(home, 'backups'),
      copies: [],
      totalBytes: 0,
    });
  });
});

describe('below the mount', () => {
  it('refuses a call with no genuine pass person_only: none, another bar’s, a look-alike or a JSON copy', async () => {
    const real = personAtThisComputerPassed('person');
    const forged: readonly unknown[] = [
      undefined,
      personBarPassed('person'),
      thisComputerPassed('person'),
      accountOwnerPassed('person'),
      { caller: 'person' },
      Object.create(Object.getPrototypeOf(personBarPassed('person')) as object),
      JSON.parse(JSON.stringify(real)),
    ];
    for (const personBar of forged) {
      await expect(
        registry.invoke(ID, {}, personBar === undefined ? {} : { personBar: personBar as never })
      ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
    // The real pass, minted only by the mount, opens it.
    await expect(registry.invoke(ID, {}, { personBar: real })).resolves.toMatchObject({
      copies: [],
    });
  });

  it('never opens a person-bar or an account-owner capability with its pass', async () => {
    const probe = (id: `${string}.${string}`, http: Record<string, unknown>) =>
      defineCapability({
        id,
        title: 'A probe door',
        description: 'A probe behind a bar.',
        tier: 'act',
        area: null,
        areaNote: 'a probe',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        surfaces: { http: { method: 'post', path: `/api/${id}`, audience: 'person', ...http } },
        invoke: async () => ({ ok: true }),
      });
    const doors = composeRegistry(
      [
        {
          name: 'probe',
          capabilities: [
            probe('probe.person', {
              callerBar: 'person',
              personCopy: { code: 'person_only', subject: 'the probe', agent: 'No agents.' },
            }),
            probe('probe.owner', {
              callerBar: 'account-owner',
              accountOwnerCopy: {
                personOnly: 'Only the owner can set up DorkOS.',
                ownerOnly: 'Only the owner can set up DorkOS.',
              },
            }),
          ],
        },
      ],
      { logger: noopLogger }
    );
    for (const id of ['probe.person', 'probe.owner'] as const) {
      await expect(
        doors.invoke(id, {}, { personBar: personAtThisComputerPassed('person') })
      ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
  });

  it('shows the list to agents as closed: person-only, with no MCP tool', () => {
    const [entry] = registry.catalog().capabilities;
    expect(entry?.surfaces.http?.audience).toBe('person');
    expect(entry?.surfaces.mcp).toBeUndefined();
  });

  it('refuses at compose the bar without its sentences, sentences without the bar, and an MCP surface', () => {
    const http = listBackupsCapability.surfaces.http!;
    const { personAtThisComputerCopy: _copy, ...bare } = http;
    const compose = (surfaces: Record<string, unknown>) =>
      composeRegistry(
        [{ name: 'config', capabilities: [{ ...listBackupsCapability, surfaces } as never] }],
        { logger: noopLogger }
      );
    expect(() => compose({ http: bare })).toThrow(/names its own sentences/);
    expect(() => compose({ http: { ...http, callerBar: 'account-owner' } })).toThrow(
      /person-at-this-computer sentences but not the person-at-this-computer bar/
    );
    expect(() =>
      compose({ http, mcp: { toolName: 'probe_backups', servers: ['external'] } })
    ).toThrow(/no MCP surface/);
    expect(listBackupsCapability.surfaces.http?.personAtThisComputerCopy).toEqual({
      personOnly: PERSON_ONLY.detail,
      notHere: NOT_HERE.detail,
    });
  });
});
