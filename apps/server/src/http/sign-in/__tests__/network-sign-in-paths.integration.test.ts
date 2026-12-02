/**
 * @vitest-environment node
 *
 * DOR-5598: signing a device in over your network answers on
 * `/api/network-sign-in/*`. Security's parity rows: each caller kind gets the
 * answer the path had before its rename, through the real `/api` chain and real
 * Better Auth, and the path before it is gone. {@link ANSWERS} was recorded from
 * that path at 32f830eb7e with this same harness.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, user } from '@dorkos/db';

import { createApiApp } from '../../api-chain.js';
import { mountBetterAuth } from '../../better-auth.js';
import { frontDoorListener } from '../../front-door.js';
import { mountNetworkSignIn } from '../network-sign-in.js';
import { env } from '../../../env.js';
import { initAgentIdentityService } from '../../../services/core/agent-identity/agent-identity-service.js';
import { networkSignInCookie } from '../../../services/core/auth/__tests__/network-test-sign-in.js';
import { getAuth, initAuth } from '../../../services/core/auth/index.js';
import { resetNetworkSignInForTests } from '../../../services/core/auth/sessions/network-sign-in-requests.js';
import { configManager, initConfigManager } from '../../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../../services/core/lifecycle/main-request-admission.js';
import { markIngress, type RequestIngress } from '../../../services/core/remote/ingress-mark.js';
import '../../../__tests__/wire-member-directory.js';
import '../../../startup/__tests__/wire-person-gate.js';

const INGRESS_HEADER = 'x-test-ingress';
const LOCAL = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${LOCAL}`;
const NETWORK: RequestIngress = 'wifi';
const target = swappableServer();

/** Every caller kind, and the headers it sends. */
const CALLERS: Record<string, () => Record<string, string>> = {
  'person at this computer': () => ({ cookie: localCookie }),
  agent: () => ({ 'x-dorkos-agent': agentToken }),
  program: () => ({ authorization: `Bearer ${apiKey}` }),
  'no session': () => ({}),
  'network device, signed in': () => ({ [INGRESS_HEADER]: NETWORK, cookie: networkCookie }),
  'network device, no session': () => ({ [INGRESS_HEADER]: NETWORK }),
  'network device, another site': () => ({
    [INGRESS_HEADER]: NETWORK,
    origin: 'https://elsewhere.example',
  }),
  'agent on the network': () => ({ [INGRESS_HEADER]: NETWORK, 'x-dorkos-agent': agentToken }),
  'program on the network': () => ({
    [INGRESS_HEADER]: NETWORK,
    authorization: `Bearer ${apiKey}`,
  }),
  'own tunnel': () => ({ [INGRESS_HEADER]: 'own-tunnel' }),
  'managed remote access': () => ({ [INGRESS_HEADER]: 'managed' }),
  relay: () => ({ [INGRESS_HEADER]: 'relay' }),
};

/** What each caller got before the rename: status and problem code. */
const ANSWERS: Record<string, Record<string, string>> = {
  start: {
    'person at this computer': '404 not_found',
    agent: '404 not_found',
    program: '404 not_found',
    'no session': '404 not_found',
    'network device, signed in': '200 -',
    'network device, no session': '200 -',
    'network device, another site': '403 origin_not_allowed',
    'agent on the network': '200 -',
    'program on the network': '200 -',
    'own tunnel': '404 not_found',
    'managed remote access': '404 not_found',
    relay: '404 not_found',
  },
  finish: {
    'person at this computer': '404 not_found',
    agent: '404 not_found',
    program: '404 not_found',
    'no session': '404 not_found',
    'network device, signed in': '401 unauthenticated',
    'network device, no session': '401 unauthenticated',
    'network device, another site': '403 origin_not_allowed',
    'agent on the network': '401 unauthenticated',
    'program on the network': '401 unauthenticated',
    'own tunnel': '404 not_found',
    'managed remote access': '404 not_found',
    relay: '404 not_found',
  },
};

let agentToken = '';
let localCookie = '';
let networkCookie = '';
let apiKey = '';
let home = '';

/** One caller's answer: `status code`. */
async function answerOf(at: string, caller: string): Promise<string> {
  const res = await request(target.server)
    .post(at)
    .set({ host: LOCAL, origin: ORIGIN, ...CALLERS[caller]!() })
    .send({ requestId: 'none', code: 'none' });
  const code = (res.body as { code?: unknown } | undefined)?.code;
  return `${res.status} ${typeof code === 'string' ? code : '-'}`;
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-network-sign-in-paths-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: true });
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  agentToken = await initAgentIdentityService(db).mint({
    agentPath: '/agents/scout',
    displayName: 'Scout',
  });
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => {
      mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 });
      mountNetworkSignIn(early, getAuth()!);
    },
  });
  const chain = frontDoorListener(app);
  target.mount((req, res) => {
    const via = req.headers[INGRESS_HEADER];
    if (typeof via === 'string') markIngress(req, via as never);
    chain(req, res);
  });
  const signUp = await request(target.server)
    .post('/api/auth/sign-up/email')
    .set({ host: LOCAL, origin: ORIGIN })
    .send({
      email: 'owner' + '@' + 'dork.test',
      password: 'correct-horse-battery-staple',
      name: 'Owner',
    });
  expect(signUp.status).toBe(200);
  localCookie = ((signUp.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  networkCookie = await networkSignInCookie(getAuth()!, LOCAL);
  const ownerId = db.select().from(user).get()!.id;
  apiKey = (await getAuth()!.api.createApiKey({ body: { userId: ownerId, name: 'parity' } })).key;
});

beforeEach(() => resetNetworkSignInForTests());
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the network sign-in paths', () => {
  it.each(['start', 'finish'])('%s answers every caller kind as before', async (step) => {
    const now: Record<string, string> = {};
    for (const caller of Object.keys(CALLERS)) {
      now[caller] = await answerOf(`/api/network-sign-in/${step}`, caller);
    }
    expect(now).toEqual(ANSWERS[step]);
  });

  it.each(['start', 'finish'])('the %s path before it is gone for everyone', async (step) => {
    const gone = `/api/wifi-sign-in/${step}`;
    expect(await answerOf(gone, 'person at this computer')).toBe('404 not_found');
    // With no session the gate answers first, as on any path nothing claims: no
    // request is opened and no cookie is set.
    for (const caller of ['network device, no session', 'network device, signed in']) {
      const res = await request(target.server)
        .post(gone)
        .set({ host: LOCAL, origin: ORIGIN, ...CALLERS[caller]!() })
        .send({ requestId: 'none', code: 'none' });
      expect([401, 404]).toContain(res.status);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.body).not.toHaveProperty('requestId');
    }
  });
});
