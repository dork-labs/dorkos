/**
 * The hand routes reachable from a sign-in on your network on purpose
 * (allowlist category `network-reachable`, Security's ruling on DOR-4978, held
 * until the API-key audience lands, DOR-5267).
 *
 * The set is pinned: adding one is Security's call. And one of them,
 * `PATCH /api/agents/:agentId/permissions`, is network-reachable only to LOWER an
 * agent's power: from the network any raise is refused with `not_from_network`
 * (`network-raise-guard.ts`, DOR-3037). These rows fail if that guard is ever
 * dropped from the route, in its code or in what it answers.
 *
 * @vitest-environment node
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { HAND_ROUTE_ALLOWLIST } from '../hand-routes/allowlist.js';
import { createPermissionsRoutes } from '../../routes/permissions.js';
import { honoGroupListener } from './hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';
import {
  addTrustedSource,
  configTrustedSourceStore,
  setTrustedSourceWrites,
} from '../../services/core/permissions/trusted-source-writes.js';
import { personWriter } from '../../services/core/permissions/permission-history.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

import { initConfigManager } from '../../services/core/config-manager.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { session, user } from '@dorkos/db';
import { initAuth } from '../../services/core/auth/index.js';
import {
  createCanvasDocWorkReviewRoutes,
  HELD_DEVICE_REPLAY,
} from '../../routes/canvas-doc-work-review.js';
import type { DocChannelHttp } from '../../routes/canvas-doc-events.js';

// The real config in a throwaway folder: login off, nothing else set.
let configHome: string;
beforeAll(() => {
  configHome = mkdtempSync(path.join(tmpdir(), 'dorkos-network-reachable-'));
  initConfigManager(configHome);
});
afterAll(() => rmSync(configHome, { recursive: true, force: true }));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PERMISSIONS_ROUTES = path.join(HERE, '..', '..', 'routes', 'permissions.ts');

const target = swappableServer();

/** The real permission routes on Full power, reached from the network on `x-test-via`. */
function networkApp() {
  const world = createPermissionWorld({ preset: 'full', agents: TWO_AGENTS });
  const built = honoGroupListener(
    {
      path: '/api',
      routes: createPermissionsRoutes({
        permissions: world.service,
        isLoginEnabled: () => false,
      }),
    },
    {
      before: async (c, next) => {
        markIngress(c.env.incoming, 'lan');
        c.set('user', { userId: 'owner', credential: 'cookie' });
        await next();
      },
    }
  );
  return target.mount(built);
}

describe('network-reachable hand routes', () => {
  it('are exactly the twenty-three Security ruled on (DOR-5267, DOR-4832, fewer-asks 4a, 3, 3d and 10)', () => {
    const reachable = HAND_ROUTE_ALLOWLIST.filter(
      (entry) => entry.category === 'network-reachable'
    ).map((entry) => `${entry.method} ${entry.path}`);
    expect(reachable.sort()).toEqual(
      [
        // The four agent routes (this census's own ruling).
        'PATCH /api/agents/:agentId/permissions',
        'PATCH /api/agents/current',
        'POST /api/agents/lookups',
        'POST /api/mesh/agents/:id/heartbeat',
        // The seven scheduled-task writes (the same ruling, #4450).
        'DELETE /api/tasks/:id',
        'PATCH /api/tasks/:id',
        'POST /api/tasks',
        'POST /api/tasks/:id/approve-file',
        'POST /api/tasks/:id/trigger',
        'POST /api/tasks/:id/undo-agent-mode',
        'PATCH /api/tasks/runs/:id',
        // Approving a schedule's connected-app reads, refused by the route from the network
        // like approve-file (DOR-4832; Security reads it at the PR's head).
        'POST /api/tasks/:id/connector-reads',
        // A person's review of a document's routes and unfinished work (Security, t1j).
        'POST /api/canvas/docs/:id/routes/:routeId/review',
        'DELETE /api/canvas/docs/:id/routes/:routeId/grant',
        'POST /api/canvas/docs/:id/work/:batchId/replay',
        'PATCH /api/canvas/docs/:id/work/:batchId',
        // The owner's trusted sources (fewer-asks §7.2): adding one is a raise, refused by the
        // route from the network; removing one lowers (Security reads it at the PR's head).
        'POST /api/permissions/trusted-sources',
        'DELETE /api/permissions/trusted-sources/:entryId',
        // Agents the owner made (fewer-asks §7.3): marking is a raise, refused by the route
        // from the network; unmarking lowers (Security reads it at the PR's head).
        'PUT /api/agents/:agentId/owner-made',
        'POST /api/permissions/owner-made/answer',
        'POST /api/permissions/owner-made/moved',
        // The Outside text switch (fewer-asks §7.1): a looser stop is a raise, refused by the
        // route from the network; a stricter one lowers (Security reads it at the PR's head).
        'PUT /api/permissions/outside-text',
        'PUT /api/agents/:agentId/permissions/outside-text',
      ].sort()
    );
  });

  it('keep the network raise guard in the agent permissions write', () => {
    const source = readFileSync(PERMISSIONS_ROUTES, 'utf8');
    const start = source.indexOf("router.patch('/agents/:agentId/permissions'");
    expect(start, 'the route is still a hand route in routes/permissions.ts').toBeGreaterThan(-1);
    const handler = source.slice(start, source.indexOf('router.', start + 10));
    expect(handler).toContain('agentPatchRaises(');
    expect(handler).toContain('fromNetwork(c) && raises');
    expect(handler).toContain(
      "problem(c, 'not_from_network', { detail: networkRaiseRefusal().error })"
    );
  });

  it('refuse a raise from the network with not_from_network, and take a lowering', async () => {
    const app = networkApp();
    const path = '/api/agents/agent-test/permissions';
    const raise = await request(app)
      .patch(path)
      .send({ filesAndCommands: 'autonomy', surface: 'agent-page' });
    expect(raise.status).toBe(403);
    expect(raise.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });

    const lower = await request(app)
      .patch(path)
      .send({ areas: { rooms: 'blocked' }, surface: 'agent-page' });
    expect(lower.status).toBe(200);
  });
});

