/**
 * The `account-owner` bar (DOR-4978, Security's conformance rows): `refuseUnlessAccountOwner` on
 * the real inbound request, answered in the capability's own whole sentences. DorkBot's first-run
 * welcome answers every caller on its REST path and on `POST /api/capabilities/{id}/invoke` with
 * the same status, code and sentence, which are the hand route's own (`routes/onboarding.ts`
 * before the move), pinned here as literals. Below the mount a call with no genuine pass is
 * refused, and so is a look-alike or a JSON copy of a real one.
 *
 * Real auth over a test database, no mocks: an owner is a row in it.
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
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
import { TEAM_ROOM_WELL_KNOWN } from '@dorkos/shared/room-schemas';

import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import {
  accountOwnerPassed,
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  createOnboardingDomain,
  onboardingDomain,
  setWelcomeDeps,
} from '../../services/core/onboarding/welcome-capability.js';
import type { WelcomeDeps } from '../../services/core/onboarding/welcome.js';
import { setFirstRunDeps } from '../../services/core/onboarding/first-run-capability.js';
import type { FirstRunDeps } from '../../services/core/onboarding/first-run.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const OWNER_ID = 'user-owner';
const ID = 'onboarding.post_welcome';
const SETUP = 'Only the owner can set up DorkOS.';

let config: UserConfig;
const posted = new Set<string>();
const postAgentGreeting = vi.fn((_roomId: string, _input: unknown) => {
  posted.add('entry-1');
  return { id: 'entry-1' };
});
const welcomeDeps = (): WelcomeDeps => ({
  config: {
    get: (key) => config[key],
    set: (key, value) => {
      config = { ...config, [key]: value };
    },
  },
  rooms: {
    findWellKnownRoom: (key) => (key === TEAM_ROOM_WELL_KNOWN ? ({ id: 'team' } as never) : null),
    listAgentMembers: () => [{ authorId: 'dorkbot', agentPath: '/dork/agents/dorkbot' }],
    postAgentGreeting: postAgentGreeting as never,
    hasEntry: (_roomId, entryId) => posted.has(entryId),
  },
  dorkbotPath: '/dork/agents/dorkbot',
  personName: () => null,
});
const domain = createOnboardingDomain(welcomeDeps);
const { capabilities } = domain;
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
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-account-owner-bar-')));
  initConfigManager(home);
  db = createTestDb();
  initAuth(db, home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  posted.clear();
  config = UserConfigSchema.parse({ version: 1 });
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
});

/** The mount and `/invoke`, with no chain in front: the bar is what answers. */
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
  readonly ingress?: 'managed' | 'own-tunnel' | 'lan';
}

/** One POST, as the app's listener hands it over. */
async function send(url: string, caller: Caller, body: unknown = {}) {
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
      body: JSON.stringify(body),
    },
    { incoming }
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, code: parsed.code, detail: parsed.detail };
}

/** The REST path's answer and `/invoke`'s. */
async function bothDoors(caller: Caller) {
  return [
    await send('/api/onboarding/welcome', caller),
    await send(`/api/capabilities/${ID}/invoke`, caller),
  ];
}

const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

/** `[name, login on, owner exists, user, caller]`. */
type Row = readonly [string, boolean, boolean, RequestUser | undefined, Caller];

