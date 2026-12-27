/**
 * @vitest-environment node
 *
 * DOR-4982 (A5): eight actions named a verb at the end of their path and now
 * name a thing. Security's parity rows: on the new path, a person, an agent, a
 * program key, a network device and a caller with no session each get the answer
 * the old path gave, through the real `/api` chain, real Better Auth and the
 * real routes. {@link ANSWERS} was recorded from the old paths at the base
 * commit (54ee7116b2) with this same harness, then pinned here for the new ones.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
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
import { classifyRequest } from '../../lib/request-classifier.js';
import { currentServerRole } from '../../lib/server-role.js';
import { withRegistrationCaller } from '../../services/core/auth/registration-policy.js';
import { composeRegistry, type CapabilityDeps } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../../routes/capability-http.js';
import { mcpDomain } from '../../services/mesh/mcp-capabilities.js';
import { connectionOwnerDomain } from '../../services/connectors/resources/owner-capabilities.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import {
  mountComputerRoutes,
  withComputerPrecheck,
  type ComputerRoutesService,
} from '../../routes/computers.js';
import { computerDoorDomain } from '../../services/core/runtime-doors/agent-computer-capabilities.js';
import { env } from '../../env.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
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
  ['POST /api/agents/a1/mcp-servers/s1/enable', 'PUT /api/agents/a1/mcp-servers/s1/enabled'],
  ['POST /api/agents/a1/mcp-servers/s1/disable', 'DELETE /api/agents/a1/mcp-servers/s1/enabled'],
  ['POST /api/agents/a1/mcp-servers/s1/test', 'POST /api/agents/a1/mcp-servers/s1/checks'],
  ['POST /api/connectors/connections/c1/remove', 'DELETE /api/connectors/connections/c1/listing'],
  ['POST /api/sessions/not-a-chat/tasks/t1/stop', 'DELETE /api/sessions/not-a-chat/tasks/t1'],
  ['POST /api/computers/start', 'PUT /api/computers/running'],
  ['POST /api/computers/stop', 'DELETE /api/computers/running'],
  ['POST /api/computers/sign-in', 'POST /api/computers/sign-in-window'],
] as const;

type Caller = 'person' | 'agent' | 'program' | 'lan' | 'no session';

/** Callers beyond the parity five, for the agent computer's doors. */
type VmCaller =
  | Caller
  | 'lan, no session'
  | 'not the owner'
  | 'not the owner, on lan'
  | 'agent, on lan'
  | 'program, on lan';
const CALLERS: readonly Caller[] = ['person', 'agent', 'program', 'lan', 'no session'];

const MCP_WRITE: Record<Caller, string> = {
  person: '200 -',
  agent: '200 -',
  program: '200 -',
  lan: '403 not_from_network',
  'no session': '401 AUTH_REQUIRED',
};
const REMOVE_LISTING: Record<Caller, string> = {
  person: '403 person_only',
  agent: '403 person_only',
  program: '403 person_only',
  lan: '403 not_from_network',
  'no session': '401 AUTH_REQUIRED',
};
const STOP_TASK: Record<Caller, string> = {
  person: '400 invalid_request',
  agent: '403 person_only',
  program: '403 person_only',
  lan: '400 invalid_request',
  'no session': '401 AUTH_REQUIRED',
};
const COMPUTER: Record<Caller, string> = {
  person: '200 -',
  agent: '403 person_only',
  program: '403 person_only',
  lan: '200 -',
  'no session': '401 AUTH_REQUIRED',
};

/** What the old path answered each caller at the base commit: status and problem code. */
const ANSWERS: Record<string, Record<Caller, string>> = {
  'POST /api/agents/a1/mcp-servers/s1/enable': MCP_WRITE,
  'POST /api/agents/a1/mcp-servers/s1/disable': MCP_WRITE,
  'POST /api/agents/a1/mcp-servers/s1/test': MCP_WRITE,
  'POST /api/connectors/connections/c1/remove': REMOVE_LISTING,
  'POST /api/sessions/not-a-chat/tasks/t1/stop': STOP_TASK,
  'POST /api/computers/start': COMPUTER,
  'POST /api/computers/stop': COMPUTER,
  'POST /api/computers/sign-in': COMPUTER,
};

/** The doors' services: every write answers, so a caller let through is a 200 or 204. */
const mcpService = {
  enable: vi.fn(async () => []),
  disable: vi.fn(async () => []),
  test: vi.fn(async () => ({ ok: true })),
};
const computer = {
  status: vi.fn(),
  create: vi.fn(),
  start: vi.fn(async () => STATUS),
  stop: vi.fn(async () => STATUS),
  signIn: vi.fn(async () => STATUS),
  session: vi.fn(),
  frame: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  input: vi.fn(),
} as unknown as ComputerRoutesService;
const STATUS = {
  id: 'local',
  name: 'Agent computer',
  supported: true,
  phase: 'ready',
  generation: 1,
  ready: true,
};

/** The real chain and Better Auth, with the renamed routes' real doors behind it. */
function buildApp(): RequestListener {
  const deps = {
    logger: noopLogger,
    mcpDeps: { service: mcpService, agents: {} },
    connectionOwnerDeps: { lifecycle: { remove: vi.fn() } },
  } as unknown as CapabilityDeps;
  const domains = [mcpDomain, connectionOwnerDomain, turnControlDomain, computerDoorDomain];
  const registry = composeRegistry(domains, deps);
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  // The agent computer's doors are capabilities now (DOR-4978): mounting its routes hands the
  // doors the same computer, and the `computers` precheck reads it, as `http/hono-api.ts` wires.
  const computers = new Hono<ApiEnv>();
  mountComputerRoutes(computers, computer);
  app.route(
    '/',
    createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: domains.flatMap((domain) => domain.capabilities),
      ports: withComputerPrecheck({}),
    })
  );
  app.route('/', computers);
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
let strangerCookie = '';
let strangerNetworkCookie = '';
let apiKey = '';
let home = '';

