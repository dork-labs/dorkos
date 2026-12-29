/**
 * The `local-browser` bar (DOR-4978, Security's mount-gap conditions 1, 3, 4 and 7): the Agent
 * browser's own decision, never the `this-computer` bar's, run on the real inbound request.
 * Each door answers every caller on its REST path and on `POST /api/capabilities/{id}/invoke` with
 * the status, code and sentence pinned here as literals. Beside a read's REST path runs
 * `GET /state`, the hand route still behind the same functions; beside its `/invoke`, `POST /pause`
 * (a POST, so it asks for the session a write does); and beside stopping a share,
 * `DELETE /profiles/:id`, whose person check differs only in its sentence.
 * Below the mount a call with no genuine pass is refused, and so is another bar's pass.
 *
 * Real auth over a test database, no mocks of our own: an owner is a row in it.
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  frontDoorPassed,
  localBrowserPassed,
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { localBrowserDoorDomain } from '../../services/core/runtime-doors/local-browser/local-browser-doors.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createLocalBrowserRoutes } from '../local-browser.js';
import '../../__tests__/wire-computer-owner.js';

const OWNER_ID = 'user-owner';
const ELSEWHERE = 'Use DorkOS on this computer to control its browser.';
const NOT_OWNER = 'Only this DorkOS owner can choose its browser.';
const UNSHARE = 'Only you can change browser sharing.';
const SHARE = 'Only you can share a browser.';
const GONE = 'That browser profile no longer exists. Refresh and try again.';
const PROFILE = '11111111-1111-4111-8111-111111111111';

const MODES = { platform: 'darwin' };
const unbind = vi.fn();
const bind = vi.fn();
const profiles = { list: () => [], get: () => undefined, bind, unbind };
const done = async () => ({});
/** The browser, answering at once, for the controls a caller gets past the bar on. */
const service = {
  personSession: () => ({ handover: { pause: done } }),
  handover: { state: done },
  personState: done,
  profileRemoval: { forget: done, delete: done },
} as unknown as LocalBrowserService;
const registry = composeRegistry([localBrowserDoorDomain], {
  logger: noopLogger,
  localBrowserDoorDeps: {
    modes: () => MODES as never,
    profiles,
    sharing: { agent: () => undefined },
    controls: service,
    removal: { forget: async () => undefined, delete: async () => undefined },
    refusalOf: () => undefined,
    audit: () => undefined,
  },
});

let home: string;
let db: ReturnType<typeof createTestDb>;
let user: RequestUser | undefined;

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
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-local-browser-bar-')));
  initConfigManager(home);
  db = createTestDb();
  initAuth(db, home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
});

/** The mount, `/invoke` and the hand routes, with no chain in front: the bars answer. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route(
    '/',
    createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: localBrowserDoorDomain.capabilities,
    })
  );
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  router.route('/api/local-browser', createLocalBrowserRoutes(service));
  return router;
}

/** How a request reaches the server: its headers, its TCP peer and the listener it came through. */
interface Caller {
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly ingress?: IngressKind;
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
  return parsed.code === undefined
    ? { status: res.status }
    : { status: res.status, code: parsed.code, detail: parsed.detail };
}

const invoke = (id: string) => `/api/capabilities/${id}/invoke`;
const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };
const BEARER = { Authorization: 'Bearer made-up' };

/** An answer: a status, and for a refusal its code and sentence. */
type Answer = { status: number; code?: string; detail?: string };
const ok: Answer = { status: 200 };
const elsewhere: Answer = { status: 403, code: 'operator_only', detail: ELSEWHERE };
const notOwner: Answer = { status: 403, code: 'owner_only', detail: NOT_OWNER };

/**
 * `[caller, login on, owner exists, user, request, read on REST, read on /invoke, stop a share]`.
 * A read's `/invoke` is a POST, so it asks for the owner's session where the GET did not.
 */
type Row = readonly [
  string,
  boolean,
  boolean,
  RequestUser | undefined,
  Caller,
  Answer,
  Answer,
  Answer,
];

