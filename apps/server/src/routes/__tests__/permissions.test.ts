/**
 * The permission routes (spec `agent-permissions` D10), and above all the bars
 * in front of every write: an agent — resolved or not — is refused, so is the
 * holder of an approval token, and with login on so is a per-user API key. Only
 * a person changes what agents may do. The preset, the defaults and an Undo are served by the
 * capability mount behind the same bars (`decision-authority`, DOR-4978), whose login-on cases
 * `decision-authority-bar.test.ts` drives; one agent's permissions by its hand route.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { createPermissionsRoutes } from '../permissions.js';
import { permissionDoors } from './permission-write-mount.js';
import { setPermissionWrites } from '../../services/core/permissions/doors/permission-write-capabilities.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  addTrustedSource,
  configTrustedSourceStore,
  listTrustedSources,
  setTrustedSourceWrites,
} from '../../services/core/permissions/trusted-source-writes.js';
import { personWriter } from '../../services/core/permissions/permission-history.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  permissionViewsDomain,
  setAgentPermissionViews,
} from '../../services/core/permissions/agent-permission-views.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install. The routes' own
// login lookup is injected per case.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const DORKBOT = {
  agentPath: '/agents/dorkbot',
  displayName: 'DorkBot',
  createdAt: new Date().toISOString(),
};

describe('permission routes', () => {
  const target = swappableServer();

  /** The real routes behind the `/api` chain, over an in-memory world. */
  function build(
    options: {
      loginEnabled?: boolean;
      agentIdentity?: boolean;
      user?: { userId: string; credential: 'cookie' | 'api-key'; credentialId?: string };
    } = {}
  ): { app: Server; world: ReturnType<typeof createPermissionWorld> } {
    const world = createPermissionWorld({ preset: 'full', agents: TWO_AGENTS });
    const built = honoGroupListener(
      permissionDoors({
        permissions: world.service,
        isLoginEnabled: () => options.loginEnabled === true,
      }),
      {
        before: async (c, next) => {
          if (options.agentIdentity) c.set('agentIdentity', DORKBOT);
          if (options.user) c.set('user', options.user);
          await next();
        },
      }
    );
    return { app: target.mount(built), world };
  }

  /** Every mutating route, with a body that would be accepted from a person. */
  const WRITES = [
    {
      method: 'put',
      path: '/api/permissions/preset',
      body: { preset: 'careful', surface: 'settings' },
    },
    {
      method: 'patch',
      path: '/api/permissions/defaults',
      body: { areas: { rooms: 'ask' }, surface: 'settings' },
    },
    {
      method: 'patch',
      path: '/api/agents/agent-test/permissions',
      body: { areas: { rooms: 'allowed' }, surface: 'agent-page' },
    },
  ] as const;

  /** Send one write. */
  function send(app: Server, write: (typeof WRITES)[number], headers: Record<string, string> = {}) {
    const req =
      write.method === 'put' ? request(app).put(write.path) : request(app).patch(write.path);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send(write.body);
  }

  describe('who may write', () => {
    it.each(WRITES)(
      'refuses an agent presenting its header, even unresolved: $method $path',
      async (write) => {
        const { app, world } = build();
        const res = await send(app, write, { [AGENT_IDENTITY_HEADER]: 'dork_unverifiable' });
        expect(res.status).toBe(403);
        expect(res.body.detail).toBe(
          'Only a person can change permissions. Agents can ask the person.'
        );
        expect(world.events).toEqual([]);
      }
    );

    it.each(WRITES)('refuses a resolved agent identity: $method $path', async (write) => {
      const { app, world } = build({ agentIdentity: true });
      const res = await send(app, write);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(world.events).toEqual([]);
    });

    it.each(WRITES)('refuses the holder of an approval token: $method $path', async (write) => {
      const { app } = build();
      const res = await send(app, write, { [APPROVAL_TOKEN_HEADER]: 'tok' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    });

    // The mount reads the live login setting; its login-on cases are the bar's own test.
    it.each(WRITES.slice(2))(
      'with login on, refuses a per-user API key: $method $path',
      async (write) => {
        const { app } = build({
          loginEnabled: true,
          user: { userId: 'user_program', credential: 'api-key', credentialId: 'key-1' },
        });
        const res = await send(app, write);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      }
    );

    it.each(WRITES)(
      'allows a login-off person and records local-trust: $method $path',
      async (write) => {
        const { app, world } = build();
        const res = await send(app, write);
        expect(res.status).toBe(200);
        expect(world.events).toHaveLength(1);
        expect(world.events[0]).toMatchObject({ actorLabel: 'Someone on this computer' });
        expect(world.events[0]!.metadata).toMatchObject({ attribution: 'local-trust' });
      }
    );

    it('allows a signed-in person with a session cookie, and says so', async () => {
      const { app, world } = build({
        loginEnabled: true,
        user: { userId: 'user_owner', credential: 'cookie' },
      });
      const res = await send(app, WRITES[2]);
      expect(res.status).toBe(200);
      expect(world.events[0]!.metadata).toMatchObject({ attribution: 'signed-in' });
    });
  });

  describe('what a write may say', () => {
    it.each(['safety', 'reach'])(
      'refuses Allowed on %s with 400 FLOOR_NEVER_ALLOWED',
      async (area) => {
        const { app } = build();
        const res = await request(app)
          .patch('/api/permissions/defaults')
          .send({ areas: { [area]: 'allowed' }, surface: 'settings' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('invalid_request');
      }
    );

    it('accepts Allowed on Permissions, which is no longer a floor', async () => {
      const { app } = build();
      const res = await request(app)
        .patch('/api/permissions/defaults')
        .send({ areas: { permissions: 'allowed' }, surface: 'settings' });
      expect(res.status).toBe(200);
    });

    it('refuses an unknown area and an unknown action with 400', async () => {
      const { app } = build();
      const area = await request(app)
        .patch('/api/permissions/defaults')
        .send({ areas: { galaxy: 'ask' }, surface: 'settings' });
      const action = await request(app)
        .patch('/api/agents/agent-test/permissions')
        .send({ actions: { 'nope.verb': 'ask' }, surface: 'agent-page' });
      expect(area.status).toBe(400);
      expect(area.body.code).toBe('invalid_request');
      expect(action.status).toBe(400);
      expect(action.body.code).toBe('invalid_request');
    });

    it('writes one event naming every agent a default change brought along', async () => {
      const { app, world } = build();
      const res = await request(app)
        .patch('/api/permissions/defaults')
        .send({
          areas: { rooms: 'ask' },
          applyToAgents: ['agent-auditor'],
          surface: 'settings',
        });
      expect(res.status).toBe(200);
      expect(world.agentArea('agent-auditor', 'rooms')).toBeUndefined();
      expect(world.events).toHaveLength(1);
      const changes = (world.events[0]!.metadata as { changes: { target: { kind: string } }[] })
        .changes;
      expect(changes.map((c) => c.target.kind)).toEqual(['default', 'agent']);
    });
  });

  describe('undo', () => {
    /** One change to undo, made through the route. */
    async function oneChange(app: Server, world: ReturnType<typeof createPermissionWorld>) {
      await request(app)
        .patch('/api/permissions/defaults')
        .send({ areas: { rooms: 'ask' }, surface: 'settings' });
      return world.events[0]!.id;
    }

    it('undoes a change for a person, as a new change', async () => {
      const { app, world } = build();
      const eventId = await oneChange(app, world);
      const res = await request(app).post(`/api/permissions/history/${eventId}/reversal`);
      expect(res.status).toBe(200);
      expect(res.body.skipped).toEqual([]);
      expect(world.config.defaults.areas).toEqual({});
      expect(world.events[1]!.metadata).toMatchObject({ surface: 'undo', undoOf: eventId });
    });

    it('answers on /invoke as on its own path', async () => {
      const { app, world } = build();
      const eventId = await oneChange(app, world);
      const res = await request(app)
        .post('/api/capabilities/permissions.undo_change/invoke')
        .send({ eventId });
      expect(res.status).toBe(200);
      expect(world.config.defaults.areas).toEqual({});
    });

    it('refuses an agent, and an approval-token holder, and writes nothing', async () => {
      const { app, world } = build();
      const eventId = await oneChange(app, world);
      const agent = await request(app)
        .post(`/api/permissions/history/${eventId}/reversal`)
        .set(AGENT_IDENTITY_HEADER, 'dork_unverifiable');
      const token = await request(app)
        .post(`/api/permissions/history/${eventId}/reversal`)
        .set(APPROVAL_TOKEN_HEADER, 'tok');
      expect(agent.status).toBe(403);
      expect(token.status).toBe(403);
      expect(world.events).toHaveLength(1);
      expect(world.config.defaults.areas).toEqual({ rooms: 'ask' });
    });

    it('answers a conflict with 412 and its conflicts, and force sets it back', async () => {
      const { app, world } = build();
      const eventId = await oneChange(app, world);
      await request(app)
        .patch('/api/permissions/defaults')
        .send({ areas: { rooms: 'blocked' }, surface: 'settings' });
      const refused = await request(app).post(`/api/permissions/history/${eventId}/reversal`);
      expect(refused.status).toBe(412);
      expect(refused.body).toMatchObject({
        code: 'precondition_failed',
        detail: 'This has changed since. Set it back anyway?',
        conflicts: [{ current: 'blocked', reason: 'changed-since' }],
      });
      const forced = await request(app)
        .post(`/api/permissions/history/${eventId}/reversal`)
        .send({ force: true });
      expect(forced.status).toBe(200);
      expect(world.config.defaults.areas).toEqual({});
    });

    it('answers 503 while boot has not handed the writes their service', async () => {
      const { app, world } = build();
      setPermissionWrites(undefined);
      const res = await request(app)
        .put('/api/permissions/preset')
        .send({ preset: 'careful', surface: 'settings' });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('temporarily_unavailable');
      expect(world.events).toEqual([]);
    });

    it('404s an unknown event', async () => {
      const { app } = build();
      const res = await request(app).post('/api/permissions/history/nope/reversal');
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });
  });

  // `GET /api/permissions` is `permissions.get` on the capability mount (DOR-4978).
  describe('reads', () => {
    it('lists the default layer and the agents that differ', async () => {
      const { world } = build();
      setAgentPermissionViews({
        permissions: world.service,
        readLevel: async () => null,
        activity: { list: async () => ({ events: [], more: false }) } as never,
      });
      const app = target.mount(honoGroupListener(capabilityGroup(permissionViewsDomain)));
      const res = await request(app).get('/api/permissions');
      setAgentPermissionViews(undefined);
      expect(res.status).toBe(200);
      expect(res.body.preset).toBe('full');
      expect(res.body.exceptions).toEqual([
        {
          agentId: 'agent-auditor',
          agentName: 'security-auditor',
          area: 'rooms',
          state: 'blocked',
        },
      ]);
    });
  });
});

// Spec `fewer-asks` §7.2, §10 item 5: only a person adds or removes a trusted source, through
// the same bars. Adding one loosens what marks a turn, so it is refused from the network.
describe('trusted-source routes', () => {
  const ENTRY = { kind: 'host', host: 'docs.example.com' } as const;
  const LOCAL = personWriter('local-trust');

  const target = swappableServer();
  afterEach(() => setTrustedSourceWrites(undefined));

  /** The real routes behind the `/api` chain, over an in-memory world and config section. */
  function build(
    options: {
      loginEnabled?: boolean;
      agentIdentity?: boolean;
      user?: { userId: string; credential: 'cookie' | 'api-key'; credentialId?: string };
    } = {}
  ) {
    const world = createPermissionWorld({ preset: 'trusted', agents: TWO_AGENTS });
    let section: Record<string, unknown> = { preset: 'trusted' };
    setTrustedSourceWrites({
      store: configTrustedSourceStore({
        get: () => section,
        set: (_key, value) => {
          section = value as Record<string, unknown>;
        },
      }),
      activity: world.activity,
    });
    const built = honoGroupListener(
      {
        path: '/api',
        routes: createPermissionsRoutes({
          permissions: world.service,
          isLoginEnabled: () => options.loginEnabled === true,
        }),
      },
      {
        before: async (c, next) => {
          if (options.agentIdentity) c.set('agentIdentity', DORKBOT);
          if (options.user) c.set('user', options.user);
          if (c.req.header('x-test-via') === 'lan') {
            markIngress(c.env.incoming, 'lan');
            c.set('user', { userId: 'owner', credential: 'cookie' });
          }
          await next();
        },
      }
    );
    return { app: target.mount(built) as Server, world };
  }

  const add = (app: Server, headers: Record<string, string> = {}) => {
    const req = request(app).post('/api/permissions/trusted-sources');
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send({ entry: ENTRY });
  };

  describe('who may change them', () => {
    it.each([
      [
        'an agent presenting its header, even unresolved',
        {},
        { [AGENT_IDENTITY_HEADER]: 'dork_unverifiable' },
      ],
      ['a resolved agent identity', { agentIdentity: true }, {}],
      ['the holder of an approval token', {}, { [APPROVAL_TOKEN_HEADER]: 'tok' }],
      [
        'a per-user API key, with login on',
        {
          loginEnabled: true,
          user: { userId: 'user_program', credential: 'api-key' as const, credentialId: 'key-1' },
        },
        {},
      ],
    ])('refuses %s, adding or removing', async (_who, options, headers) => {
      const { app } = build(options);
      const seeded = await addTrustedSource({ kind: 'host', host: 'other.example.com' }, LOCAL);
      const id = seeded.trustedSources[0]!.id;

      const added = await add(app, headers);
      expect(added.status).toBe(403);
      expect(added.body.code).toBe('person_only');
      const removal = request(app).delete(`/api/permissions/trusted-sources/${id}`);
      for (const [k, v] of Object.entries(headers)) removal.set(k, v);
      const removed = await removal;
      expect(removed.status).toBe(403);
      expect(removed.body.code).toBe('person_only');

      expect(listTrustedSources()).toEqual(seeded.trustedSources);
    });

    it('lets a person at this computer add one and remove it, each with a history line', async () => {
      const { app, world } = build();
      const added = await add(app);
      expect(added.status).toBe(200);
      expect(added.body.changes).toHaveLength(1);
      const id = added.body.trustedSources[0].id as string;
      expect(listTrustedSources().map((entry) => entry.id)).toEqual([id]);

      const removed = await request(app).delete(`/api/permissions/trusted-sources/${id}`);
      expect(removed.status).toBe(200);
      expect(removed.body.trustedSources).toEqual([]);
      expect(world.events.map((event) => event.actorLabel)).toEqual([
        'Someone on this computer',
        'Someone on this computer',
      ]);
    });

    it('refuses adding one from the network, and lets a removal from there through', async () => {
      const { app, world } = build();
      const fromLan = await add(app, { 'x-test-via': 'lan' });
      expect(fromLan.status).toBe(403);
      expect(fromLan.body.code).toBe('not_from_network');
      expect(world.events).toEqual([]);

      const id = (await add(app)).body.trustedSources[0].id as string;
      const removed = await request(app)
        .delete(`/api/permissions/trusted-sources/${id}`)
        .set('x-test-via', 'lan');
      expect(removed.status).toBe(200);
    });

    it('refuses a place no entry can name, and an id it does not hold', async () => {
      const { app } = build();
      const odd = await request(app)
        .post('/api/permissions/trusted-sources')
        .send({ entry: { kind: 'author', name: 'someone' } });
      expect(odd.status).toBe(400);
      const missing = await request(app).delete('/api/permissions/trusted-sources/ts_doesnotexist');
      expect(missing.status).toBe(404);
    });
  });
});
