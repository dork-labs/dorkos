/**
 * From the network a permission write may lower what agents may do, never raise it
 * (DOR-3037): Careful, Ask and Blocked land; Trusted, Allowed, putting a
 * setting back to a looser default, bringing agents along and Undo are
 * refused with `not_from_network`, on the capability mount's REST paths and on `/invoke`
 * (DOR-4978). At this computer nothing changes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { permissionDoors } from './permission-write-mount.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';
import { NETWORK_ACTION_REFUSAL } from '../../services/core/auth/sessions/network-level.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const target = swappableServer();
const REFUSED = expect.objectContaining({
  code: 'not_from_network',
  detail: NETWORK_RAISE_REFUSAL,
});

/** The real routes over an in-memory world on Full power, reached from the network on `x-test-via`. */
function build(options: Parameters<typeof createPermissionWorld>[0] = { preset: 'full' }): {
  app: Server;
  world: ReturnType<typeof createPermissionWorld>;
} {
  const world = createPermissionWorld({ ...options, agents: TWO_AGENTS });
  const built = honoGroupListener(
    permissionDoors({ permissions: world.service, isLoginEnabled: () => false }),
    {
      before: async (c, next) => {
        if (c.req.header('x-test-via') === 'lan') {
          markIngress(c.env.incoming, 'lan');
          c.set('user', { userId: 'owner', credential: 'cookie' });
        }
        await next();
      },
    }
  );
  return { app: target.mount(built), world };
}

describe('the preset from the network', () => {
  it('takes Careful', async () => {
    const { app } = build();
    const res = await request(app)
      .put('/api/permissions/preset')
      .set('x-test-via', 'lan')
      .send({ preset: 'careful', surface: 'settings' });
    expect(res.status).toBe(200);
  });

  it('refuses Trusted, and Careful that brings agents along', async () => {
    const { app, world } = build();
    const trusted = await request(app)
      .put('/api/permissions/preset')
      .set('x-test-via', 'lan')
      .send({ preset: 'trusted', surface: 'settings' });
    expect(trusted.status).toBe(403);
    expect(trusted.body).toEqual(REFUSED);
    const along = await request(app)
      .put('/api/permissions/preset')
      .set('x-test-via', 'lan')
      .send({ preset: 'careful', applyToAgents: ['agent-test'], surface: 'settings' });
    expect(along.status).toBe(403);
    expect(world.events).toEqual([]);
  });

  it.each([
    ['choosing Careful again would clear a Blocked', 'careful', { messages: 'blocked' }],
    ['moving into Careful would drop an Ask Careful allows', 'trusted', { messages: 'ask' }],
  ] as const)('refuses Careful when %s', async (_label, preset, areas) => {
    const { app, world } = build({ preset, defaults: { areas: { ...areas }, actions: {} } });
    const res = await request(app)
      .put('/api/permissions/preset')
      .set('x-test-via', 'lan')
      .send({ preset: 'careful', surface: 'settings' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(world.events).toEqual([]);
  });

  it('refuses Trusted from the network on /invoke', async () => {
    const { app, world } = build();
    const res = await request(app)
      .post('/api/capabilities/permissions.set_preset/invoke')
      .set('x-test-via', 'lan')
      .send({ preset: 'trusted', surface: 'settings' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(world.events).toEqual([]);
  });

  it('takes Trusted at this computer', async () => {
    const { app } = build();
    const res = await request(app)
      .put('/api/permissions/preset')
      .send({ preset: 'trusted', surface: 'settings' });
    expect(res.status).toBe(200);
  });
});

describe('everyone’s defaults from the network', () => {
  it('takes a tighter area, and refuses loosening it back or removing the change', async () => {
    const { app } = build();
    const tighten = await request(app)
      .patch('/api/permissions/defaults')
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: 'blocked' }, surface: 'settings' });
    expect(tighten.status).toBe(200);

    const loosen = await request(app)
      .patch('/api/permissions/defaults')
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: 'allowed' }, surface: 'settings' });
    expect(loosen.status).toBe(403);
    expect(loosen.body).toEqual(REFUSED);

    const removed = await request(app)
      .patch('/api/permissions/defaults')
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: null }, surface: 'settings' });
    expect(removed.status).toBe(403);

    const here = await request(app)
      .patch('/api/permissions/defaults')
      .send({ areas: { rooms: 'allowed' }, surface: 'settings' });
    expect(here.status).toBe(200);
  });

  it('refuses loosening an area from the network on /invoke', async () => {
    const { app, world } = build();
    await request(app)
      .patch('/api/permissions/defaults')
      .send({ areas: { rooms: 'blocked' }, surface: 'settings' });
    const res = await request(app)
      .post('/api/capabilities/permissions.set_defaults/invoke')
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: 'allowed' }, surface: 'settings' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(world.events).toHaveLength(1);
  });
});

describe('one agent’s permissions from the network', () => {
  it('takes Blocked and Ask first, and refuses Allowed and Full autonomy back', async () => {
    const { app } = build();
    const path = '/api/agents/agent-test/permissions';
    const block = await request(app)
      .patch(path)
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: 'blocked' }, filesAndCommands: 'ask', surface: 'agent-page' });
    expect(block.status).toBe(200);

    const allow = await request(app)
      .patch(path)
      .set('x-test-via', 'lan')
      .send({ areas: { rooms: 'allowed' }, surface: 'agent-page' });
    expect(allow.status).toBe(403);
    expect(allow.body).toEqual(REFUSED);

    const autonomy = await request(app)
      .patch(path)
      .set('x-test-via', 'lan')
      .send({ filesAndCommands: 'autonomy', surface: 'agent-page' });
    expect(autonomy.status).toBe(403);
  });
});

describe('Undo from the network', () => {
  it.each([
    ['the REST path', '/api/permissions/history/evt-1/reversal', {}],
    ['/invoke', '/api/capabilities/permissions.undo_change/invoke', { eventId: 'evt-1' }],
  ])('is refused on %s, whichever way it would go', async (_door, path, body) => {
    const { app } = build();
    const res = await request(app).post(path).set('x-test-via', 'lan').send(body);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_ACTION_REFUSAL });
  });

  // The network line comes before the person bar here, so an agent hears where, not who.
  it('tells an agent on the network the same', async () => {
    const { app } = build();
    const res = await request(app)
      .post('/api/permissions/history/evt-1/reversal')
      .set('x-test-via', 'lan')
      .set(AGENT_IDENTITY_HEADER, 'dork_unverifiable')
      .send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_ACTION_REFUSAL });
  });
});
