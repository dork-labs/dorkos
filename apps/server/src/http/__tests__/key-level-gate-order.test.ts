/**
 * Where the gate for a program's key sits (`lib/program-reach/key-level-gate.ts`,
 * DOR-5325): behind the capability mount and ahead of every hand-written change,
 * read from the real app's own route list with every group mounted.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Read when `env.ts` loads: the test groups are in the baseline, so they mount here too.
vi.hoisted(() => {
  process.env.DORKOS_TEST_RUNTIME = 'true';
});

import { HELD_READS, keyLevelGate } from '../../lib/program-reach/key-level-gate.js';
import {
  assertNoCapabilityRouteCollisions,
  honoPath,
  mountedCapabilities,
  routeKey,
} from '../../routes/capability-http.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createHonoApi, type HonoApiDeps } from '../hono-api.js';
import { routeCensus } from '../route-census/census.js';
import { ANSWERS_AHEAD, STEPS_AHEAD } from './ahead-of-key-gate.js';
import { serveProgramKeys } from './program-keys.js';

/**
 * A stand-in for any service: every field is one, and so is every answer. Read
 * as text it is empty, and so it is as a list.
 */
function anything(): never {
  const target = () => anything();
  return new Proxy(target, {
    get: (_target, key) => {
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return () => [][Symbol.iterator]();
      if (key === 'then' || typeof key === 'symbol') return undefined;
      return anything();
    },
  }) as never;
}

describe('where the key gate sits', () => {
  let app: ReturnType<typeof createHonoApi>;
  let close: () => void = () => {};
  const home = mkdtempSync(path.join(tmpdir(), 'dorkos-gate-order-'));
  beforeAll(async () => {
    initConfigManager(home);
    close = await serveProgramKeys([]);
    // Every group the app can mount is asked for by name, so each one is on.
    const deps = new Proxy({} as HonoApiDeps, {
      get: (_target, key) => {
        if (key === 'marketplaceOff') return undefined;
        // The build reads this list to check the mount's policies, which are not under test.
        if (key === 'capabilities') return { capabilities: [] };
        return anything();
      },
    });
    app = createHonoApi({ admission: anything(), deps });
  });
  afterAll(() => {
    close();
    rmSync(home, { recursive: true, force: true });
  });

  it('is judged on the whole app', () => {
    const baseline = path.resolve(__dirname, 'route-census.baseline.json');
    const { routes } = JSON.parse(readFileSync(baseline, 'utf8')) as { routes: string[] };
    const have = new Set(routeCensus(app as never).routes);
    // A booted test server adds groups of its own under `/api/test`;
    // `contract/program-keys-hand-routes.contract.test.ts` sweeps those.
    const missing = routes.filter((route) => !have.has(route) && !route.includes(' /api/test/'));
    expect(missing).toEqual([]);
  });

  it('is mounted once, on every path', () => {
    const gates = app.routes.filter((route) => route.handler === keyLevelGate);
    expect(gates.map(({ method, path: at }) => `${method} ${at}`)).toEqual(['ALL /*']);
  });

  it('is the only middleware the start-up check lets sit behind the mount with no row', () => {
    const at = app.routes.findIndex((route) => route.handler === keyLevelGate);
    expect(() => assertNoCapabilityRouteCollisions(app, mountedCapabilities())).not.toThrow();
    // The same method, path and place, but another handler.
    const other = {
      ...app.routes[at]!,
      handler: async (_c: unknown, next: () => unknown) => next(),
    };
    const routes = [...app.routes.slice(0, at + 1), other as never, ...app.routes.slice(at + 1)];
    expect(() => assertNoCapabilityRouteCollisions({ routes }, mountedCapabilities())).toThrow(
      /skips middleware ALL \/\*/
    );
  });

  it('has only the mount and the named doors ahead of it', () => {
    const at = app.routes.findIndex((route) => route.handler === keyLevelGate);
    const mounted = new Set(
      mountedCapabilities().map(({ surfaces }) =>
        routeKey(surfaces.http!.method, honoPath(surfaces.http!.path))
      )
    );
    const ahead = new Set(
      app.routes
        .slice(0, at)
        // The chain's own steps are on every path and serve nothing; reads pass the gate.
        .filter((route) => route.path !== '/*' && route.method !== 'GET')
        .filter((route) => !mounted.has(routeKey(route.method, route.path)))
        .map((route) => `${route.method} ${route.path}`)
    );
    expect([...ahead].sort()).toEqual(
      [...Object.keys(ANSWERS_AHEAD), ...Object.keys(STEPS_AHEAD)].sort()
    );
  });

  it('has every read it holds behind it', () => {
    const at = app.routes.findIndex((route) => route.handler === keyLevelGate);
    for (const door of Object.keys(HELD_READS)) {
      const first = app.routes.findIndex((route) => `${route.method} ${route.path}` === door);
      expect(first, door).toBeGreaterThan(at);
    }
  });

  it('has every capability on the mount ahead of it, so none gets two answers', () => {
    const at = app.routes.findIndex((route) => route.handler === keyLevelGate);
    const behind = new Set(app.routes.slice(at).map((route) => routeKey(route.method, route.path)));
    const late = mountedCapabilities()
      .map(({ surfaces }) => routeKey(surfaces.http!.method, honoPath(surfaces.http!.path)))
      .filter((key) => behind.has(key));
    expect(late).toEqual([]);
  });
});
