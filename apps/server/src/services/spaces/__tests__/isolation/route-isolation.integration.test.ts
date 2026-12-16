/**
 * The space isolation census. Every route a production server serves, read from Hono's own route
 * table, plus every account route the sign-in library answers, is called by every caller space A
 * has (a person, its owner, a paired app, an agent) and by nobody signed in, aimed at spaces B and
 * C on the same host. Each call is checked for B's or C's text, names, secrets or ids in the
 * answer, for any B or C row or file that changed, and for a success on a call that names B or C.
 * Whatever the route's isolation class (`route-classes.json`, judged in `judge.ts`) does not allow
 * is a finding, and the test fails on any finding.
 *
 * Paths: (1) A's space with B's ids, (2) B's space, (3) the unscoped `/api/v1` form with B's ids.
 * Write routes get schema-valid bodies (`bodies.ts`), sent once with B's ids and once with C's.
 * The routes that need a mailed or upload token are driven with real ones in
 * `token-routes.integration.test.ts`.
 *
 * A JSON report goes to CENSUS_REPORT when that is set.
 *
 * How to see it fail: in `data.ts`, `lockChannel`, change both channel queries from
 *   `WHERE c.id=$1::uuid AND c.community_id=$2 FOR`
 * to
 *   `WHERE c.id=$1::uuid AND (c.community_id=$2::uuid OR true) FOR`
 * so a channel is locked by id alone. `expect(findings).toEqual([])` then fails with a finding
 * for `PATCH /api/v1/communities/:communityId/channels/:id` (variant 1: an edit in A's path with
 * B's channel id lands in B).
 */
import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCommunityApp } from '../../app.js';
import { readBetterAuthRoutes } from '../promises/route-census.js';
import { bodyKey, DESTRUCTIVE_LAST, hasBody, probesFor, TOKEN_ROUTES } from './bodies.js';
import { routeClasses, type IsolationClass } from './classes.js';
import { startIsolationWorld, type CallerName, type IsolationWorld } from './fixture.js';
import { allowance, flagged, inspect, MADE_UP_PARAMS, variants, type Row } from './judge.js';
import { buildFingerprinter, changedTables, ensure, send, type Fingerprinter } from './probe.js';

let world: IsolationWorld;
let fingerprints: Fingerprinter;
const notes: string[] = [];
const madeUp = new Set<string>();

/**
 * Sign-in library routes the census does not call: deleting the caller's own account would end
 * A's callers for good (it acts on the signed-in account only, with its password).
 */
const AUTH_NOT_CALLED = new Set(['POST /delete-user', 'GET /delete-user/callback']);

/** Answers that mean the call never got past reading its request. */
const UNREAD = new Set([400, 413, 415, 422]);

beforeAll(async () => {
  world = await startIsolationWorld('isolation');
  expect(world.unseeded).toEqual([]);
  fingerprints = await buildFingerprinter(world);
}, 300_000);

afterAll(async () => {
  await world?.close();
});

interface Route {
  method: string;
  path: string;
  cls: IsolationClass;
}

/** The server's own routes, each with its class, and the sign-in library's account routes. */
async function routesToCall(): Promise<Route[]> {
  const classes = routeClasses();
  const app = createCommunityApp({
    config: world.h.config,
    pool: world.h.pool,
    blobStore: world.h.blobStore,
    live: world.h.live,
  });
  const own = new Map<string, Route>();
  for (const route of app.routes) {
    if (route.method === 'ALL') continue;
    const key = `${route.method} ${route.path}`;
    expect(classes[key], `${key} has no isolation class`).toBeDefined();
    own.set(key, { method: route.method, path: route.path, cls: classes[key] });
  }
  // The sign-in library answers behind one catch-all; its routes act on the caller's own
  // session and account, so they are held to the account class.
  expect(classes['ALL /api/auth/*']).toBe('auth-handler');
  const auth = (await readBetterAuthRoutes()).filter((route) => !AUTH_NOT_CALLED.has(route));
  for (const route of auth) {
    const [method, path] = route.split(' ');
    own.set(`${method} /api/auth${path}`, { method, path: `/api/auth${path}`, cls: 'account' });
  }
  return [...own.values()];
}

