/**
 * The `front-door` bar (DOR-4978, Security's conformance rows): the subject's one refusal
 * function, the same one its hand routes run, on the real inbound request. Withdrawing managed
 * remote access answers every caller on its REST path and on `POST /api/capabilities/{id}/invoke`
 * with the status, code and sentence of the hand route it replaced, pinned here as literals; and
 * every refusal equals the one `POST /api/remote-access/enrolment` (`remote-access.start_setup`,
 * on the mount behind the same bar since DOR-4978) gives the same caller. Below the mount a call with no genuine pass is refused, and so
 * is another bar's pass, a look-alike or a JSON copy of a real one.
 *
 * Real auth over a test database, no mocks of our own: an owner is a row in it.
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
import type { RemoteAccessReport } from '@dorkos/shared/types';

import { env } from '../../env.js';
import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  accountOwnerPassed,
  frontDoorPassed,
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { createRemoteAccessDomains } from '../../services/core/remote/reads/remote-access-report-capability.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const OWNER_ID = 'user-owner';
const ID = 'remote-access.withdraw';
const WITHDRAW = '/api/remote-access/withdraw';
const ELSEWHERE = 'Remote access can only be changed on the computer DorkOS runs on.';
const AGENT = 'Only a person can change those settings.';
const COOKIE = 'Only a person signed in to DorkOS can change remote access.';
const NOT_OWNER = 'Only the owner can change remote access, in the app.';

const REPORT: RemoteAccessReport = {
  mode: 'off',
  state: 'off',
  alwaysAvailable: false,
  cloudStale: false,
  availability: 'available',
  enrolment: { status: 'none' },
};
const withdraw = vi.fn(async () => 'done' as const);
const coordinator = {
  report: vi.fn(async () => REPORT),
  withdraw,
  startEnrolment: vi.fn(async () => ({ ok: true as const })),
  selectMode: vi.fn(async () => ({ ok: true as const })),
  close: vi.fn(),
};
const [domain] = createRemoteAccessDomains(
  coordinator.report,
  async () => coordinator,
  () => ({ canExpose: () => true, stopOwnTunnel: async () => undefined })
);
const capabilities = domain.capabilities.filter((capability) => capability.id === ID);
/** Withdrawing and starting setup, both behind the front-door bar on the mount. */
const served = domain.capabilities.filter((capability) =>
  [ID, 'remote-access.start_setup'].includes(capability.id)
);
const registry = composeRegistry([domain], { logger: noopLogger });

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
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-front-door-bar-')));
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

/** The mount and `/invoke`, with no chain in front: the bars answer. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route('/', createCapabilityHttpRoutes({ registry: () => registry, capabilities: served }));
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return router;
}

/** How a request reaches the server: its headers, its TCP peer and the listener it came through. */
interface Caller {
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly ingress?: IngressKind;
}

/** One POST, as the app's listener hands it over. */
async function send(url: string, caller: Caller) {
  const lower = Object.fromEntries(
    Object.entries(caller.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const incoming = {
    headers: { host: 'localhost', 'content-type': 'application/json', ...lower },
    socket: { remoteAddress: caller.peer ?? '127.0.0.1' },
    method: 'POST',
  };
  if (caller.ingress) markIngress(incoming as unknown as IncomingMessage, caller.ingress);
  const res = await app().request(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(caller.headers ?? {}) },
      body: '{}',
    },
    { incoming }
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, code: parsed.code, detail: parsed.detail };
}

/** The REST path's answer and `/invoke`'s. */
async function bothDoors(caller: Caller) {
  return [await send(WITHDRAW, caller), await send(`/api/capabilities/${ID}/invoke`, caller)];
}

const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

/** `[caller kind, login on, owner exists, user, caller, status, code, sentence]`. */
type Row = readonly [
  string,
  boolean,
  boolean,
  RequestUser | undefined,
  Caller,
  number,
  string,
  string,
];

