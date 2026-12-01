/**
 * Tests for `GET /api/capabilities/catalog` (spec `capability-registry`, task 2.3;
 * filtering + pagination DOR-940).
 *
 * The route parses its query string through the capability's own Zod schema and
 * serves the same {@link projectCatalog} projection the `list_capabilities` MCP
 * tool does, so these cover both the compact default and the query parameters that
 * narrow it, including the two ways a request can be rejected.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';

import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { composeDorkOsCapabilityRegistry } from '../../services/core/self-description/dorkos-registry.js';
import { createCapabilitiesCatalogRoutes } from '../capabilities-catalog.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import {
  setMemberDirectory,
  type MemberDirectory,
} from '../../services/core/member-checks/member-directory.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const fixtureTarget = swappableServer();

function buildApp(
  registry = composeDorkOsCapabilityRegistry({
    logger: noopLogger,
    operatorDeps: {} as AgentToolDeps,
  })
) {
  return honoGroupListener({
    path: '/api/capabilities/catalog',
    routes: createCapabilitiesCatalogRoutes(registry),
  });
}

describe('GET /api/capabilities/catalog', () => {
  it('defaults to a compact, bounded page carrying the version and totals', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get('/api/capabilities/catalog');
    expect(res.status).toBe(200);
    expect(res.body.catalogVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(res.body).toHaveProperty('generatedAt');
    expect(res.body.detail).toBe('compact');
    expect(typeof res.body.total).toBe('number');
    expect(Array.isArray(res.body.capabilities)).toBe(true);
    // Compact entries drop the heavy schemas — that is the whole point.
    const compact = res.body.capabilities[0] as Record<string, unknown>;
    expect(compact).toHaveProperty('summary');
    expect(compact).not.toHaveProperty('inputSchema');
  });

  it('detail=full projects list_capabilities with its JSON Schemas and surfaces', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get(
      '/api/capabilities/catalog?detail=full'
    );
    expect(res.body.detail).toBe('full');
    const entry = (res.body.capabilities as { id: string }[]).find(
      (c) => c.id === 'capabilities.list'
    ) as
      | {
          tier: string;
          inputSchema: unknown;
          outputSchema: unknown;
          surfaces: { mcp?: { toolName: string }; http?: { path: string } };
        }
      | undefined;
    expect(entry).toBeDefined();
    expect(entry!.tier).toBe('observe');
    expect(entry!.surfaces.mcp?.toolName).toBe('list_capabilities');
    expect(entry!.surfaces.http?.path).toBe('/api/capabilities/catalog');
    expect(entry!.inputSchema).toBeTypeOf('object');
    expect(entry!.outputSchema).toBeTypeOf('object');
  });

  it('domain filter narrows to one domain, at full detail', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get(
      '/api/capabilities/catalog?domain=capabilities'
    );
    expect(res.status).toBe(200);
    // The `capabilities` domain holds the catalog read and the runtime matrix
    // (`GET /api/capabilities`), and nothing from any other domain.
    expect(res.body.total).toBe(2);
    expect((res.body.capabilities as { id: string }[]).map((c) => c.id).sort()).toEqual([
      'capabilities.get',
      'capabilities.list',
    ]);
    expect(res.body.detail).toBe('full');
  });

  it('area filter reaches the query schema rather than being ignored', async () => {
    // A reader asks this route for the tools in one permission area. An
    // unrecognized query parameter is DROPPED by the schema
    // rather than refused, so a parameter that never landed would come back as
    // the whole unfiltered catalog and look like a working request — which is
    // exactly what happened before it was wired.
    const all = await request(fixtureTarget.mount(buildApp())).get(
      '/api/capabilities/catalog?limit=200'
    );
    expect(all.body.total).toBeGreaterThan(1);

    const res = await request(fixtureTarget.mount(buildApp())).get(
      '/api/capabilities/catalog?area=rooms'
    );
    expect(res.status).toBe(200);
    // No `roomDeps` here, so the rooms domain is not composed and nothing in
    // THIS registry is in the Rooms area. Zero is the discriminating answer: an
    // ignored parameter would have returned every capability there is.
    expect(res.body.total).toBe(0);
  });

  it("serves a running extension's tools with their source, live (DOR-2685)", async () => {
    // The catalog route reads the registry per request, so a tool joins the
    // moment its extension contributes it, names that extension on both the
    // compact and the full entry, and leaves when it is removed.
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: {} as AgentToolDeps,
    });
    const app = fixtureTarget.mount(buildApp(registry));
    const added = registry.contribute({
      owner: 'mail-app',
      displayName: 'Mail',
      tools: [
        {
          name: 'list_inbox',
          title: 'List the inbox',
          description: 'Read the newest messages.',
          tier: 'observe',
          input: z.object({}),
          invoke: async () => [],
        },
      ],
    });
    if (!added.ok) throw new Error(added.reason);
    const source = { kind: 'extension', id: 'mail-app', name: 'Mail' };

    const compact = await request(app).get(
      '/api/capabilities/catalog?area=extensions&detail=compact'
    );
    expect(compact.body.capabilities).toEqual([
      expect.objectContaining({ id: 'ext_mail_app.list_inbox', source }),
    ]);
    const full = await request(app).get('/api/capabilities/catalog?area=extensions&detail=full');
    expect(full.body.capabilities).toEqual([
      expect.objectContaining({ id: 'ext_mail_app.list_inbox', source, area: 'extensions' }),
    ]);
    // A core entry carries no source at all.
    const core = await request(app).get('/api/capabilities/catalog?domain=capabilities');
    expect(core.body.capabilities[0]).not.toHaveProperty('source');

    added.remove();
    const after = await request(app).get('/api/capabilities/catalog?area=extensions');
    expect(after.body.total).toBe(0);
  });

  it('rejects an out-of-range limit with 400', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get(
      '/api/capabilities/catalog?limit=abc'
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('rejects a cursor that does not decode to an offset with 400', async () => {
    const bad = Buffer.from('notanumber', 'utf8').toString('base64url');
    const res = await request(fixtureTarget.mount(buildApp())).get(
      `/api/capabilities/catalog?cursor=${bad}`
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(String(res.body.detail)).toContain('cursor');
  });

  it("answers the caller's own view: a Member is shown nothing its row refuses (member-checks §7.4)", async () => {
    const full = await request(fixtureTarget.mount(buildApp())).get('/api/capabilities/catalog');
    const member: MemberDirectory = {
      memberOf: () => ({ kind: 'person', level: 'member' }),
      ownerAccountOf: () => null,
      hasOwnerAccount: () => true,
      loginOn: () => false,
      resolveMember: () => ({
        notAMember: true,
        refusal: 'UNIDENTIFIED_CALLER',
        reason: 'named-nobody',
      }),
    };
    setMemberDirectory(member);
    try {
      const res = await request(fixtureTarget.mount(buildApp())).get('/api/capabilities/catalog');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(0);
      expect(res.body.catalogVersion).not.toBe(full.body.catalogVersion);
    } finally {
      setMemberDirectory(undefined);
    }
  });
});
