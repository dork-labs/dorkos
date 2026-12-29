/**
 * The `mini-app` bar (`http.callerBar: 'mini-app'`, DOR-4978): who passes a mini app's own write
 * with login on, that it answers before the body is read, that a call below the mount needs its
 * proof for that door and that mini app, and what a capability behind it may declare. The bar's
 * own words, door by door, are in `extensions-write-binding.test.ts` and `extension-media.test.ts`.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apikey } from '@dorkos/db';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import { miniAppPassed } from '../../services/core/capabilities/context/mini-app-pass.js';
import {
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const URL = '/api/extensions/northwind-tool/data';
const dorkHome = mkdtempSync(path.join(tmpdir(), 'mini-app-bar-'));
afterAll(() => rmSync(dorkHome, { recursive: true, force: true }));

const get = vi.fn((id: string) => ({ id, manifest: { id, name: id, version: '1.0.0' } }));
const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: extensionDoorRoutes({ get } as never, { dorkHome }) },
]);

/** A real key in the same database as the owner's sign-in, so the gate verifies it. */
beforeAll(async () => {
  const now = new Date();
  const key = await defaultKeyHasher('made-up-key');
  const row = { id: 'key-made-up', referenceId: 'user-program', enabled: true };
  owner
    .db()
    .insert(apikey)
    .values({ ...row, key, createdAt: now, updatedAt: now })
    .run();
});

describe('a mini app’s own write, with login on', () => {
  it('takes the owner’s session, stamped by that mini app or not at all', async () => {
    expect((await owner.call('put', URL).send({ n: 1 })).status).toBe(200);
    const stamped = owner.call('put', URL).set('X-DorkOS-Extension', 'northwind-tool');
    expect((await stamped.send({ n: 2 })).status).toBe(200);
  });

  it('refuses a key, and the mini app’s name on it changes nothing: the name may only refuse', async () => {
    for (const stamp of [{}, { 'X-DorkOS-Extension': 'northwind-tool' }]) {
      get.mockClear();
      const res = await owner
        .call('put', URL)
        .set({ Cookie: '', Authorization: 'Bearer made-up-key', ...stamp })
        .send({ n: 3 });
      expect(res.status).toBe(403);
      expect(get).not.toHaveBeenCalled();
    }
  });

  it('refuses another mini app’s write before it reads the body', async () => {
    const res = await owner
      .call('put', '/api/extensions/northwind-tool/secrets/api_key')
      .set('X-DorkOS-Extension', 'other-tool')
      .send({ wrong: true });
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
  });
});

describe('below the mount', () => {
  const ran = vi.fn(async () => 'ran');
  const registry = composeRegistry(
    [
      {
        name: 'testapp',
        capabilities: [
          defineCapability({
            id: 'testapp.write',
            title: 'Made up',
            description: 'A made-up mini app write.',
            tier: 'act',
            area: null,
            areaNote: 'a test',
            input: z.object({ id: z.string() }),
            output: z.unknown(),
            surfaces: {
              http: {
                method: 'put',
                path: '/api/testapp/{id}',
                callerBar: 'mini-app',
                miniAppDoor: 'own-write',
              },
            },
            invoke: ran,
          }),
        ],
      },
    ],
    { logger: noopLogger }
  );

  it.each([
    ['no proof', {}],
    ['a person’s proof', { personBar: personBarPassed('person') }],
    ['this computer’s proof', { personBar: thisComputerPassed('person') }],
    ['a made-up proof', { miniAppPass: { door: 'own-write', appId: 'alpha' } as never }],
    ['another door’s proof', { miniAppPass: miniAppPassed('window', 'alpha') }],
    ['another mini app’s proof', { miniAppPass: miniAppPassed('own-write', 'beta') }],
  ])('refuses a call with %s', async (_what, context) => {
    await expect(
      registry.invoke('testapp.write', { id: 'alpha' }, context as never)
    ).rejects.toMatchObject({ payload: { code: 'NOT_ON_THIS_SURFACE' } });
    expect(ran).not.toHaveBeenCalled();
  });

  it('runs with the proof for its door and its mini app', async () => {
    const miniAppPass = miniAppPassed('own-write', 'alpha');
    await expect(registry.invoke('testapp.write', { id: 'alpha' }, { miniAppPass })).resolves.toBe(
      'ran'
    );
  });
});

describe('compose', () => {
  const http: Partial<HttpSurface> = {
    method: 'put',
    path: '/api/testapp/{id}',
    callerBar: 'mini-app',
    miniAppDoor: 'own-write',
  };
  const compose = (over: Partial<HttpSurface>, extra: object = {}, surfaces: object = {}) =>
    assertNarrowDeclarations({
      id: 'testapp.made',
      title: 'Made up',
      description: 'Made up.',
      tier: 'act',
      area: null,
      input: z.object({ id: z.string() }),
      output: z.unknown(),
      invoke: async () => 'ran',
      ...extra,
      surfaces: { http: { ...http, ...over }, ...surfaces },
    } as never);

  it('takes the bar with a door and the mini app in its path', () => {
    expect(() => compose({})).not.toThrow();
  });

  it.each([
    ['no door', { miniAppDoor: undefined }, {}, {}, /names its door/],
    ['a door off the list', { miniAppDoor: 'back' as never }, {}, {}, /names its door/],
    ['a door with no bar', { callerBar: undefined }, {}, {}, /mini-app/],
    ['no mini app in its path', { path: '/api/testapp' }, {}, {}, /names the mini app/],
    ['an audience', { audience: 'person' }, {}, {}, /no audience/],
    ['an MCP tool', {}, {}, { mcp: { name: 'made_up' } }, /no MCP surface/],
    ['a CLI verb', {}, {}, { cli: { path: ['made', 'up'] } }, /no CLI verb/],
    ['a mode that lets power down', {}, { network: 'lowers-power' }, {}, /./],
    [
      'a setting held on the window door',
      {
        miniAppDoor: 'window',
        stepUp: { kind: 'setting', subject: 'the secrets extensions hold' },
      },
      {},
      {},
      /only what its door may hold/,
    ],
    [
      'a confirm at a door that holds nothing',
      { miniAppDoor: 'forward-send', stepUp: { kind: 'hold' } },
      {},
      {},
      /only what its door may hold/,
    ],
  ] as [string, Partial<HttpSurface>, object, object, RegExp][])(
    'refuses %s',
    (_what, over, extra, surfaces, why) => {
      expect(() => compose(over, extra, surfaces)).toThrow(why);
    }
  );
});