describe('who it refuses, the same on the REST path and on /invoke', () => {
  const PERSON_ONLY: readonly Row[] = [
    ['an agent header, first run', false, false, undefined, { headers: { 'X-DorkOS-Agent': 'x' } }],
    [
      'an approval token, first run',
      false,
      false,
      undefined,
      { headers: { 'X-DorkOS-Approval': 'a' } },
    ],
    [
      'an agent header beside the owner’s cookie',
      true,
      true,
      OWNER,
      { headers: { 'X-DorkOS-Agent': 'x' } },
    ],
    ['login on, no session', true, true, undefined, {}],
    [
      'login on, the owner’s API key',
      true,
      true,
      KEY,
      { headers: { Authorization: 'Bearer made-up' } },
    ],
    ['login off, an owner set up, no session', false, true, undefined, {}],
    ['login off, an owner set up, the owner’s API key', false, true, KEY, {}],
    // The agent bar's own origin check (`resolveDecisionAuthority`), as on the hand route.
    [
      'a page on another origin, first run',
      false,
      false,
      undefined,
      { headers: { Origin: 'https://evil.example' } },
    ],
  ];

  it.each(PERSON_ONLY)('%s: person_only', async (_name, login, owner, who, caller) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    const expected = { status: 403, code: 'person_only', detail: SETUP };
    expect(await bothDoors(caller)).toEqual([expected, expected]);
    expect(postAgentGreeting).not.toHaveBeenCalled();
  });

  it('a person signed in to an account that does not own this install: owner_only', async () => {
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = MEMBER;
    const expected = { status: 403, code: 'owner_only', detail: SETUP };
    expect(await bothDoors({})).toEqual([expected, expected]);
    expect(postAgentGreeting).not.toHaveBeenCalled();
  });
});

describe('who it lets through, on both doors', () => {
  const ALLOWED: readonly Row[] = [
    ['the app at this computer, first run', false, false, undefined, {}],
    // Today's residual, kept (DOR-505): with login off and no owner, a key is never read.
    [
      'a program key on this computer, login off, first run',
      false,
      false,
      undefined,
      { headers: { Authorization: 'Bearer made-up-key' } },
    ],
    ['the owner’s cookie, login on', true, true, OWNER, {}],
    ['the owner’s cookie, login off', false, true, OWNER, {}],
    // No place check, as on the hand route: the owner on another device may post it.
    ['the owner’s cookie over their own tunnel', true, true, OWNER, { ingress: 'own-tunnel' }],
  ];

  it.each(ALLOWED)('%s', async (_name, login, owner, who, caller) => {
    configManager.set('auth', { enabled: login });
    ownerExists(owner);
    user = who;
    const answers = await bothDoors(caller);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    // Posted once; the second call answers the same entry from the config.
    expect(postAgentGreeting).toHaveBeenCalledTimes(1);
  });

  it('answers the hand route’s own refusals past the bar', async () => {
    config = {
      ...config,
      onboarding: { ...config.onboarding, completedAt: '2026-10-01T00:00:00.000Z' },
    };
    expect(await send('/api/onboarding/welcome', {})).toEqual({
      status: 409,
      code: 'already_resolved',
      detail: 'Setup is already finished.',
    });
  });
});

describe('the first run’s pick also asks where its owner is', () => {
  const HERE = 'Setup is only available on this computer.';
  const applied = vi.fn(async () => undefined);
  beforeEach(() => {
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    setFirstRunDeps((): FirstRunDeps => ({
      config: welcomeDeps().config,
      setDorkBotRuntime: applied,
      storeCredential: vi.fn(),
      fetch: vi.fn(),
      linked: () => false,
      isRuntime: () => true,
    }));
  });
  afterEach(() => setFirstRunDeps(undefined));

  const pickBothDoors = async (caller: Caller) => [
    await send('/api/onboarding/first-run', caller, { path: 'dorkos' }),
    await send('/api/capabilities/onboarding.apply_first_run/invoke', caller, {
      pick: { path: 'dorkos' },
    }),
  ];

  it.each([
    ['the owner', OWNER],
    ['a key', KEY],
    ['another account', MEMBER],
    ['nobody signed in', undefined],
  ])('on the plain network: operator_only for %s, before who they are', async (_who, who) => {
    user = who;
    const expected = { status: 403, code: 'operator_only', detail: HERE };
    expect(await pickBothDoors({ ingress: 'lan', peer: '192.0.2.7' })).toEqual([
      expected,
      expected,
    ]);
    expect(applied).not.toHaveBeenCalled();
  });

  it.each(['own-tunnel', 'managed'] as const)(
    'on an encrypted connection (%s): the owner passes, and nobody else',
    async (ingress) => {
      user = OWNER;
      const answers = await pickBothDoors({ ingress });
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      user = MEMBER;
      const refused = { status: 403, code: 'owner_only', detail: SETUP };
      expect(await pickBothDoors({ ingress })).toEqual([refused, refused]);
      user = KEY;
      const notAPerson = { status: 403, code: 'person_only', detail: SETUP };
      expect(await pickBothDoors({ ingress })).toEqual([notAPerson, notAPerson]);
    }
  );
});

