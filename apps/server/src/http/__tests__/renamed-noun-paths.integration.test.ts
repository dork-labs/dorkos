/**
 * @vitest-environment node
 *
 * DOR-4982 (A5), the second set: signing out everywhere else and finishing an
 * approvals passkey named an action at the end of their path, and now name a
 * thing. Security's parity rows: on the new path, a person, an agent, a
 * program key, a device on the network and a caller with no session each get
 * the answer the old path gave, through the real `/api` chain, real Better
 * Auth and the real routes, holds included. {@link ANSWERS} was recorded from
 * the old paths at the base commit (02434369d8) with this same harness, then
 * pinned here for the new ones.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, user } from '@dorkos/db';

import type { ApiEnv } from '../api-chain.js';
import { createApiApp } from '../api-chain.js';
import { initAgentIdentityService } from '../../services/core/agent-identity/agent-identity-service.js';
import { frontDoorListener } from '../front-door.js';
import { mountBetterAuth } from '../better-auth.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { getAuth, initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress, type RequestIngress } from '../../services/core/remote/ingress-mark.js';
import { networkSignInCookie } from '../../services/core/auth/__tests__/network-test-sign-in.js';
import { createDevicesRoutes } from '../../routes/devices.js';
import {
  createSessionRelayRoutes,
  type SessionRelayRouteDeps,
} from '../../routes/session-relay.js';
import { PasskeyEnrolment } from '../../services/core/session-relay/passkeys/passkey-enrolment.js';
import { env } from '../../env.js';
import '../../__tests__/wire-member-directory.js';
import '../../startup/__tests__/wire-person-gate.js';

const INGRESS_HEADER = 'x-test-ingress';
const LOCAL = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${LOCAL}`;
const EMAIL = 'owner' + '@' + 'dork.test';
const PASSWORD = 'correct-horse-battery-staple';
const target = swappableServer();

/** Each renamed route, old and new, as a concrete request. */
const RENAMES = [
  ['POST /api/devices/sign-out-all', 'DELETE /api/devices/sessions'],
  ['POST /api/session-relay/passkeys/finish', 'POST /api/session-relay/passkeys/registrations'],
] as const;

type Caller = 'person' | 'agent' | 'program' | 'wifi' | 'no session' | 'person, by tunnel';
const CALLERS: readonly Caller[] = [
  'person',
  'agent',
  'program',
  'wifi',
  'no session',
  'person, by tunnel',
];

/** What the old path answered each caller at the base commit: status and problem code. */
const ANSWERS: Record<string, Record<Caller, string>> = {
  // The person's sign-out is held for "Confirm it's you"; a direct sign-in's
  // cookie is no sign-in through a tunnel, so the gate refuses it there.
  'POST /api/devices/sign-out-all': {
    person: '428 step_up_required',
    agent: '403 person_only',
    program: '403 person_only',
    wifi: '403 not_from_network',
    'no session': '401 AUTH_REQUIRED',
    'person, by tunnel': '401 AUTH_REQUIRED',
  },
  // No session is needed by design; the loopback bar and the enrol statement
  // decide. With no statement live, every caller the bar lets in is refused
  // the same way.
  'POST /api/session-relay/passkeys/finish': {
    person: '400 invalid_request',
    agent: '403 operator_only',
    program: '400 invalid_request',
    wifi: '403 not_from_network',
    'no session': '400 invalid_request',
    'person, by tunnel': '403 operator_only',
  },
};

/** The relay's seams: linked to no hub, with no passkey being added. */
const relayDeps = {
  isHub: () => false,
  enabled: () => true,
  ownerExists: () => true,
  readPin: () => null,
  updatePin: vi.fn(async () => null),
  clearPin: vi.fn(),
  closeRelay: vi.fn(),
  dial: { connected: () => false, keepUp: vi.fn(), homeProblem: () => null },
  link: vi.fn(),
  suggestedName: () => 'Studio Mac',
  checkPassword: vi.fn(async () => 'required'),
  presence: () => ({ active: false, devices: [] }),
  devices: () => [],
  passkeys: {
    readKeys: () => null,
    keysUnreadable: () => false,
    addKey: vi.fn(),
    removeKey: vi.fn(),
    removeDamaged: vi.fn(),
    enrolment: new PasskeyEnrolment(() => new Date()),
    audit: { owner: () => null, recordAudit: vi.fn() },
  },
} as unknown as SessionRelayRouteDeps;

