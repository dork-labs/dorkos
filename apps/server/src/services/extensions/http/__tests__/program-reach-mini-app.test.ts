/**
 * A mini app's own routes, for a program's key (spec `send-to-an-agent` §8.7,
 * DOR-5325), through the real `/api` chain, the app's real fetch handler and the
 * real proxy to a service this file runs: the person's only for a key with `own`
 * reach. With `all` reach a key reads at any level and does the rest at Full autonomy.
 */
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../../../http/__tests__/program-keys.js';
import { keyLevelGate } from '../../../../lib/program-reach/key-level-gate.js';
import { installPrograms } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { assessPerson } from '../../../../lib/http/person-bar.js';
import { ExtensionSecretStore } from '../../../../lib/secret-store/extension-secrets.js';
import { createExtensionApiRoutes } from '../../../../routes/extension-api.js';
import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { markIngress, type RequestIngress } from '../../../core/remote/ingress-mark.js';
import { setExtensionPersonBar } from '../../inbox/extension-inbox-context.js';
import { createFetchHandler } from '../fetch-handler.js';
import { firstAnswer } from '../extension-http.js';
import { createProxyHandler } from '../extension-proxy.js';

const APP = 'made-up-app';
const ITEMS = `/api/ext/${APP}/items`;
const WAYS = ['direct', 'own-tunnel', 'managed'] as const;
const target = swappableServer();
useProgramKeys(
  ['read', 'full', 'all', 'all-ask', 'all-act', 'all-full'].map((name) => ({
    bearer: `made-up-${name}`,
    keyId: `key-${name}`,
    userId: 'owner-1',
  }))
);
let home: string;
let upstream: http.Server;
/** What reached the outside service, and the app's own code. */
let reached: string[] = [];
let via: RequestIngress = 'direct';

beforeAll(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'program-reach-app-'));
  initConfigManager(path.join(home, 'config'));
  setExtensionPersonBar(assessPerson);
  await new ExtensionSecretStore(APP, home).set('api_key', 'made-up-secret');
  upstream = http.createServer((req, res) => {
    reached.push(`service ${req.method}`);
    res.setHeader('content-type', 'application/json').end('{}');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { port } = upstream.address() as AddressInfo;
  const proxy = createProxyHandler(
    APP,
    {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      authHeader: 'Authorization',
      authType: 'Bearer',
      authSecret: 'api_key',
    },
    home
  );
  const app = createFetchHandler(
    'Made up',
    async (req) => {
      reached.push(`app ${req.method}`);
      return Response.json({});
    },
    APP
  );
  const listener = honoGroupListener(
    {
      path: '/api/ext',
      routes: createExtensionApiRoutes({
        getServerHandler: (id: string) => (id === APP ? firstAnswer(proxy, app) : null),
      }),
    },
    // Where `http/hono-api.ts` mounts it: after the chain, ahead of the hand groups.
    { before: keyLevelGate }
  );
  target.mount((req, res) => {
    if (via !== 'direct') markIngress(req, via);
    listener(req, res);
  });
});
const levelJson = (level: keyof typeof PROGRAM_LEVELS) => JSON.stringify(PROGRAM_LEVELS[level]);
/** The keys above with their rows, one of them saved for the command line when named. */
const install = (savedKeyId?: string) =>
  installPrograms(
    [
      { id: 'key-read', row: { reach: 'own' } },
      { id: 'key-full', row: { reach: 'own', levelJson: levelJson('Full autonomy') } },
      { id: 'key-all', row: { reach: 'all' } },
      { id: 'key-all-ask', row: { reach: 'all', levelJson: levelJson('Ask first') } },
      { id: 'key-all-act', row: { reach: 'all', levelJson: levelJson('Act') } },
      { id: 'key-all-full', row: { reach: 'all', levelJson: levelJson('Full autonomy') } },
    ],
    [],
    savedKeyId
  );
beforeEach(() => {
  reached = [];
  via = 'direct';
  install();
});
afterEach(() => installProgramReach(null));
afterAll(async () => {
  upstream.close();
  await once(upstream, 'close');
  rmSync(home, { recursive: true, force: true });
});

/** One call to the app's own route, and one through its proxy. */
async function callBoth(name: string) {
  const key = { Authorization: `Bearer made-up-${name}` };
  return [
    await request(target.server).post(ITEMS).set(key).send({}),
    await request(target.server).delete(`/api/ext/${APP}/proxy/items/1`).set(key),
  ];
}

describe.each([false, true])('a mini app’s routes, login on: %s', (login) => {
  beforeEach(() => configManager.set('auth', { enabled: login }));

  it.each(WAYS)('are the person’s only for a key with own reach: %s', async (ingress) => {
    via = ingress;
    for (const name of ['read', 'full']) {
      for (const refused of await callBoth(name)) {
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('person_only');
      }
    }
    expect(reached).toEqual([]);
  });

  it.each(WAYS)('answer a key with all reach by its level: %s', async (ingress) => {
    via = ingress;
    for (const name of ['all', 'all-ask', 'all-act']) {
      for (const refused of await callBoth(name)) {
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('forbidden');
      }
    }
    expect(reached).toEqual([]);
    for (const name of ['all', 'all-full']) {
      const key = { Authorization: `Bearer made-up-${name}` };
      expect((await request(target.server).get(ITEMS).set(key)).status).toBe(200);
      expect((await request(target.server).head(ITEMS).set(key)).status).toBe(200);
    }
    expect(reached).toEqual(['app GET', 'app HEAD', 'app GET', 'app HEAD']);
    reached = [];
    for (const answered of await callBoth('all-full')) expect(answered.status).toBe(200);
    expect(reached).toEqual(['app POST', 'service DELETE']);
  });

  it('answer the command line’s saved key at this computer only', async () => {
    install('key-all');
    for (const ingress of ['own-tunnel', 'managed'] as const) {
      via = ingress;
      for (const refused of await callBoth('all')) expect(refused.status).toBe(403);
    }
    expect(reached).toEqual([]);
    via = 'direct';
    for (const answered of await callBoth('all')) expect(answered.status).toBe(200);
  });
});

it('a mini app’s routes stay open to the person', async () => {
  configManager.set('auth', { enabled: false });
  expect((await request(target.server).post(ITEMS).send({})).status).toBe(200);
  expect(reached).toEqual(['app POST']);
});
