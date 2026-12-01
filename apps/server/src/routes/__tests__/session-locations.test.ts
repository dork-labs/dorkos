import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionLocations } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { initBoundary } from '../../lib/boundary.js';
import { createSessionLocationsRoutes, MAX_SESSION_LOCATIONS } from '../session-locations.js';
import { sessionLocationStore } from '../../services/core/runtime-seam/session-location-store.js';
import type { RequestFacts } from '../../http/request-facts.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-location-capability.js';

vi.mock('../../lib/http/person-bar.js', () => ({
  PERSON_BAR_CROSS_SITE: 'Open this from the DorkOS app.',
  logPersonBarTrustedHosts: () => {},
  assessPerson: (facts: RequestFacts) =>
    facts.headers['x-dorkos-agent']
      ? { status: 403, body: { title: 'Person required', status: 403, code: 'person_only' } }
      : null,
}));
// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));
vi.mock('../../services/core/auth/index.js', () => ({
  readOwnerAccount: () => null,
  getAuth: () => undefined,
}));

let root: string;
let db: ReturnType<typeof createTestDb>;
const listener = swappableServer();
function app(owner = 'owner-a') {
  // Reading a saved folder is `session-locations.get` on the mount (DOR-4978), on its REST
  // path and on `/invoke`.
  const sessionLocationDeps = {
    store: sessionLocationStore(db),
    ownerAccountId: () => undefined,
  };
  const registry = composeRegistry([sessionLocationDomain], {
    logger: noopLogger,
    sessionLocationDeps,
  });
  return listener.mount(
    honoGroupListener(
      [
        capabilityGroup(sessionLocationDomain, { sessionLocationDeps }),
        { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
        {
          path: '/api/session-locations',
          routes: createSessionLocationsRoutes(sessionLocationStore(db)),
        },
      ],
      {
        // The signed-in person the session gate would have resolved.
        before: async (c, next) => {
          c.set('user', { userId: owner, credential: 'cookie' });
          await next();
        },
      }
    )
  );
}
beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'session-locations-'));
  mkdirSync(path.join(root, 'folder'));
  db = createTestDb();
  await initBoundary(root);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('opaque session locations', () => {
  it('reuses a canonical folder and survives rebuilding the router', async () => {
    const cwd = path.join(root, 'folder');
    const created = await request(app()).post('/api/session-locations').send({ cwd }).expect(201);
    expect(created.body.id).toMatch(/^[\da-f-]{36}$/);
    expect(JSON.stringify(created.body)).not.toContain(root);
    const again = await request(app())
      .post('/api/session-locations')
      .send({ cwd: path.join(root, 'folder', '..', 'folder') })
      .expect(200);
    expect(again.body).toEqual(created.body);
    await request(app())
      .get(`/api/session-locations/${created.body.id}`)
      .expect(200, { cwd: realpathSync(cwd) });
    expect(db.select().from(sessionLocations).all()).toHaveLength(1);
  });
  it("does not expose another caller's folder", async () => {
    const created = await request(app())
      .post('/api/session-locations')
      .send({ cwd: root })
      .expect(201);
    await request(app('owner-b')).get(`/api/session-locations/${created.body.id}`).expect(404);
    await request(app())
      .get('/api/session-locations/00000000-0000-4000-8000-000000000000')
      .expect(404);
  });
  it('checks traversal on creation and boundary changes on resolution', async () => {
    await request(app())
      .post('/api/session-locations')
      .send({ cwd: path.join(root, '..') })
      .expect(403);
    const created = await request(app())
      .post('/api/session-locations')
      .send({ cwd: root })
      .expect(201);
    await initBoundary(path.join(root, 'folder'));
    await request(app()).get(`/api/session-locations/${created.body.id}`).expect(403);
  });
  it('allows system-agent folders outside the project boundary without allowing data siblings', async () => {
    const project = path.join(root, 'folder');
    const dorkHome = path.join(root, 'data');
    const agent = path.join(dorkHome, 'agents', 'dorkbot');
    const secrets = path.join(dorkHome, 'extension-secrets');
    mkdirSync(agent, { recursive: true });
    mkdirSync(secrets);
    vi.stubEnv('DORK_HOME', dorkHome);
    await initBoundary(project);
    const created = await request(app())
      .post('/api/session-locations')
      .send({ cwd: agent })
      .expect(201);
    await request(app())
      .get(`/api/session-locations/${created.body.id}`)
      .expect(200, { cwd: realpathSync(agent) });
    for (const cwd of [dorkHome, secrets]) {
      await request(app()).post('/api/session-locations').send({ cwd }).expect(403);
      const id = randomUUID();
      db.insert(sessionLocations)
        .values({ id, ownerId: 'owner-a', cwd, createdAt: '2026-10-06T00:00:00Z' })
        .run();
      await request(app()).get(`/api/session-locations/${id}`).expect(403);
    }
  });
  it('refuses escaping agent symlinks on creation and revalidates saved references on read', async () => {
    const dorkHome = path.join(root, 'data');
    const agents = path.join(dorkHome, 'agents');
    const secrets = path.join(dorkHome, 'extension-secrets');
    mkdirSync(agents, { recursive: true });
    mkdirSync(secrets);
    vi.stubEnv('DORK_HOME', dorkHome);
    await initBoundary(path.join(root, 'folder'));
    const escape = path.join(agents, 'escape');
    symlinkSync(secrets, escape);
    await request(app()).post('/api/session-locations').send({ cwd: escape }).expect(403);
    const agent = path.join(agents, 'dorkbot');
    mkdirSync(agent);
    const created = await request(app())
      .post('/api/session-locations')
      .send({ cwd: agent })
      .expect(201);
    rmSync(agent, { recursive: true });
    symlinkSync(secrets, agent);
    await request(app()).get(`/api/session-locations/${created.body.id}`).expect(403);
    unlinkSync(agent);
  });
  it('caps new folders without invalidating or refusing saved folders', async () => {
    db.insert(sessionLocations)
      .values(
        Array.from({ length: MAX_SESSION_LOCATIONS }, (_, index) => ({
          id: `existing-${index}`,
          ownerId: 'owner-a',
          cwd: index === 0 ? realpathSync(root) : `/saved/${index}`,
          createdAt: '2026-10-06T00:00:00Z',
        }))
      )
      .run();
    await request(app())
      .post('/api/session-locations')
      .send({ cwd: path.join(root, 'folder') })
      .expect(409);
    await request(app())
      .post('/api/session-locations')
      .send({ cwd: root })
      .expect(200, { id: 'existing-0' });
    expect(db.select().from(sessionLocations).all()).toHaveLength(MAX_SESSION_LOCATIONS);
  });
  it('refuses cross-site and agent callers before registering a folder', async () => {
    await request(app())
      .post('/api/session-locations')
      .set('sec-fetch-site', 'cross-site')
      .send({ cwd: root })
      .expect('content-type', /application\/problem\+json/)
      .expect(403);
    await request(app())
      .post('/api/session-locations')
      .set('x-dorkos-agent', 'agent')
      .send({ cwd: root })
      .expect(403);
    expect(db.select().from(sessionLocations).all()).toHaveLength(0);
  });
  it('reads a saved folder from the same site, and refuses another site’s page (Security R9)', async () => {
    const created = await request(app())
      .post('/api/session-locations')
      .send({ cwd: root })
      .expect(201);
    const url = `/api/session-locations/${created.body.id}`;
    for (const site of ['same-origin', 'same-site', 'none']) {
      await request(app())
        .get(url)
        .set('sec-fetch-site', site)
        .expect(200, {
          cwd: realpathSync(root),
        });
    }
    const crossSite = { code: 'person_only', detail: 'Open this from the DorkOS app.' };
    const refused = await request(app()).get(url).set('sec-fetch-site', 'cross-site').expect(403);
    expect(refused.body).toMatchObject(crossSite);
    // The same answer through `/invoke`, whatever the input says.
    const invoked = await request(app())
      .post('/api/capabilities/session-locations.get/invoke')
      .set('sec-fetch-site', 'cross-site')
      .send({ id: created.body.id, sameSiteRequest: true });
    expect(invoked.status).toBe(403);
    expect(invoked.body).toMatchObject(crossSite);
    const sameSite = await request(app())
      .post('/api/capabilities/session-locations.get/invoke')
      .send({ id: created.body.id });
    expect(sameSite.status).toBe(200);
    expect(sameSite.body).toMatchObject({ cwd: realpathSync(root) });
  });
});