/** The real chain and Better Auth, with the renamed routes' real groups behind it. */
function buildApp(): RequestListener {
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  const groups = new Hono<ApiEnv>();
  groups.route('/api/devices', createDevicesRoutes());
  groups.route('/api/session-relay', createSessionRelayRoutes(relayDeps));
  app.route('/', groups);
  const chain = frontDoorListener(app);
  return (req, res) => {
    const via = req.headers[INGRESS_HEADER];
    if (typeof via === 'string') markIngress(req, via as never);
    chain(req, res);
  };
}

let agentToken = '';
let localCookie = '';
let networkCookie = '';
let apiKey = '';
let home = '';

/** The headers one caller sends. */
function headersOf(caller: Caller): Record<string, string> {
  const base = {
    host: LOCAL,
    origin: ORIGIN,
    'x-client-id': 'web-tab-a',
    'content-type': 'application/json',
  };
  switch (caller) {
    case 'person':
      return { ...base, cookie: localCookie };
    case 'agent':
      return { ...base, 'x-dorkos-agent': agentToken };
    case 'program':
      return { ...base, authorization: `Bearer ${apiKey}` };
    case 'wifi':
      return { ...base, [INGRESS_HEADER]: 'wifi' satisfies RequestIngress, cookie: networkCookie };
    case 'no session':
      return base;
    case 'person, by tunnel':
      return {
        ...base,
        [INGRESS_HEADER]: 'own-tunnel' satisfies RequestIngress,
        cookie: localCookie,
      };
  }
}

/** One caller's answer at one route: `status code`. */
async function answerOf(line: string, caller: Caller): Promise<string> {
  const [method, at] = line.split(' ') as [string, string];
  // An agent on this computer calls with its token alone, so it meets the routes'
  // own bars with login off; every other caller is judged with login on.
  configManager.set('auth', { enabled: caller !== 'agent' });
  const res = await request(target.server)
    [method.toLowerCase() as 'post' | 'delete'](at)
    .set(headersOf(caller))
    .send({});
  const code = (res.body as { code?: unknown } | undefined)?.code;
  return `${res.status} ${typeof code === 'string' ? code : '-'}`;
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-renamed-noun-paths-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: true });
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  agentToken = await initAgentIdentityService(db).mint({
    agentPath: '/agents/scout',
    displayName: 'Scout',
  });
  target.mount(buildApp());
  const signUp = await request(target.server)
    .post('/api/auth/sign-up/email')
    .set({ host: LOCAL, origin: ORIGIN })
    .send({ email: EMAIL, password: PASSWORD, name: 'Owner' });
  expect(signUp.status).toBe(200);
  localCookie = ((signUp.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  networkCookie = await networkSignInCookie(getAuth()!, LOCAL);
  const ownerId = db.select().from(user).get()!.id;
  apiKey = (await getAuth()!.api.createApiKey({ body: { userId: ownerId, name: 'parity' } })).key;
});

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the renamed paths answer every caller as the old paths did', () => {
  it.each(RENAMES)('%s is now %s', async (old, renamed) => {
    const now: Record<string, string> = {};
    for (const caller of CALLERS) now[caller] = await answerOf(renamed, caller);
    expect(now).toEqual(ANSWERS[old]);
  });
});

describe('the old paths are gone on every listener', () => {
  it.each(RENAMES)('%s answers the API 404 to anyone the gate lets through', async (old) => {
    for (const caller of ['person', 'agent', 'program'] as const) {
      expect(await answerOf(old, caller), caller).toBe('404 not_found');
    }
    // From the network the central list refuses the whole relay group first.
    expect(await answerOf(old, 'wifi')).toBe(
      old.includes('/session-relay/') ? '403 not_from_network' : '404 not_found'
    );
    // With no sign-in here the gate refuses first: the old path is no exemption now.
    expect(await answerOf(old, 'no session')).toBe('401 AUTH_REQUIRED');
    expect(await answerOf(old, 'person, by tunnel')).toBe('401 AUTH_REQUIRED');
  });
});
