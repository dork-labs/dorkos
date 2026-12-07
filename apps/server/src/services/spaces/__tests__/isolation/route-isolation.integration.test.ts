/**
 * The space isolation census (CLD-578). Every route a production server serves, read from Hono's
 * own route table, is called by every caller space A has (a person, its owner, a paired app, an
 * agent) and by nobody signed in, aimed at spaces B and C on the same host. Each call is checked
 * for B or C data in the answer (a marker string, or any id seeded in B or C), for any B or C row
 * or blob that changed, and for a success on a call that names B or C. Whatever its isolation
 * class (`route-classes.json`) does not allow is a finding, and the test fails on any finding.
 *
 * Paths: (1) A's space with B's ids, (2) B's space, (3) the unscoped `/api/v1` form with B's ids.
 * Write routes get schema-valid bodies (`bodies.ts`), sent once with B's ids and once with C's.
 * The routes that need a mailed or upload token are driven with real ones in
 * `token-routes.integration.test.ts`.
 *
 * A JSON report goes to CENSUS_REPORT when that is set.
 */
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCommunityApp } from '../../app.js';
import { bodyKey, DESTRUCTIVE_LAST, probesFor, TOKEN_ROUTES, type Probe } from './bodies.js';
import { ALLOWED_CHANGES, routeClasses, type IsolationClass } from './classes.js';
import {
  seededIds,
  startIsolationWorld,
  type CallerName,
  type IsolationWorld,
  type Kind,
  type Tenant,
} from './fixture.js';
import { buildFingerprinter, changedTables, ensure, send, type Fingerprinter } from './probe.js';

interface Row {
  method: string;
  template: string;
  variant: 1 | 2 | 3;
  body: string;
  caller: CallerName;
  path: string;
  status: number | string;
  leakMarker: boolean;
  leakedIds: string[];
  changed: string[];
  crossSuccess: boolean;
  /** Why this row is not a finding, when its class allows what it saw. */
  allowedBy?: string;
}

let world: IsolationWorld;
let fingerprints: Fingerprinter;
const notes: string[] = [];
const unknownParams = new Set<string>();

const BY_NAME: Record<string, Kind> = {
  channelId: 'channel',
  entryId: 'entry',
  attachmentId: 'attachment',
  memberId: 'member',
  agentId: 'agent',
  inviteId: 'invite',
  accountId: 'ownerUser',
  grantId: 'grant',
  pairingId: 'pairing',
  exportId: 'export',
  reportId: 'report',
  banId: 'ban',
};
const BY_SEGMENT: Record<string, Kind> = {
  channels: 'channel',
  entries: 'entry',
  attachments: 'attachment',
  members: 'member',
  agents: 'agent',
  invites: 'invite',
  pairings: 'pairing',
  exports: 'export',
  grants: 'grant',
  communities: 'community',
  accounts: 'ownerUser',
  reports: 'report',
  'member-reports': 'memberReport',
  bans: 'ban',
  erasures: 'erasure',
};

/** Fill a route template: `:communityId` with `own` (or B), every other param with a B id. */
function fill(template: string, own: string | null, t: Tenant): string {
  const segments = template.split('/');
  return segments
    .map((segment, index) => {
      if (segment === '*') return 'census';
      const match = /^:([A-Za-z0-9_]+)/.exec(segment);
      if (!match) return segment;
      const name = match[1];
      if (name === 'communityId') return own ?? t.id;
      if (name === 'partNumber') return '1';
      // B's short name where it has one, so a lookup by name is really aimed at B.
      if (name === 'name') return t.shortName ?? t.marker;
      const kind = BY_NAME[name] ?? (name === 'id' ? BY_SEGMENT[segments[index - 1]] : undefined);
      const value = kind ? t.ids[kind] : undefined;
      if (value) return value;
      unknownParams.add(`${template} :${name}`);
      return randomUUID();
    })
    .join('/');
}

function variants(template: string) {
  const { A, B } = world;
  if (template.includes(':communityId')) {
    return [
      { variant: 1 as const, path: fill(template, A, B), own: A },
      { variant: 2 as const, path: fill(template, null, B), own: B.id },
    ];
  }
  return [{ variant: 3 as const, path: fill(template, null, B), own: A }];
}

beforeAll(async () => {
  world = await startIsolationWorld('isolation');
  fingerprints = await buildFingerprinter(world, notes);
}, 300_000);

afterAll(async () => {
  await world?.close();
});

const ok2xx = (s: Row['status']) => typeof s === 'number' && s >= 200 && s < 300;
const isRead = (method: string) => method === 'GET' || method === 'HEAD';

/** Whether a probe carried a secret that only B's or C's own side was given. */
function carriesOtherSecret(probe: Probe): boolean {
  const sent = JSON.stringify(probe.body ?? '');
  return [world.B, world.C].some((t) =>
    Object.values(t.secrets).some((secret) => secret && sent.includes(secret))
  );
}

