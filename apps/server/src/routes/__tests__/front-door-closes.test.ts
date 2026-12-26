/**
 * The two front-door closes on the capability mount (DOR-4978): closing managed remote access
 * (`remote-access.close`, `POST /api/remote-access/closures`) and turning off the person's own
 * tunnel (`tunnel.close_tunnel`, `DELETE /api/tunnel`). Each only narrows who can reach this
 * computer, so neither runs a bar (DOR-574): every person and agent the login gate lets in gets
 * the hand route's answer, and an API key is held to its level, the same on the REST path and on `POST /api/capabilities/{id}/invoke`. A network
 * sign-in is refused on both doors alike, and the central list refuses the REST path first.
 *
 * Real auth over a test database and a real config file, no mocks of our own: an owner is a row in
 * it, and the tunnel's close is the running server's, with only the tunnel manager's stop spied.
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import type { RemoteAccessReport } from '@dorkos/shared/types';

import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import {
  NETWORK_ACTION_REFUSAL,
  matchNetworkRefusedRoute,
} from '../../services/core/auth/sessions/network-level.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { createRemoteAccessDomain } from '../../services/core/remote/reads/remote-access-report-capability.js';
import { createTunnelDomain } from '../../services/core/remote/doors/tunnel-close-capability.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { closeOwnTunnel } from '../tunnel.js';

const OWNER_ID = 'user-owner';
const CLOSE_FAILED = 'Couldn’t close your link. DorkOS can’t tell if it’s still on.';

const REPORT: RemoteAccessReport = {
  mode: 'managed',
  state: 'off',
  alwaysAvailable: false,
  cloudStale: false,
  availability: 'available',
  enrolment: { status: 'none' },
};
const coordinator = {
  report: vi.fn(async () => REPORT),
  withdraw: vi.fn(async () => 'done' as const),
  close: vi.fn(),
  startEnrolment: vi.fn(async () => ({ ok: true as const })),
  selectMode: vi.fn(async () => ({ ok: true as const })),
};
const remoteDomain = createRemoteAccessDomain(coordinator.report, async () => coordinator);

let home: string;
let db: ReturnType<typeof createTestDb>;
let user: RequestUser | undefined;
/** The tunnel's close as the tunnel routes install it. */
const LIVE_CLOSE = () => ({ closeOwnTunnel });
/** The tunnel's close the next request runs: the running server's unless a case swaps it. */
let tunnelDomain = createTunnelDomain(LIVE_CLOSE);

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
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-front-door-closes-')));
  initConfigManager(home);
  db = createTestDb();
  initAuth(db, home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.spyOn(tunnelManager, 'stopOwnTunnel').mockResolvedValue(undefined);
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
  installProgramReach(null);
  tunnelDomain = createTunnelDomain(LIVE_CLOSE);
});

/** The mount and `/invoke`, with no chain in front: the capabilities answer. */
function app(): Hono<ApiEnv> {
  const domains = [remoteDomain, tunnelDomain];
  const registry = composeRegistry(domains, { logger: noopLogger });
  const capabilities = domains
    .flatMap((domain) => domain.capabilities)
    .filter((capability) => ['remote-access.close', 'tunnel.close_tunnel'].includes(capability.id));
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
  readonly ingress?: IngressKind;
}

/** One request, as the app's listener hands it over. */
async function send(method: 'POST' | 'DELETE', url: string, caller: Caller) {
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
      ...(method === 'POST' ? { body: '{}' } : {}),
    },
    { incoming }
  );
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** Each close: its REST door, and its id for `/invoke`. */
const CLOSES = [
  ['remote-access.close', 'POST', '/api/remote-access/closures'],
  ['tunnel.close_tunnel', 'DELETE', '/api/tunnel'],
] as const;

/** The REST path's answer and `/invoke`'s, for one close. */
async function bothDoors(close: (typeof CLOSES)[number], caller: Caller) {
  const [id, method, url] = close;
  return [
    await send(method, url, caller),
    await send('POST', `/api/capabilities/${id}/invoke`, caller),
  ];
}

const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