/** The headers one caller sends. */
function headersOf(caller: VmCaller): Record<string, string> {
  const base = { host: LOCAL, origin: ORIGIN, 'x-client-id': 'web-tab-a' };
  const network = { [INGRESS_HEADER]: 'lan' satisfies RequestIngress };
  switch (caller) {
    case 'person':
      return { ...base, cookie: localCookie };
    case 'agent':
      return { ...base, 'x-dorkos-agent': agentToken };
    case 'program':
      return { ...base, authorization: `Bearer ${apiKey}` };
    case 'lan':
      return { ...base, ...network, cookie: networkCookie };
    case 'no session':
      return base;
    case 'lan, no session':
      return { ...base, ...network };
    case 'not the owner':
      return { ...base, cookie: strangerCookie };
    case 'not the owner, on lan':
      return { ...base, ...network, cookie: strangerNetworkCookie };
    case 'agent, on lan':
      return { ...base, ...network, 'x-dorkos-agent': agentToken };
    case 'program, on lan':
      return { ...base, ...network, authorization: `Bearer ${apiKey}` };
  }
}

/** One caller's answer at one route: `status code`. */
async function answerOf(line: string, caller: VmCaller): Promise<string> {
  const [method, at] = line.split(' ') as [string, string];
  // An agent on this computer calls with its token alone, so it meets the doors'
  // own bars with login off; every other caller is judged with login on.
  configManager.set('auth', { enabled: !caller.startsWith('agent') });
  const res = await request(target.server)
    [method.toLowerCase() as 'post' | 'put' | 'delete'](at)
    .set(headersOf(caller))
    .send({});
  const code = (res.body as { code?: unknown } | undefined)?.code;
  return `${res.status} ${typeof code === 'string' ? code : '-'}`;
}

/** Sign a person in on one route, the way a sign-in by code does, and return the cookie. */
async function signInAs(userId: string, ingress: RequestIngress): Promise<string> {
  const requestClass = classifyRequest(
    { headers: { host: LOCAL }, peerAddress: '127.0.0.1', ingress },
    currentServerRole()
  );
  const { headers } = await withRegistrationCaller(requestClass, () =>
    getAuth()!.api.signInCheckedAccount({
      body: { userId },
      headers: new Headers(),
      returnHeaders: true,
    })
  );
  return headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
}

beforeAll(async () => {
  // The paths are the subject here, so the key's level never answers first.
  everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-renamed-verb-paths-'));
  initConfigManager(home);
  // Login on: a request with no session is nobody; the person proves a sign-in.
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
  // A second account on this computer: signed in, but not its owner.
  db.insert(user)
    .values({ id: 'stranger', name: 'Stranger', email: 'stranger' + '@' + 'dork.test' })
    .run();
  strangerCookie = await signInAs('stranger', 'direct');
  strangerNetworkCookie = await signInAs('stranger', 'lan');
});

afterAll(() => {
  installProgramReach(null);
  fs.rmSync(home, { recursive: true, force: true });
});

describe('the renamed paths answer every caller as the old paths did', () => {
  it.each(RENAMES)('%s is now %s', async (_old, renamed) => {
    const now: Record<string, string> = {};
    for (const caller of CALLERS) now[caller] = await answerOf(renamed, caller);
    expect(now).toEqual(ANSWERS[_old]);
  });

  it.each(RENAMES)('%s is gone: a person who passes every gate gets the API 404', async (old) => {
    expect(await answerOf(old, 'person')).toBe('404 not_found');
    // The computer group refuses anyone but the owner before it routes, so an
    // agent is refused there before the 404; everywhere else it is the 404 too.
    expect(await answerOf(old, 'agent')).toBe(
      old.includes('/api/computers/') ? '403 person_only' : '404 not_found'
    );
  });
});

/** The agent computer's doors: owner-only from anywhere, and never to a caller with no session. */
const VM_DOORS = [
  'PUT /api/computers/running',
  'DELETE /api/computers/running',
  'POST /api/computers/sign-in-window',
] as const;

describe('the agent computer doors', () => {
  it.each(VM_DOORS)('%s refuses a network device with no session', async (door) => {
    expect(await answerOf(door, 'lan, no session')).toBe('401 AUTH_REQUIRED');
  });

  it.each(VM_DOORS)('%s refuses a signed-in person who is not the owner', async (door) => {
    expect(await answerOf(door, 'not the owner')).toMatch(/^403 /);
    expect(await answerOf(door, 'not the owner, on lan')).toMatch(/^403 /);
  });

  it.each(VM_DOORS)(
    '%s refuses an agent and a program, at this computer and on the network',
    async (door) => {
      // A program gets the door's own refusal on both routes. An agent's token alone
      // is no session on the network, so the gate refuses it there before the door does.
      expect(await answerOf(door, 'program')).toBe('403 person_only');
      expect(await answerOf(door, 'program, on lan')).toBe('403 person_only');
      expect(await answerOf(door, 'agent')).toBe('403 person_only');
      expect(await answerOf(door, 'agent, on lan')).toBe('401 AUTH_REQUIRED');
    }
  );

  it.each(VM_DOORS)('%s lets the signed-in owner on a network device in', async (door) => {
    expect(await answerOf(door, 'lan')).toBe('200 -');
  });
});