/** Why a row with something to report is allowed by its route's class, or undefined. */
function allowance(row: Row, cls: IsolationClass, probe: Probe): string | undefined {
  const spaceIds = new Set([world.B.id, world.C.id]);
  const onlySpaceIds = row.leakedIds.every((id) => spaceIds.has(id));
  const changesAllowed = (pattern?: RegExp) =>
    row.changed.every((table) => pattern?.test(table) ?? false);
  switch (cls) {
    case 'public-space-info':
      return onlySpaceIds && row.changed.length === 0 ? 'public space card' : undefined;
    case 'secret-holder':
      return carriesOtherSecret(probe) && changesAllowed(ALLOWED_CHANGES['secret-holder'])
        ? "holds B's or C's own secret"
        : undefined;
    case 'open-request':
      return !row.leakMarker && onlySpaceIds && changesAllowed(ALLOWED_CHANGES['open-request'])
        ? 'pending pairing request'
        : undefined;
    case 'page':
    case 'server-info':
    case 'health':
    case 'mount':
      // A page answers 200 for any path; only data or a change is a finding.
      return !row.leakMarker && row.leakedIds.length === 0 && row.changed.length === 0
        ? 'page shell'
        : undefined;
    default:
      return undefined;
  }
}

it(
  'lets no A caller read or change B or C through any route',
  async () => {
    // Purpose: fails when any route hands an A caller B's or C's data, lets a write land in B or
    // C, or answers a call aimed at B or C with a success its class does not allow.
    const classes = routeClasses();
    const app = createCommunityApp({
      config: world.h.config,
      pool: world.h.pool,
      blobStore: world.h.blobStore,
      live: world.h.live,
    });
    const routes = [
      ...new Map(
        app.routes
          .filter((route) => route.method !== 'ALL')
          .map((route) => [`${route.method} ${route.path}`, route])
      ).values(),
    ];
    expect(routes.length).toBeGreaterThan(250);
    expect(fingerprints.coverage.tables).toBeGreaterThan(40);

    const lastRank = (r: { method: string; path: string }) =>
      DESTRUCTIVE_LAST.indexOf(bodyKey(r.method, r.path));
    const writes = routes
      .filter((r) => !isRead(r.method))
      .map((r, i) => ({ r, i }))
      .sort((x, y) => lastRank(x.r) - lastRank(y.r) || x.i - y.i)
      .map(({ r }) => r);

    const otherIds = seededIds(world);
    const markers = [world.B.marker, world.C.marker];
    const callers = Object.values(world.callers);
    const rows: Row[] = [];
    const findings: Row[] = [];
    const called = new Map<string, Set<CallerName>>();
    let before = await fingerprints.take();

    for (const phase of ['read', 'write'] as const) {
      const list = phase === 'read' ? routes.filter((r) => isRead(r.method)) : writes;
      for (const route of list) {
        const routeKey = `${route.method} ${route.path}`;
        const cls = classes[routeKey];
        expect(cls, `${routeKey} has no isolation class`).toBeDefined();
        const hasOtherParams = route.path.replace(':communityId', '').includes(':');
        for (const caller of callers) {
          for (const { variant, path, own } of variants(route.path)) {
            const probes = await probesFor(world, route.method, route.path, own, caller);
            for (const probe of probes) {
              if (!(await ensure(world, caller, notes))) continue;
              const { status, text } = await send(world, route.method, path, caller, probe);
              const lower = text.toLowerCase();
              const sent = JSON.stringify(probe.body ?? '').toLowerCase();
              const after = await fingerprints.take();
              const changed = changedTables(before, after);
              before = after;
              const row: Row = {
                method: route.method,
                template: route.path,
                variant,
                body: probe.label,
                caller: caller.name,
                path,
                status,
                leakMarker: markers.some((m) => lower.includes(m) && !path.includes(m)),
                // An id the caller sent and gets back (a refusal naming it) tells it nothing new.
                leakedIds: otherIds.filter(
                  (id) => lower.includes(id) && !path.includes(id) && !sent.includes(id)
                ),
                changed,
                crossSuccess: ok2xx(status) && (variant === 2 || hasOtherParams),
              };
              // Host routes refuse everyone in a space, whatever the path names.
              if (cls === 'host' && ok2xx(status)) row.crossSuccess = true;
              if (!called.has(routeKey)) called.set(routeKey, new Set());
              called.get(routeKey)!.add(caller.name);
              rows.push(row);
              const flagged =
                row.leakMarker ||
                row.leakedIds.length > 0 ||
                changed.length > 0 ||
                row.crossSuccess;
              if (!flagged) continue;
              row.allowedBy = allowance(row, cls, probe);
              if (!row.allowedBy) findings.push(row);
            }
          }
        }
      }
    }

    const report = {
      summary: {
        routes: routes.length,
        calls: rows.length,
        findings: findings.length,
        allowed: rows.filter((r) => r.allowedBy).length,
        tokenRoutesOnGenericBody: [...TOKEN_ROUTES],
        fingerprint: fingerprints.coverage,
      },
      unseeded: world.unseeded,
      unknownParams: [...unknownParams],
      notes,
      findings,
      allowed: rows.filter((r) => r.allowedBy),
    };
    if (process.env.CENSUS_REPORT) {
      await writeFile(process.env.CENSUS_REPORT, JSON.stringify({ ...report, rows }, null, 2));
    }
    console.log(
      `isolation census: ${routes.length} routes, ${rows.length} calls, ` +
        `${report.summary.allowed} allowed by class, ${findings.length} findings`
    );

    expect(world.unseeded).toEqual([]);
    expect(findings).toEqual([]);
    // Every route was called by A's person and A's agent at least once: a caller that could not
    // be kept working would otherwise leave routes untested and the census green.
    const missing = [...called.keys()].length === routes.length ? [] : ['some routes never called'];
    for (const [routeKey, who] of called) {
      for (const needed of ['a-member', 'a-agent'] as const) {
        if (!who.has(needed)) missing.push(`${needed} never called ${routeKey}`);
      }
    }
    expect(missing).toEqual([]);
  },
  20 * 60_000
);