/** Give the key a level, or none, and say whether it is the command line's saved key. */
function keyAt(level: ProgramLevelName | 'no level', saved = false): void {
  const set = level === 'no level' ? null : PROGRAM_LEVELS[level];
  installProgramReach({
    setting: () => ({ reach: 'all', level: set, wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => (saved ? KEY.credentialId : undefined),
  });
}

/** `[caller kind, login on, owner exists, user, caller]`: each one the hand routes let close. */
const EVERY_CALLER: readonly (readonly [
  string,
  boolean,
  boolean,
  RequestUser | undefined,
  Caller,
])[] = [
  ['the app at this computer, first run', false, false, undefined, {}],
  ['the owner at this computer, login on', true, true, OWNER, {}],
  ['an agent identity', false, false, undefined, { headers: { 'X-DorkOS-Agent': 'x' } }],
  ['an agent beside the owner’s cookie', true, true, OWNER, { headers: { 'X-DorkOS-Agent': 'x' } }],
  ['an approval token', false, false, undefined, { headers: { 'X-DorkOS-Approval': 'a' } }],
  ['a foreign origin', false, false, undefined, { headers: { Origin: 'https://evil.example' } }],
  ['no session, login on', true, true, undefined, {}],
  ['a member’s session', true, true, MEMBER, {}],
  ['a container port with the owner’s cookie', true, true, OWNER, { peer: '172.17.0.1' }],
  ['the owner over the relay', true, true, OWNER, { ingress: 'relay' }],
  ['the owner over managed remote access', true, true, OWNER, { ingress: 'managed' }],
  ['the owner over their own tunnel', true, true, OWNER, { ingress: 'own-tunnel' }],
];

describe.each(CLOSES)(
  '%s, open to people and agents because it only narrows',
  (id, method, url) => {
    const close = [id, method, url] as (typeof CLOSES)[number];
    it.each(EVERY_CALLER)('%s', async (_kind, login, owner, who, caller) => {
      configManager.set('auth', { enabled: login });
      ownerExists(owner);
      user = who;
      const expected = close[0] === 'remote-access.close' ? REPORT : { ok: true };
      expect(await bothDoors(close, caller)).toEqual([
        { status: 200, body: expected },
        { status: 200, body: expected },
      ]);
    });

    it.each([
      ['no level', false, {}, 403],
      ['Read only', false, {}, 403],
      ['Act', false, {}, 200],
      // The command line's saved key, at this computer and through a proxy.
      ['no level', true, {}, 200],
      ['no level', true, { headers: { 'X-Forwarded-For': '203.0.113.7' } }, 403],
    ] as const)('a key at %s, saved %s, %o answers %i', async (level, saved, caller, status) => {
      configManager.set('auth', { enabled: true });
      ownerExists(true);
      user = KEY;
      keyAt(level, saved);
      const answers = await bothDoors(close, caller);
      expect(answers.map((answer) => answer.status)).toEqual([status, status]);
      const closed = id === 'remote-access.close' ? coordinator.close : tunnelManager.stopOwnTunnel;
      expect(closed).toHaveBeenCalledTimes(status === 200 ? 2 : 0);
      if (status === 403) {
        for (const { body } of answers) expect(body.detail).toContain('This key is Read only');
      }
    });

    it('refuses a network sign-in alike on both doors, and the central list refuses REST first', async () => {
      configManager.set('auth', { enabled: true });
      ownerExists(true);
      user = OWNER;
      const refused = {
        status: 403,
        body: expect.objectContaining({ code: 'not_from_network', detail: NETWORK_ACTION_REFUSAL }),
      };
      expect(await bothDoors(close, { peer: '192.168.1.20', ingress: 'lan' })).toEqual([
        refused,
        refused,
      ]);
      expect(matchNetworkRefusedRoute(close[1], [close[2]], false)).toBeDefined();
      expect(coordinator.close).not.toHaveBeenCalled();
      expect(tunnelManager.stopOwnTunnel).not.toHaveBeenCalled();
    });
  }
);

describe('closing managed remote access', () => {
  it('closes it, then answers the full report', async () => {
    expect(await send('POST', '/api/remote-access/closures', {})).toEqual({
      status: 200,
      body: REPORT,
    });
    expect(coordinator.close).toHaveBeenCalledTimes(1);
  });
});

describe('turning off the person’s own tunnel', () => {
  it('stops only the own tunnel, never managed access, and saves it as off (DOR-2086)', async () => {
    // The domain's own default: the close the tunnel routes installed when they loaded.
    tunnelDomain = createTunnelDomain();
    const stop = vi.spyOn(tunnelManager, 'stop');
    const closeManaged = vi.spyOn(tunnelManager, 'closeManaged');
    configManager.set('tunnel', {
      ...configManager.get('tunnel'),
      enabled: true,
      domain: 'my.domain.io',
    });

    expect(await send('DELETE', '/api/tunnel', {})).toEqual({ status: 200, body: { ok: true } });
    expect(tunnelManager.stopOwnTunnel).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    expect(closeManaged).not.toHaveBeenCalled();
    expect(configManager.get('tunnel')).toMatchObject({ enabled: false, domain: 'my.domain.io' });
  });

  it('answers a failed stop with one fixed sentence, never the error’s text, and logs it', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    tunnelDomain = createTunnelDomain(() => ({
      closeOwnTunnel: async () => {
        throw new Error('Disconnect failed');
      },
    }));
    for (const [method, url] of [
      ['DELETE', '/api/tunnel'],
      ['POST', '/api/capabilities/tunnel.close_tunnel/invoke'],
    ] as const) {
      const res = await send(method, url, {});
      expect(res).toEqual({
        status: 500,
        body: expect.objectContaining({ code: 'internal_error', detail: CLOSE_FAILED }),
      });
      expect(JSON.stringify(res.body)).not.toContain('Disconnect failed');
    }
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('[Tunnel]'),
      expect.objectContaining({ error: 'Disconnect failed' })
    );
  });
});