/** What a hub answers each caller kind, as the hand route did. */
const HUB_ANSWERS: Readonly<Record<string, unknown>> = {
  'the owner’s cookie': { status: 403, code: 'operator_only', detail: ELSEWHERE },
  'an agent': { status: 403, code: 'person_only', detail: AGENT },
  'the owner’s key': { status: 403, code: 'person_only', detail: COOKIE },
};

const REFUSED: readonly Row[] = [
  // Agent identity, and an approval token, in every posture: the trusted-caller bar.
  [
    'an agent identity',
    false,
    false,
    undefined,
    { headers: { 'X-DorkOS-Agent': 'x' } },
    403,
    'person_only',
    AGENT,
  ],
  [
    'an agent beside the owner’s cookie',
    true,
    true,
    OWNER,
    { headers: { 'X-DorkOS-Agent': 'x' } },
    403,
    'person_only',
    AGENT,
  ],
  [
    'an approval token',
    false,
    false,
    undefined,
    { headers: { 'X-DorkOS-Approval': 'a' } },
    403,
    'person_only',
    AGENT,
  ],
  // A page on another site needs a person's session even with login off: the cookie bar.
  [
    'a foreign origin',
    false,
    false,
    undefined,
    { headers: { Origin: 'https://evil.example' } },
    403,
    'person_only',
    COOKIE,
  ],
  // An opaque (`null`) Origin is no trusted page either: the cookie bar.
  [
    'a null Origin',
    false,
    false,
    undefined,
    { headers: { Origin: 'null' } },
    403,
    'person_only',
    COOKIE,
  ],
  // A container port peer is not this computer, even with the owner's cookie: the connection bar.
  [
    'a container port with the owner’s cookie',
    true,
    true,
    OWNER,
    { peer: '172.17.0.1' },
    403,
    'operator_only',
    ELSEWHERE,
  ],
  // A program key under login: the cookie bar.
  [
    'a program key, login on',
    true,
    true,
    KEY,
    { headers: { Authorization: 'Bearer made-up' } },
    403,
    'person_only',
    COOKIE,
  ],
  ['no session, login on', true, true, undefined, {}, 403, 'person_only', COOKIE],
  // A program key with login off: the front-door bar (a program is not the app).
  [
    'a program key, login off',
    false,
    false,
    undefined,
    { headers: { Authorization: 'Bearer made-up' } },
    403,
    'operator_only',
    NOT_OWNER,
  ],
  // A carried-over program key (DOR-5313's posture): login off, an owner present, the key
  // verified as the owner's, from this computer. Refused before anything runs: a key is
  // not the owner's signed-in session.
  [
    'a carried-over program key',
    false,
    true,
    KEY,
    { headers: { Authorization: 'Bearer made-up' } },
    403,
    'person_only',
    COOKIE,
  ],
  // A member's own session at this computer: the front-door bar.
  ['a member’s session', true, true, MEMBER, {}, 403, 'operator_only', NOT_OWNER],
  // The owner signed in over plain network: the connection bar.
  [
    'a network sign-in',
    true,
    true,
    OWNER,
    { peer: '192.168.1.20', ingress: 'lan' },
    403,
    'operator_only',
    ELSEWHERE,
  ],
  [
    'the owner over the relay',
    true,
    true,
    OWNER,
    { ingress: 'relay' },
    403,
    'operator_only',
    ELSEWHERE,
  ],
];

describe('who it refuses, the same on the REST path, on /invoke and when starting setup', () => {
  it.each(REFUSED)('%s', async (_kind, login, owner, who, caller, status, code, detail) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    const expected = { status, code, detail };
    expect(await bothDoors(caller)).toEqual([expected, expected]);
    // Starting setup runs the same bar first, so it refuses the same caller alike.
    expect(await send('/api/remote-access/enrolment', caller)).toEqual(expected);
    expect(withdraw).not.toHaveBeenCalled();
  });
});