const ROWS: readonly Row[] = [
  ['the app at this computer, first run', false, false, undefined, {}, ok, ok, ok],
  [
    'an untrusted Origin',
    false,
    false,
    undefined,
    { headers: { Origin: 'https://evil.example' } },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'a null Origin',
    false,
    false,
    undefined,
    { headers: { Origin: 'null' } },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'an agent identity',
    false,
    false,
    undefined,
    { headers: { 'X-DorkOS-Agent': 'x' } },
    notOwner,
    notOwner,
    notOwner,
  ],
  [
    'an agent beside the owner’s cookie',
    true,
    true,
    OWNER,
    { headers: { 'X-DorkOS-Agent': 'x' } },
    notOwner,
    notOwner,
    notOwner,
  ],
  [
    'an approval token',
    false,
    false,
    undefined,
    { headers: { 'X-DorkOS-Approval': 'a' } },
    notOwner,
    notOwner,
    notOwner,
  ],
  [
    'a program key, login off',
    false,
    false,
    KEY,
    { headers: BEARER },
    notOwner,
    notOwner,
    notOwner,
  ],
  [
    'a carried-over program key',
    false,
    true,
    KEY,
    { headers: BEARER },
    notOwner,
    notOwner,
    notOwner,
  ],
  ['a program key, login on', true, true, KEY, { headers: BEARER }, notOwner, notOwner, notOwner],
  ['no session, login on', true, true, undefined, {}, notOwner, notOwner, notOwner],
  ['no session, login off, an owner exists', false, true, undefined, {}, ok, notOwner, notOwner],
  ['the owner’s cookie at this computer', true, true, OWNER, {}, ok, ok, ok],
  ['a member’s cookie at this computer', true, true, MEMBER, {}, notOwner, notOwner, notOwner],
  [
    'a container port with the owner’s cookie',
    true,
    true,
    OWNER,
    { peer: '172.17.0.1' },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'the owner on the LAN',
    true,
    true,
    OWNER,
    { peer: '192.168.1.20', ingress: 'lan' },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'the owner over their own tunnel',
    true,
    true,
    OWNER,
    { ingress: 'own-tunnel' },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'the owner over managed remote access',
    true,
    true,
    OWNER,
    { ingress: 'managed' },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
  [
    'the owner over the relay',
    true,
    true,
    OWNER,
    { ingress: 'relay' },
    elsewhere,
    elsewhere,
    elsewhere,
  ],
];

/** A share stopped past the bar answers the missing profile, as deleting one does. */
const unshared = (answer: Answer): Answer =>
  answer.status === 200 ? { status: 404, code: 'not_found', detail: GONE } : answer;

describe('every caller, the same on the REST path, on /invoke and on a hand route', () => {
  it.each(ROWS)('%s', async (_kind, login, owner, who, caller, read, readInvoke, share) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    // The modes, on both doors, then the hand read and a mounted write behind the same bar.
    const modes = await send('GET', '/api/local-browser/capabilities', caller);
    expect(modes).toEqual(read);
    expect(await send('POST', invoke('local-browser.get_modes'), caller)).toEqual(readInvoke);
    const handRead = await send('GET', '/api/local-browser/state', caller);
    const write = await send('POST', '/api/local-browser/pause', caller);
    expect(handRead.status === 200 ? ok : handRead).toEqual(read);
    expect(write.status === 200 ? ok : write).toEqual(readInvoke);
    // The list takes the read's answer too.
    const list = await send('GET', '/api/local-browser/profiles', caller);
    expect(list.status === 200 ? ok : list).toEqual(read);
    // Stopping a share: the bar, then the person check, then the missing profile.
    const expected = unshared(share);
    const unshare = await send(
      'DELETE',
      `/api/local-browser/profiles/${PROFILE}/agents/atlas`,
      caller
    );
    expect(unshare).toEqual(expected);
    const body = { id: PROFILE, agentId: 'atlas' };
    expect(await send('POST', invoke('local-browser.stop_profile_share'), caller, body)).toEqual(
      expected
    );
    expect(await send('DELETE', `/api/local-browser/profiles/${PROFILE}`, caller)).toEqual(
      expected
    );
    // Sharing one asks the same bar and person check, then finds the profile gone, with no hold.
    const shared = `/api/local-browser/profiles/${PROFILE}/agents?sessionId=chat-atlas`;
    expect(await send('POST', shared, caller, { agentId: 'atlas' })).toEqual(expected);
    expect(await send('POST', invoke('local-browser.share_profile'), caller, body)).toEqual(
      expected
    );
    expect(unbind).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
  });

  it('refuses a new profile past the bar, whatever the body says', async () => {
    const refused = {
      status: 403,
      code: 'forbidden',
      detail: 'New browser profiles aren’t available.',
    };
    for (const body of [{ label: 'Work' }, {}, []])
      expect(await send('POST', '/api/local-browser/profiles', {}, body)).toEqual(refused);
  });

  it('answers the modes past the bar', async () => {
    const res = await app().request(
      '/api/local-browser/capabilities',
      {},
      { incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } } }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(MODES);
  });
});

