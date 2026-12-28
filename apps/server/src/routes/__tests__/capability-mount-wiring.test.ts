/**
 * What the server checks about the capability mount when it builds the app
 * (`http/hono-api.ts`): every declared precheck is wired, and each
 * {@link SKIPPABLE_MIDDLEWARE} row covers as many middlewares as it states.
 *
 * The full app here is `composeFrontDoor` with every optional group handed a
 * stand-in, since building a group only closes over what it reads. It counts as
 * the full app because its routes equal the committed census, which
 * `http/__tests__/route-census.test.ts` holds equal to a booted server's.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';

import censusBaseline from '../../http/__tests__/route-census.baseline.json' with { type: 'json' };
import { censusProblems, routeCensus } from '../../http/route-census/census.js';
import { composeFrontDoor, type HonoApiDeps } from '../../http/hono-api.js';
import { COMPUTER_READS_PORTS } from '../../http/__tests__/computer-reads-registry.js';
import { initAuth } from '../../services/core/auth/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import {
  assertNoCapabilityRouteCollisions,
  createCapabilityHttpRoutes,
  mountedCapabilities,
  skippedMiddlewareCounts,
} from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';
import '../../__tests__/wire-member-directory.js';

// The census is a test server's, which mounts `/api/test` and an agent computer's paths.
vi.hoisted(() => {
  process.env.DORKOS_TEST_RUNTIME = 'true';
});

let home = '';
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-mount-wiring-'));
  initConfigManager(home);
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

/**
 * Stands in for anything a route group reads: every field and every call is another one, it
 * reads as a word where text is wanted, and it lists nothing.
 */
const standIn: never = new Proxy(() => undefined, {
  get: (_target, key) => {
    if (key === Symbol.toPrimitive) return () => 'stand-in';
    if (key === Symbol.iterator) return () => [][Symbol.iterator]();
    return typeof key === 'symbol' || key === 'then' ? undefined : standIn;
  },
  apply: () => standIn,
}) as never;

/** Every bar's policy, and no precheck. */
const BARS: CapabilityDoorPorts = { ...COMPUTER_READS_PORTS, connectorProgram: standIn };

const PORTS: CapabilityDoorPorts = {
  ...BARS,
  prechecks: { 'connector-store': () => undefined },
};

/** The full app, over every capability DorkOS declares. */
function fullApp(ports: CapabilityDoorPorts = PORTS) {
  const real: HonoApiDeps = {
    capabilities: composeCapabilityRegistryForDocs(),
    capabilityPorts: ports,
  };
  const deps = new Proxy(real, {
    get: (target, key) => (key in target ? target[key as keyof HonoApiDeps] : standIn),
  });
  return composeFrontDoor(new MainRequestAdmission(), deps);
}

describe('what the server checks when it builds the app', () => {
  it('refuses to start when a declared precheck is not wired', () => {
    expect(() => fullApp(BARS)).toThrow(/connectors\.\S+ \(connector-store\).* declare a precheck/);
    expect(() => fullApp()).not.toThrow();
  });

  it('refuses to start when a skip row covers more middleware than it states', () => {
    const running = mountedCapabilities().filter(({ id }) => id === 'audit.running_chats');
    const key = 'GET /api/sessions/running skips ALL /api/sessions/:id/*';
    /** The mount, then `count` middlewares on the row's pattern. */
    const withGuards = (count: number) => {
      const app = new Hono();
      app.use('/api/sessions/:id/*', async (_c, next) => next()); // before the mount: not counted
      app.route(
        '/',
        createCapabilityHttpRoutes({ registry: () => undefined, capabilities: running })
      );
      for (let i = 0; i < count; i += 1) {
        app.use('/api/sessions/:id/*', async (_c, next) => next());
      }
      return app;
    };
    const { covers } = SKIPPABLE_MIDDLEWARE[key]!;
    expect(skippedMiddlewareCounts(withGuards(covers), running)).toEqual(new Map([[key, covers]]));
    for (const count of [0, covers]) {
      expect(() => assertNoCapabilityRouteCollisions(withGuards(count), running)).not.toThrow();
    }
    expect(() => assertNoCapabilityRouteCollisions(withGuards(covers + 1), running)).toThrow(
      `skips ${covers + 1} of middleware ALL /api/sessions/:id/*; its row covers ${covers}`
    );
  });

  it('every skip row states the exact number on the mounted app', () => {
    const app = fullApp();
    // Boot adds more test controls of its own; they stay under `/api/test`.
    const missing = censusProblems(routeCensus(app), censusBaseline);
    expect(missing.filter((problem) => !problem.includes(' /api/test/'))).toEqual([]);
    const stated = Object.entries(SKIPPABLE_MIDDLEWARE).map(([key, row]) => [key, row.covers]);
    const counted = skippedMiddlewareCounts(app, mountedCapabilities());
    expect(Object.fromEntries(counted)).toEqual(Object.fromEntries(stated));
  });
});