describe('the trusted-source routes from the network', () => {
  afterAll(() => setTrustedSourceWrites(undefined));

  it('refuse adding a source with not_from_network, and take a removal', async () => {
    let section: Record<string, unknown> = {};
    setTrustedSourceWrites({
      store: configTrustedSourceStore({
        get: () => section,
        set: (_key, value) => {
          section = value as Record<string, unknown>;
        },
      }),
    });
    const app = networkApp();
    const add = await request(app)
      .post('/api/permissions/trusted-sources')
      .send({ entry: { kind: 'host', host: 'docs.example.com' } });
    expect(add.status).toBe(403);
    expect(add.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });

    const { trustedSources } = await addTrustedSource(
      { kind: 'host', host: 'docs.example.com' },
      personWriter('local-trust')
    );
    const remove = await request(app).delete(
      `/api/permissions/trusted-sources/${trustedSources[0]!.id}`
    );
    expect(remove.status).toBe(200);
  });
});

describe('a held device on a network-reachable document review route', () => {
  /** The owner's two network sign-ins: the phone was let run agents, the laptop was not. */
  function seedOwner(): void {
    const db = createTestDb();
    initAuth(db, configHome);
    const now = new Date();
    db.insert(user)
      .values({ id: 'user_owner', name: 'Owner', email: 'owner@census.test', updatedAt: now })
      .run();
    for (const id of ['phone', 'laptop']) {
      db.insert(session)
        .values({
          id,
          token: `token-${id}`,
          userId: 'user_owner',
          route: 'lan',
          expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          updatedAt: now,
          lastActiveAt: now,
          networkAgentTurnsAt: id === 'phone' ? now : null,
        })
        .run();
    }
  }

  /** The work review routes, reached from the network on the owner's sign-in from `device`. */
  function fromDevice(device: string, workReview: object) {
    const source = () => ({ workReview, actor: () => ({}) }) as unknown as DocChannelHttp;
    return target.mount(
      honoGroupListener(
        { path: '/api/canvas/docs', routes: createCanvasDocWorkReviewRoutes(source) },
        {
          before: async (c, next) => {
            markIngress(c.env.incoming, 'lan');
            c.set('user', {
              userId: 'user_owner',
              credential: 'cookie',
              sessionId: device,
              route: 'lan',
            });
            await next();
          },
        }
      )
    );
  }

  it('refuses a replay from a held device with person_only, before the work runs', async () => {
    seedOwner();
    const workReview = { replay: vi.fn(), clear: vi.fn() };
    const res = await request(fromDevice('laptop', workReview)).post(
      '/api/canvas/docs/doc-1/work/batch-1/replay'
    );
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'person_only', detail: HELD_DEVICE_REPLAY });
    expect(workReview.replay).not.toHaveBeenCalled();
  });

  it('keeps clearing reachable from a held device, and a replay from a device let run agents', async () => {
    seedOwner();
    const workReview = { replay: vi.fn(), clear: vi.fn() };
    const clear = await request(fromDevice('laptop', workReview))
      .patch('/api/canvas/docs/doc-1/work/batch-1')
      .send({ status: 'set-aside' });
    expect(clear.status).not.toBe(404);
    expect(clear.body.detail).not.toBe(HELD_DEVICE_REPLAY);
    expect(workReview.clear).toHaveBeenCalledOnce();
    const replay = await request(fromDevice('phone', workReview)).post(
      '/api/canvas/docs/doc-1/work/batch-1/replay'
    );
    expect(replay.body.detail).not.toBe(HELD_DEVICE_REPLAY);
  });
});