describe('the running server’s welcome', () => {
  it('answers 503 that #team is not ready until the onboarding routes install its deps', async () => {
    setWelcomeDeps(undefined);
    const live = composeRegistry([onboardingDomain], { logger: noopLogger });
    const router = new Hono<ApiEnv>();
    router.use(async (c, next) => {
      c.set('body', await c.req.json().catch(() => undefined));
      await next();
    });
    router.route(
      '/',
      createCapabilityHttpRoutes({
        registry: () => live,
        capabilities: onboardingDomain.capabilities,
      })
    );
    const res = await router.request(
      '/api/onboarding/welcome',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      { incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } } }
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: 'temporarily_unavailable',
      detail: '#team or DorkBot isn’t ready yet. Try again.',
    });
  });
});

describe('below the mount', () => {
  it('refuses a call with no genuine pass person_only: none, another bar’s, a look-alike or a JSON copy', async () => {
    const real = accountOwnerPassed('person');
    const forged: readonly unknown[] = [
      undefined,
      personBarPassed('person'),
      thisComputerPassed('person'),
      { caller: 'person' },
      Object.create(Object.getPrototypeOf(personBarPassed('person')) as object),
      JSON.parse(JSON.stringify(real)),
    ];
    for (const personBar of forged) {
      await expect(
        registry.invoke(ID, {}, personBar === undefined ? {} : { personBar: personBar as never })
      ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
    expect(postAgentGreeting).not.toHaveBeenCalled();
    // The real pass, minted only by the mount, opens it.
    await expect(registry.invoke(ID, {}, { personBar: real })).resolves.toEqual({
      roomId: 'team',
      entryId: 'entry-1',
    });
  });

  it('never opens a person-bar capability with an account-owner pass', async () => {
    const personDoor = defineCapability({
      id: 'probe.person_door',
      title: 'A person door',
      description: 'A probe behind the person bar.',
      tier: 'act',
      area: null,
      areaNote: 'a probe',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      surfaces: {
        http: {
          method: 'post',
          path: '/api/probe',
          audience: 'person',
          callerBar: 'person',
          personCopy: { code: 'person_only', subject: 'the probe', agent: 'No agents.' },
        },
      },
      invoke: async () => ({ ok: true }),
    });
    const probe = composeRegistry([{ name: 'probe', capabilities: [personDoor] }], {
      logger: noopLogger,
    });
    await expect(
      probe.invoke('probe.person_door', {}, { personBar: accountOwnerPassed('person') })
    ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
  });

  it('shows the welcome to agents as closed: person-only, with no MCP tool', () => {
    const [entry] = registry.catalog().capabilities;
    expect(entry?.surfaces.http?.audience).toBe('person');
    expect(entry?.surfaces.mcp).toBeUndefined();
  });

  it('refuses at compose a bar without its sentences, and sentences without the bar', () => {
    const [welcome] = capabilities;
    const http = welcome!.surfaces.http!;
    const { accountOwnerCopy: _copy, ...bare } = http;
    const compose = (surface: typeof http) =>
      composeRegistry(
        [{ name: 'onboarding', capabilities: [{ ...welcome!, surfaces: { http: surface } }] }],
        { logger: noopLogger }
      );
    expect(() => compose(bare)).toThrow(/names its own sentences/);
    expect(() => compose({ ...http, callerBar: 'person' })).toThrow(
      /account-owner sentences but not the account-owner bar/
    );
  });
});