describe('a program credential with no account, where only the person check refuses it', () => {
  it('answers person_only in the share’s own sentence, as the removal does in its own', async () => {
    const caller = { headers: BEARER };
    const unshare = await send(
      'DELETE',
      `/api/local-browser/profiles/${PROFILE}/agents/atlas`,
      caller
    );
    const removal = await send('DELETE', `/api/local-browser/profiles/${PROFILE}`, caller);
    expect({ status: unshare.status, code: unshare.code }).toEqual({
      status: removal.status,
      code: removal.code,
    });
    if (unshare.code === 'person_only') expect(unshare.detail).toBe(UNSHARE);
    const share = await send('POST', `/api/local-browser/profiles/${PROFILE}/agents`, caller, {
      agentId: 'atlas',
    });
    expect(share).toEqual(unshare.code === 'person_only' ? { ...unshare, detail: SHARE } : unshare);
    expect(
      await send('POST', invoke('local-browser.stop_profile_share'), caller, {
        id: PROFILE,
        agentId: 'atlas',
      })
    ).toEqual(unshare);
  });
});

describe.each(['hub', 'agent-computer'] as const)('on a %s, where no request is here', (role) => {
  it.each([
    ['the owner’s cookie', OWNER, {}],
    ['no session', undefined, {}],
    ['an agent', undefined, { headers: { 'X-DorkOS-Agent': 'x' } }],
  ])('refuses %s on every door, on REST and on /invoke', async (_kind, who, caller) => {
    const mutable = env as { DORKOS_SERVER_ROLE?: string };
    const before = mutable.DORKOS_SERVER_ROLE;
    mutable.DORKOS_SERVER_ROLE = role;
    try {
      configManager.set('auth', { enabled: true });
      ownerExists(true);
      user = who;
      for (const { id, surfaces } of localBrowserDoorDomain.capabilities) {
        const { method, path: at } = surfaces.http!;
        const url = at.replace('{id}', PROFILE).replace('{agentId}', 'atlas');
        expect(await send(method.toUpperCase(), url, caller), id).toEqual(elsewhere);
        expect(await send('POST', invoke(id), caller), id).toEqual(elsewhere);
      }
    } finally {
      mutable.DORKOS_SERVER_ROLE = before;
    }
  });
});

it('logs no page address when a control fails, on either door', async () => {
  const names = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
  const levels = names.map((level) => vi.spyOn(logger, level));
  const failing = vi.spyOn(service, 'personSession').mockImplementation(() => {
    throw new Error('page.goto: interrupted at https://shop.example/reset?token=made-up');
  });
  for (const url of ['/api/local-browser/pause', invoke('local-browser.pause')])
    expect((await send('POST', url, {})).status).toBe(500);
  const logged = levels.map((spy) => spy.mock.calls);
  expect(logged[0]).toHaveLength(2);
  expect(inspect(logged, { depth: null })).not.toMatch(/shop\.example|made-up/);
  for (const spy of [...levels, failing]) spy.mockRestore();
});

describe('below the mount', () => {
  it('refuses a call with no genuine pass person_only: none, another bar’s, a look-alike or a JSON copy', async () => {
    const real = localBrowserPassed('person');
    const forged: readonly unknown[] = [
      undefined,
      personBarPassed('person'),
      thisComputerPassed('person'),
      frontDoorPassed('person'),
      { caller: 'person' },
      Object.create(Object.getPrototypeOf(personBarPassed('person')) as object),
      JSON.parse(JSON.stringify(real)),
    ];
    for (const id of localBrowserDoorDomain.capabilities.map((capability) => capability.id)) {
      for (const personBar of forged) {
        await expect(
          registry.invoke(id, {}, personBar === undefined ? {} : { personBar: personBar as never })
        ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
      }
    }
    expect(unbind).not.toHaveBeenCalled();
    // The real pass, minted only by the mount, opens it, and opens no other bar.
    await expect(registry.invoke('local-browser.get_modes', {}, { personBar: real })).resolves.toBe(
      MODES
    );
  });

  it('shows the doors to agents as closed: person-only, with no MCP tool', () => {
    for (const entry of registry.catalog().capabilities) {
      expect(entry.surfaces.http?.audience).toBe('person');
      expect(entry.surfaces.mcp).toBeUndefined();
    }
  });

  it('refuses at compose a sentence off the list, a sentence without the bar, and an MCP surface', () => {
    const capability = localBrowserDoorDomain.capabilities.find(
      (entry) => entry.id === 'local-browser.stop_profile_share'
    )!;
    const http = capability.surfaces.http!;
    const compose = (surfaces: typeof capability.surfaces) =>
      composeRegistry([{ name: 'local-browser', capabilities: [{ ...capability, surfaces }] }], {
        logger: noopLogger,
      });
    expect(() =>
      compose({ http: { ...http, localBrowserPersonOnly: 'Only robots.' as never } })
    ).toThrow(/person sentence is from the closed list/);
    const { callerBar: _bar, ...unbarred } = http;
    expect(() => compose({ http: unbarred })).toThrow(
      /local-browser person sentence but not the local-browser bar/
    );
    expect(() => compose({ http, mcp: { name: 'stop_profile_share' } as never })).toThrow(
      /has a caller bar, so it has no MCP surface/
    );
  });
});