it(
  'lets no A caller read or change B or C through any route',
  async () => {
    // Purpose: fails when any route hands an A caller B's or C's data, lets a write land in B or
    // C, or answers a call aimed at B or C with a success its class does not allow; and when the
    // census stops reaching the routes it claims to test.
    const routes = await routesToCall();
    expect(routes.length).toBeGreaterThan(270);
    expect(fingerprints.coverage.tables).toBeGreaterThan(40);
    expect(fingerprints.coverage.blobSources).toBeGreaterThan(0);

    const isRead = (method: string) => method === 'GET' || method === 'HEAD';
    const lastRank = (r: Route) => DESTRUCTIVE_LAST.indexOf(bodyKey(r.method, r.path));
    const writes = routes
      .filter((r) => !isRead(r.method))
      .map((r, i) => ({ r, i }))
      .sort((x, y) => lastRank(x.r) - lastRank(y.r) || x.i - y.i)
      .map(({ r }) => r);

    const callers = Object.values(world.callers);
    const rows: Row[] = [];
    const findings: Row[] = [];
    const called = new Map<string, Set<CallerName>>();
    const statuses = new Map<string, (number | string)[]>();
    let before = await fingerprints.take();

    for (const phase of ['read', 'write'] as const) {
      const list = phase === 'read' ? routes.filter((r) => isRead(r.method)) : writes;
      for (const route of list) {
        const routeKey = `${route.method} ${route.path}`;
        for (const caller of callers) {
          for (const { variant, path, own } of variants(world, route.path, madeUp)) {
            const probes = await probesFor(world, route.method, route.path, own, caller);
            for (const probe of probes) {
              if (!(await ensure(world, caller, notes))) continue;
              const { status, text } = await send(world, route.method, path, caller, probe);
              const after = await fingerprints.take();
              const changed = changedTables(before, after);
              before = after;
              const row = inspect(
                world,
                {
                  method: route.method,
                  template: route.path,
                  variant,
                  body: probe.label,
                  caller: caller.name,
                  path,
                  status,
                  changed,
                },
                text,
                probe
              );
              if (!called.has(routeKey)) called.set(routeKey, new Set());
              called.get(routeKey)!.add(caller.name);
              statuses.set(routeKey, [...(statuses.get(routeKey) ?? []), status]);
              rows.push(row);
              if (!flagged(row, route.cls)) continue;
              row.allowedBy = allowance(world, row, route.cls, probe);
              if (!row.allowedBy) findings.push(row);
            }
          }
        }
      }
    }

    // A call that timed out or failed to send tested nothing.
    const broken = rows.filter((r) => typeof r.status !== 'number');
    // A write route whose every answer says its request could not be read never reached the
    // lookup the census is testing: its body in `bodies.ts` no longer matches the route.
    const unread = writes
      .filter((r) => hasBody(r.method, r.path))
      .map((r) => `${r.method} ${r.path}`)
      .filter((key) => (statuses.get(key) ?? []).every((s) => UNREAD.has(s as number)));
    const report = {
      summary: {
        routes: routes.length,
        calls: rows.length,
        findings: findings.length,
        allowed: rows.filter((r) => r.allowedBy).length,
        tokenRoutesOnGenericBody: [...TOKEN_ROUTES],
        fingerprint: fingerprints.coverage,
      },
      madeUpParams: [...madeUp],
      unread,
      notes,
      findings,
      broken,
      allowed: rows.filter((r) => r.allowedBy),
    };
    if (process.env.CENSUS_REPORT) {
      await writeFile(process.env.CENSUS_REPORT, JSON.stringify({ ...report, rows }, null, 2));
    }
    console.log(
      `isolation census: ${routes.length} routes, ${rows.length} calls, ` +
        `${report.summary.allowed} allowed by class, ${findings.length} findings`
    );

    expect(findings).toEqual([]);
    expect(broken).toEqual([]);
    expect(unread).toEqual([]);
    expect([...madeUp].sort()).toEqual(MADE_UP_PARAMS);
    // Every route was called by every caller at least once: a caller that could not be kept
    // working would otherwise leave routes untested and the census green.
    const missing: string[] = [];
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      for (const caller of callers) {
        if (!called.get(key)?.has(caller.name)) missing.push(`${caller.name} never called ${key}`);
      }
    }
    expect(missing).toEqual([]);
  },
  20 * 60_000
);
