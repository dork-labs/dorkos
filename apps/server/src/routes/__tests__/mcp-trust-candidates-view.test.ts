/**
 * `GET /api/permissions/trusted-sources/mcp-candidates` (spec `fewer-asks` §7.2): the MCP servers a
 * person can trust, each with its endpoint in words. Served to a person at this computer and to
 * nobody else, like the trusted sources' own read. A variable's value and the endpoint's
 * fingerprint never leave the server.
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
import { permissionViewsDomain } from '../../services/core/permissions/agent-permission-views.js';
import { setMcpCandidateSources } from '../../services/core/permissions/mcp-trust/trusted-mcp-candidates.js';
import { mcpEndpointOf } from '../../services/runtimes/shared/mcp-endpoints/mcp-endpoint-capture.js';

const KEY = 'live-key-for-mcp-candidates';
const URL_PATH = '/api/permissions/trusted-sources/mcp-candidates';
const SECRET = 'fake-notes-token-value';
const QUERY_SECRET = 's3cr3t-made-up';
const ARG_SECRET = 'made-up-api-key-value';

const target = swappableServer();
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-mcp-candidates-view-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

useProgramKeys([{ bearer: KEY, keyId: 'key-mcp-candidates', userId: 'user-program' }]);

beforeEach(() => {
  setMcpCandidateSources({
    endpointOf: mcpEndpointOf,
    recent: () => [],
    globalServers: () => [
      {
        name: 'docs',
        connection: {
          transport: 'http',
          url: `https://docs.example.com/mcp?token=${QUERY_SECRET}&org=acme`,
        },
      },
    ],
    agentServers: () => [
      {
        cwd: '/agents/test-bot',
        servers: {
          notes: {
            transport: 'stdio',
            command: process.execPath,
            args: ['notes-server.js', '--api-key', ARG_SECRET, '--mode', 'team'],
            env: { NOTES_TOKEN: SECRET },
          },
        },
      },
    ],
  });
});
afterEach(() => setMcpCandidateSources(undefined));

/** The mount over the permission reads, optionally with an agent the chain resolved. */
function build(resolvedAgent = false) {
  return target.mount(
    honoGroupListener(capabilityGroup(permissionViewsDomain), {
      before: async (c, next) => {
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

describe('GET /api/permissions/trusted-sources/mcp-candidates', () => {
  it('answers a person with each server’s endpoint in words, variable names only', async () => {
    const res = await request(build()).get(URL_PATH);
    expect(res.status).toBe(200);
    expect(res.body.candidates).toEqual([
      {
        id: expect.stringMatching(/^mcpc_[0-9a-f]{24}$/),
        server: 'docs',
        origin: 'global',
        endpoint: { transport: 'http', url: 'https://docs.example.com/mcp?token=…&org=…' },
        unpinned: false,
      },
      {
        id: expect.stringMatching(/^mcpc_[0-9a-f]{24}$/),
        server: 'notes',
        origin: 'injected',
        endpoint: {
          transport: 'stdio',
          command: process.execPath,
          args: ['notes-server.js', '--api-key', '…', '--mode', 'team'],
          cwd: '/agents/test-bot',
          envNames: ['NOTES_TOKEN'],
        },
        unpinned: false,
      },
    ]);
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain(QUERY_SECRET);
    expect(res.text).not.toContain(ARG_SECRET);
    expect(res.text).not.toContain('fingerprint');
  });

  it('comes a page at a time', async () => {
    const first = await request(build()).get(`${URL_PATH}?limit=1`);
    expect(first.body.candidates).toHaveLength(1);
    const second = await request(build()).get(
      `${URL_PATH}?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`
    );
    expect(second.body.candidates.map((c: { server: string }) => c.server)).toEqual(['notes']);
    expect(second.body.nextCursor).toBeNull();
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
    expect(res.body.candidates).toBeUndefined();
  });

  it('refuses the owner’s own sign-in from the network', async () => {
    const res = await request(build()).get(URL_PATH).set('x-test-via', 'lan');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(res.body.candidates).toBeUndefined();
  });
});
