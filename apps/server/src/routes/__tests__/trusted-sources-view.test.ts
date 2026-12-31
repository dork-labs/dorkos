/**
 * `GET /api/permissions/trusted-sources` (spec `fewer-asks` §7.2): the owner's trusted sources,
 * served by the capability mount to a person and to nobody else. An agent, resolved or not, and a
 * program holding a live key are refused `person_only` before anything is read, on the real
 * `/api` chain with login off, as on a fresh install. Like the add route, it is refused from the
 * network.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  permissionViewsDomain,
  setAgentPermissionViews,
} from '../../services/core/permissions/agent-permission-views.js';
import { personWriter } from '../../services/core/permissions/permission-history.js';
import {
  addTrustedSource,
  configTrustedSourceStore,
  setTrustedSourceWrites,
} from '../../services/core/permissions/trusted-source-writes.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

const KEY = 'live-key-for-trusted-sources';
const URL_PATH = '/api/permissions/trusted-sources';

const target = swappableServer();
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-trusted-sources-view-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

useProgramKeys([{ bearer: KEY, keyId: 'key-trusted-sources', userId: 'user-program' }]);

beforeEach(async () => {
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
    trustEnded: (entries) => entries.filter((e) => e.kind === 'host').map((e) => e.id),
  });
  setAgentPermissionViews({
    permissions: world.service,
    readLevel: async () => null,
    activity: world.activity,
  });
  await addTrustedSource({ kind: 'host', host: 'docs.example.com' }, personWriter('local-trust'));
});

afterEach(() => {
  setTrustedSourceWrites(undefined);
  setAgentPermissionViews(undefined);
});

/** The mount over the permission reads, optionally with an agent the chain resolved. */
function build(resolvedAgent = false) {
  return target.mount(
    honoGroupListener(capabilityGroup(permissionViewsDomain), {
      before: async (c, next) => {
        // The owner's own sign-in, admitted by the network listener.
        if (c.req.header('x-test-via') === 'lan') {
          markIngress(c.env.incoming, 'lan');
          c.set('user', { userId: 'owner', credential: 'cookie' });
        }
        if (resolvedAgent) {
          c.set('agentIdentity', {
            agentPath: '/agents/test-bot',
            displayName: 'Test Bot',
            createdAt: '2026-12-01T00:00:00.000Z',
          });
        }
        await next();
      },
    })
  );
}

describe('GET /api/permissions/trusted-sources', () => {
  it('answers a person with every trusted source', async () => {
    const res = await request(build()).get(URL_PATH);
    expect(res.status).toBe(200);
    expect(res.body.trustedSources).toEqual([
      expect.objectContaining({ kind: 'host', host: 'docs.example.com' }),
    ]);
  });

  it('names the entries on this page whose reads count as outside text again', async () => {
    await addTrustedSource({ kind: 'local-path', path: '/srv/acme' }, personWriter('local-trust'));
    const { body } = await request(build()).get(URL_PATH);
    const host = body.trustedSources.find((entry: { kind: string }) => entry.kind === 'host');
    expect(body.trustedSources).toHaveLength(2);
    expect(body.trustEnded).toEqual([host.id]);
  });

  it('comes a page at a time, each entry once', async () => {
    await addTrustedSource({ kind: 'local-path', path: '/srv/acme' }, personWriter('local-trust'));
    const first = await request(build()).get(`${URL_PATH}?limit=1`);
    expect(first.body.trustedSources).toHaveLength(1);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await request(build()).get(
      `${URL_PATH}?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`
    );
    expect(second.body.trustedSources).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    const kinds = [...first.body.trustedSources, ...second.body.trustedSources].map(
      (entry: { kind: string }) => entry.kind
    );
    expect(kinds.sort()).toEqual(['host', 'local-path']);
  });

  it.each([
    ['a resolved agent', true, {}],
    ['an agent presenting its header, even unresolved', false, { [AGENT_IDENTITY_HEADER]: 'x' }],
    ['a program holding a live key', false, { Authorization: `Bearer ${KEY}` }],
  ])('refuses %s', async (_who, resolvedAgent, headers: Record<string, string>) => {
    const req = request(build(resolvedAgent)).get(URL_PATH);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    const res = await req;
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(res.body.trustedSources).toBeUndefined();
  });

  it('refuses the owner’s own sign-in from the network, as the add route does', async () => {
    const res = await request(build()).get(URL_PATH).set('x-test-via', 'lan');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: 'Trusted sources show only at this computer.',
    });
    expect(res.body.trustedSources).toBeUndefined();
  });
});
