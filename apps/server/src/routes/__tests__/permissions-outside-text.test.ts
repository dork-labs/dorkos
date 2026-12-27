/**
 * The Outside text routes (spec `fewer-asks` §7.1, §10 item 5): only a person sets the switch,
 * for everyone or one agent, through the same bars as every permission write. A looser stop is a
 * raise: refused from the network, and confirmed first elsewhere. A stricter one answers at once.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { AgentPermissions, OutsideTextStop } from '@dorkos/shared/permissions';

import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { createPermissionsRoutes } from '../permissions.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { setOutsideTextWrites } from '../../services/core/permissions/outside-text-writes.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

// The `/api` chain's host guard and session gate read the login setting: a real config in a
// throwaway folder, off as on a fresh install.
let configHome: string;
beforeAll(() => {
  configHome = mkdtempSync(path.join(tmpdir(), 'dorkos-outside-text-routes-'));
  initConfigManager(configHome);
});
afterAll(() => rmSync(configHome, { recursive: true, force: true }));

const DORKBOT = {
  agentPath: '/agents/dorkbot',
  displayName: 'DorkBot',
  createdAt: new Date().toISOString(),
};

describe('Outside text routes', () => {
  const target = swappableServer();
  afterEach(() => setOutsideTextWrites(undefined));

  function build(
    options: {
      loginEnabled?: boolean;
      agentIdentity?: boolean;
      user?: { userId: string; credential: 'cookie' | 'api-key'; credentialId?: string };
    } = {}
  ) {
    const world = createPermissionWorld({ preset: 'trusted', agents: TWO_AGENTS });
    const state = {
      everyone: 'ask' as OutsideTextStop,
      files: new Map<string, AgentPermissions | undefined>(),
    };
    setOutsideTextWrites({
      readEveryone: () => state.everyone,
      writeEveryone: (stop) => {
        state.everyone = stop;
      },
      agents: () => TWO_AGENTS,
      personSet: (agentId) => state.files.get(agentId),
      readStored: async () => undefined,
      writeAgent: async (agentId, next) => {
        state.files.set(agentId, next);
      },
      saveChoice: () => {},
      ownerMade: () => true,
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
    return { app: target.mount(built) as Server, world, state };
  }

  const put = (
    app: Server,
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {}
  ) => {
    const req = request(app).put(path);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send(body);
  };

  it.each([
    ['an agent presenting its header, even unresolved', {}, { [AGENT_IDENTITY_HEADER]: 'dork_x' }],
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
  ])('refuses %s, for everyone and for one agent', async (_who, options, headers) => {
    const { app, state, world } = build(options);
    // A stricter stop, so no confirmation stands between the caller and the bars.
    state.everyone = 'off';
    const everyone = await put(app, '/api/permissions/outside-text', { stop: 'ask' }, headers);
    expect(everyone.status).toBe(403);
    expect(everyone.body.code).toBe('person_only');
    const agent = await put(
      app,
      '/api/agents/agent-test/permissions/outside-text',
      { stop: 'ask' },
      headers
    );
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('person_only');
    expect(state.everyone).toBe('off');
    expect(state.files.size).toBe(0);
    expect(world.events).toEqual([]);
  });

  it('lets a person tighten at once, with a history line each', async () => {
    const { app, state, world } = build();
    state.everyone = 'off';
    const everyone = await put(app, '/api/permissions/outside-text', { stop: 'record-only' });
    expect(everyone.status).toBe(200);
    expect(everyone.body.outsideText.stop).toBe('record-only');
    const agent = await put(app, '/api/agents/agent-test/permissions/outside-text', {
      stop: 'ask',
    });
    expect(agent.status).toBe(200);
    expect(agent.body.outsideText).toMatchObject({ stop: 'ask', own: 'ask' });
    expect(world.events.map((event) => event.actorLabel)).toEqual([
      'Someone on this computer',
      'Someone on this computer',
    ]);
  });

  it('lets a person at this computer loosen it, through the owner’s confirmation', async () => {
    const { app, state } = build();
    const everyone = await put(app, '/api/permissions/outside-text', { stop: 'off' });
    expect(everyone.status).toBe(200);
    expect(state.everyone).toBe('off');
    const agent = await put(app, '/api/agents/agent-test/permissions/outside-text', {
      stop: 'record-only',
    });
    expect(agent.status).toBe(200);
    expect(state.files.get('agent-test')).toEqual({ outsideText: 'record-only' });
  });

  it('refuses a looser stop from the network, for everyone and for one agent', async () => {
    const { app, state, world } = build();
    const everyone = await put(
      app,
      '/api/permissions/outside-text',
      { stop: 'off' },
      { 'x-test-via': 'lan' }
    );
    expect(everyone.status).toBe(403);
    expect(everyone.body.code).toBe('not_from_network');
    const agent = await put(
      app,
      '/api/agents/agent-test/permissions/outside-text',
      { stop: 'record-only' },
      { 'x-test-via': 'lan' }
    );
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('not_from_network');
    expect(state.everyone).toBe('ask');
    expect(world.events).toEqual([]);
  });

  it('counts a reset that would inherit a looser stop as a raise', async () => {
    const { app, state } = build();
    state.everyone = 'off';
    state.files.set('agent-test', { outsideText: 'ask' });
    const reset = await put(
      app,
      '/api/agents/agent-test/permissions/outside-text',
      { stop: null },
      { 'x-test-via': 'lan' }
    );
    expect(reset.status).toBe(403);
    expect(reset.body.code).toBe('not_from_network');
  });

  it('refuses a stop that is not one, and an agent it does not know', async () => {
    const { app } = build();
    expect((await put(app, '/api/permissions/outside-text', { stop: 'never' })).status).toBe(400);
    const missing = await put(app, '/api/agents/nobody/permissions/outside-text', { stop: 'ask' });
    expect(missing.status).toBe(404);
  });
});