describe('on a hub, where every request is remote (refuseOnHub)', () => {
  const HUB: readonly (readonly [string, RequestUser | undefined, Caller])[] = [
    ['the owner’s cookie', OWNER, {}],
    ['an agent', OWNER, { headers: { 'X-DorkOS-Agent': 'x' } }],
    ['the owner’s key', KEY, { headers: { Authorization: 'Bearer made-up' } }],
  ];

  it.each(HUB)(
    '%s: the same answer on both doors and when starting setup',
    async (_kind, who, caller) => {
      const mutable = env as { DORKOS_SERVER_ROLE?: string };
      const before = mutable.DORKOS_SERVER_ROLE;
      mutable.DORKOS_SERVER_ROLE = 'hub';
      try {
        configManager.set('auth', { enabled: true });
        ownerExists(true);
        user = who;
        const [rest, invoke] = await bothDoors(caller);
        expect(invoke).toEqual(rest);
        expect(await send('/api/remote-access/enrolment', caller)).toEqual(rest);
        expect(HUB_ANSWERS[_kind]).toEqual(rest);
      } finally {
        mutable.DORKOS_SERVER_ROLE = before;
      }
    }
  );
});

describe('who it lets through, on both doors', () => {
  const ALLOWED: readonly (readonly [string, boolean, boolean, RequestUser | undefined, Caller])[] =
    [
      ['the app at this computer, first run', false, false, undefined, {}],
      ['the owner at this computer, login on', true, true, OWNER, {}],
      // Where the owner connects from changes nothing on an encrypted connection (DOR-3172).
      ['the owner over managed remote access', true, true, OWNER, { ingress: 'managed' }],
      ['the owner over their own tunnel', true, true, OWNER, { ingress: 'own-tunnel' }],
    ];

  it.each(ALLOWED)('%s', async (_kind, login, owner, who, caller) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    const answers = await bothDoors(caller);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(withdraw).toHaveBeenCalledTimes(2);
  });

  it('answers the full report, with no login bar: it only narrows', async () => {
    const res = await app().request(
      WITHDRAW,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      { incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } } }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(REPORT);
  });
});

describe('below the mount', () => {
  it('refuses a call with no genuine pass person_only: none, another bar’s, a look-alike or a JSON copy', async () => {
    const real = frontDoorPassed('person');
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
    expect(withdraw).not.toHaveBeenCalled();
    // The real pass, minted only by the mount, opens it.
    await expect(registry.invoke(ID, {}, { personBar: real })).resolves.toEqual(REPORT);
  });

  it('shows the withdrawal to agents as closed: person-only, with no MCP tool', () => {
    const entry = registry.catalog().capabilities.find((capability) => capability.id === ID);
    expect(entry?.surfaces.http?.audience).toBe('person');
    expect(entry?.surfaces.mcp).toBeUndefined();
  });

  it('refuses at compose a bar without a subject, a subject without the bar, and an MCP surface', () => {
    const [capability] = capabilities;
    const http = capability!.surfaces.http!;
    const { frontDoorSubject: _subject, ...bare } = http;
    const compose = (surfaces: typeof capability.surfaces) =>
      composeRegistry([{ name: 'remote-access', capabilities: [{ ...capability!, surfaces }] }], {
        logger: noopLogger,
      });
    expect(() => compose({ http: bare })).toThrow(/names its subject from the closed list/);
    expect(() => compose({ http: { ...http, frontDoorSubject: 'the lights' as never } })).toThrow(
      /names its subject from the closed list/
    );
    const { callerBar: _bar, ...unbarred } = http;
    expect(() => compose({ http: unbarred })).toThrow(
      /front-door subject but not the front-door bar/
    );
    expect(() => compose({ http, mcp: { name: 'withdraw_remote_access' } as never })).toThrow(
      /has a caller bar, so it has no MCP surface/
    );
  });
});
