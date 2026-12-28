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
import { createSessionLocationsRoutes } from '../session-locations.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-locations/session-location-capability.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  sessionLocationStore,
  type SessionLocationStore,
} from '../../services/core/runtime-seam/session-location-store.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { honoPath, mountedCapabilities } from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';
import { logger } from '../../lib/logger.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));
vi.mock('../../services/core/auth/index.js', () => ({
  readOwnerAccount: () => null,
  getAuth: () => undefined,
}));

/** The most folders one person keeps. */
const MAX_SESSION_LOCATIONS = 1000;

let root: string;
let db: ReturnType<typeof createTestDb>;
const listener = swappableServer();
function app(owner = 'owner-a') {
  return listener.mount(
    honoGroupListener(
      [
        // Saving a folder is `sessions.save_location` on the capability mount (DOR-4978).
        capabilityGroup(sessionLocationDomain, {
          sessionLocationDeps: { store: sessionLocationStore(db) },
        }),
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
  describe('by id, beside the path', () => {
    const invoke = '/api/capabilities/sessions.save_location/invoke';
    const both = ['/api/session-locations', invoke];
    /** The capability on both doors, over the real store or one that fails. */
    function doors(store: Pick<SessionLocationStore, 'findByCwd' | 'countFor' | 'save'>) {
      const registry = composeRegistry([sessionLocationDomain], {
        logger: noopLogger,
        sessionLocationDeps: { store },
      });
      return listener.mount(
        honoGroupListener(
          [
            capabilityGroup(sessionLocationDomain, { sessionLocationDeps: { store } }),
            { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
          ],
          {
            before: async (c, next) => {
              c.set('user', { userId: 'owner-a', credential: 'cookie' });
              await next();
            },
          }
        )
      );
    }

    it('saves one folder once, whichever door asks', async () => {
      const app = doors(sessionLocationStore(db));
      const created = await request(app).post(both[0]!).send({ cwd: root }).expect(201);
      await request(app).post(invoke).send({ cwd: root }).expect(200, created.body);
    });

    it.each(both)('asks who is calling before it reads the body on %s', async (door) => {
      const app = doors(sessionLocationStore(db));
      for (const [name, value] of [
        ['x-dorkos-agent', 'made-up-agent'],
        ['sec-fetch-site', 'cross-site'],
      ] as const) {
        const refused = await request(app).post(door).set(name, value).send({ cwd: 7 });
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('person_only');
      }
      const agent = await request(app).post(door).set('x-dorkos-agent', 'a').send({ cwd: root });
      expect(agent.body.detail).toBe('Only a person can choose a chat folder.');
      expect(db.select().from(sessionLocations).all()).toHaveLength(0);
    });

    it.each(both)('asks who is calling before a missing folder on %s', async (door) => {
      const app = doors(sessionLocationStore(db));
      const agent = await request(app).post(door).set('x-dorkos-agent', 'a').send({});
      expect(agent.status).toBe(403);
      // A body that is no object never reaches the capability, whoever sent it.
      const list = await request(app).post(door).set('x-dorkos-agent', 'a').send([]);
      expect(list.status).toBe(400);
      expect(list.body.detail).toBe('Choose a valid chat folder.');
    });

    it.each(both)('refuses a body it cannot read on %s', async (door) => {
      const app = doors(sessionLocationStore(db));
      for (const body of [{}, { cwd: '' }, { cwd: 7 }, { cwd: root, extra: 1 }]) {
        const refused = await request(app).post(door).send(body).expect(400);
        expect(refused.body).toMatchObject({
          code: 'invalid_request',
          detail: 'Choose a valid chat folder.',
        });
      }
    });

    it.each(both)('answers a failure on %s without saying or logging what failed', async (door) => {
      const logged = vi.spyOn(logger, 'error').mockImplementation(() => {});
      const app = doors({
        findByCwd: () => {
          throw new Error('made-up-raw-marker');
        },
        countFor: () => 0,
        save: () => {},
      });
      const failed = await request(app).post(door).send({ cwd: root }).expect(500);
      expect(failed.body.detail).toBe('DorkOS hit an error. It’s in the server log.');
      expect(JSON.stringify(failed.body)).not.toContain('made-up-raw-marker');
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain('made-up-raw-marker');
      logged.mockRestore();
    });

    it('declares the bar on every door that skips the group’s own', () => {
      const skips = Object.keys(SKIPPABLE_MIDDLEWARE)
        .map((key) => key.split(' skips ALL ') as [string, string])
        .filter(([, pattern]) => pattern.startsWith('/api/session-locations'));
      expect(skips.length).toBeGreaterThan(0);
      for (const [door] of skips) {
        const http = mountedCapabilities()
          .map((capability) => capability.surfaces.http!)
          .find((surface) => `${surface.method.toUpperCase()} ${honoPath(surface.path)}` === door);
        expect(http?.callerFacts, door).toContain('personChat');
      }
    });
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
});
